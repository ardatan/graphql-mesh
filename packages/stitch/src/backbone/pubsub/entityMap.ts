import type {
  ArgumentNode,
  DocumentNode,
  FieldNode,
  GraphQLSchema,
  SelectionNode,
  SelectionSetNode,
} from 'graphql';
import { isAbstractType, isInterfaceType, isObjectType, Kind, print, visit } from 'graphql';
import { getDirectiveExtensions, parseSelectionSet } from '@graphql-tools/utils';
import { getStitchingInfo } from '../../getStitchingInfo.js';
import { encodePubSubPublishKeyAlias, mergeSelectionSets } from './aliases.js';

export type PubSubEntityResolutionMap = Map<string, Record<string, SelectionSetNode>>;

export type InjectPubSubPublishKeysResult = {
  document: DocumentNode;
  didInject: boolean;
  keyAliasPrefix: string;
  typenameAlias: string;
};

function selectionSetFromKeyFields(fields: string): SelectionSetNode | undefined {
  const trimmed = fields.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    return parseSelectionSet(`{ ${trimmed} }`, { noLocation: true });
  } catch {
    return undefined;
  }
}

/**
 * Build `typeName -> { entry -> key SelectionSet }` from stitch merge info,
 * falling back to live `@key(fields:)` when stitchingInfo is absent.
 * Multi-key types union every entry selection set for the publish stub.
 */
export function buildPubSubEntityResolutionMap(schema: GraphQLSchema): PubSubEntityResolutionMap {
  const map: PubSubEntityResolutionMap = new Map();
  const stitchingInfo = getStitchingInfo(schema);
  if (stitchingInfo?.mergedTypes) {
    for (const typeName in stitchingInfo.mergedTypes) {
      const merged = stitchingInfo.mergedTypes[typeName];
      if (!merged) {
        continue;
      }
      const byEntry: Record<string, SelectionSetNode> = Object.create(null);
      let index = 0;
      for (const [, selectionSet] of merged.selectionSets) {
        if (selectionSet?.selections?.length) {
          byEntry[`merge:${index++}`] = selectionSet;
        }
      }
      if (merged.entryPointSelectionSets) {
        for (const [, sets] of merged.entryPointSelectionSets) {
          for (const selectionSet of sets) {
            if (selectionSet?.selections?.length) {
              byEntry[`entry:${index++}`] = selectionSet;
            }
          }
        }
      }
      if (Object.keys(byEntry).length) {
        map.set(typeName, byEntry);
      }
    }
  }

  for (const typeName in schema.getTypeMap()) {
    if (map.has(typeName)) {
      continue;
    }
    const type = schema.getType(typeName);
    if (!type || (!isObjectType(type) && !isInterfaceType(type))) {
      continue;
    }
    const keys = getDirectiveExtensions<{ key: { fields: string } }>(type)?.key;
    if (!keys?.length) {
      continue;
    }
    const byEntry: Record<string, SelectionSetNode> = Object.create(null);
    let index = 0;
    for (const key of keys) {
      if (!key?.fields) {
        continue;
      }
      const selectionSet = selectionSetFromKeyFields(key.fields);
      if (selectionSet) {
        byEntry[`key:${index++}`] = selectionSet;
      }
    }
    if (Object.keys(byEntry).length) {
      map.set(typeName, byEntry);
    }
  }

  return map;
}

/** Union of every key selection set recorded for a type. */
export function unionEntityKeySelectionSet(
  entityInfo: Record<string, SelectionSetNode> | undefined,
): SelectionSetNode | undefined {
  if (!entityInfo) {
    return undefined;
  }
  return mergeSelectionSets(Object.values(entityInfo));
}

function topLevelFieldNames(selectionSet: SelectionSetNode): string[] {
  const names: string[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      names.push(sel.name.value);
    }
  }
  return names;
}

export function selectionSetToPaths(
  selectionSet: SelectionSetNode,
  prefix: string[] = [],
): string[][] {
  const paths: string[][] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      const next = [...prefix, sel.name.value];
      if (sel.selectionSet?.selections?.length) {
        paths.push(...selectionSetToPaths(sel.selectionSet, next));
      } else {
        paths.push(next);
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
      paths.push(...selectionSetToPaths(sel.selectionSet, prefix));
    }
  }
  return paths;
}

/**
 * Peel one balanced outer `{ … }` wrapper when it spans the whole selection.
 */
function peelOuterPubSubSelectionObject(selection: string): string {
  const body = selection.trim();
  if (!body.startsWith('{') || !body.endsWith('}')) {
    return body;
  }
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '{') {
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0 && i !== body.length - 1) {
        return body;
      }
    }
  }
  return depth === 0 ? body.slice(1, -1).trim() : body;
}

function skipBalancedBraces(body: string, start: number): number {
  let depth = 0;
  for (let i = start; i < body.length; i++) {
    if (body[i] === '{') {
      depth++;
    } else if (body[i] === '}') {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return body.length;
}

/**
 * Top-level source field names from a pubsub JSONSelection object
 * (`{ id title: name }` -> `id`, `name`). Uses alias/source grammar so
 * `title: name` contributes `name`, not `title`. Skips `$args` / `$context`
 * paths and bare `$this` / composites; direct `$this.field` is a payload source.
 */
export function sourceFieldsFromPubSubSelection(selection: string | undefined): string[] {
  if (selection == null || selection === '') {
    return [];
  }
  const body = peelOuterPubSubSelectionObject(selection);
  const sources: string[] = [];
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /[\s,]/.test(body[i]!)) {
      i++;
    }
    if (i >= body.length) {
      break;
    }
    if (body[i] === '{') {
      i = skipBalancedBraces(body, i);
      continue;
    }
    const nameMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
    if (!nameMatch) {
      i++;
      continue;
    }
    let source = nameMatch[1]!;
    i += source.length;
    while (i < body.length && /\s/.test(body[i]!)) {
      i++;
    }
    if (body[i] === ':') {
      i++;
      while (i < body.length && /\s/.test(body[i]!)) {
        i++;
      }
      if (body[i] === '$') {
        // Direct `$this.field` reads the payload leaf; `$args` / `$context` /
        // bare `$this` / `$this { … }` do not.
        const thisField = /^\$this\.([A-Za-z_][\w]*)/.exec(body.slice(i));
        if (thisField) {
          source = thisField[1]!;
          i += thisField[0].length;
          while (i < body.length && /\s/.test(body[i]!)) {
            i++;
          }
        } else {
          while (i < body.length && !/[\s,{]/.test(body[i]!)) {
            i++;
          }
          if (body[i] === '{') {
            i = skipBalancedBraces(body, i);
          }
          continue;
        }
      } else {
        const srcMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
        if (!srcMatch) {
          continue;
        }
        source = srcMatch[1]!;
        i += source.length;
        while (i < body.length && /\s/.test(body[i]!)) {
          i++;
        }
      }
    }
    if (body[i] === '{') {
      // Composite mapping — leaf extras are not injected for these.
      i = skipBalancedBraces(body, i);
      continue;
    }
    if (/^[_A-Za-z]\w*$/.test(source)) {
      sources.push(source);
    }
  }
  return [...new Set(sources)];
}

export function hasUnconditionalUnaliasedField(
  selections: readonly SelectionNode[],
  fieldName: string,
): boolean {
  return selections.some(
    sel =>
      sel.kind === Kind.FIELD &&
      !sel.alias &&
      sel.name.value === fieldName &&
      !sel.directives?.length,
  );
}

function stableArgumentSignature(args: readonly ArgumentNode[] | undefined): string {
  if (!args?.length) {
    return '';
  }
  return [...args]
    .map(arg => print(arg))
    .sort()
    .join('\n');
}

/**
 * True when an unconditional unaliased field matches name and arguments, and
 * for composite keys every required child is covered the same way.
 */
export function hasMatchingUnconditionalField(
  selections: readonly SelectionNode[],
  field: FieldNode,
): boolean {
  const wantArgs = stableArgumentSignature(field.arguments);
  return selections.some(sel => {
    if (sel.kind !== Kind.FIELD || sel.alias || sel.directives?.length) {
      return false;
    }
    if (sel.name.value !== field.name.value) {
      return false;
    }
    if (stableArgumentSignature(sel.arguments) !== wantArgs) {
      return false;
    }
    if (!field.selectionSet) {
      return true;
    }
    if (!sel.selectionSet) {
      return false;
    }
    // `organization { name }` must not suppress `organization { id }`.
    return collectKeyFieldNodes(field.selectionSet).every(child =>
      hasMatchingUnconditionalField(sel.selectionSet!.selections, child),
    );
  });
}

/** Flatten key selection sets to top-level field nodes (preserves arguments). */
export function collectKeyFieldNodes(selectionSet: SelectionSetNode): FieldNode[] {
  const fields: FieldNode[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      fields.push(sel);
    } else if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
      fields.push(...collectKeyFieldNodes(sel.selectionSet));
    }
  }
  return fields;
}

function aliasNestedKeySelections(
  selectionSet: SelectionSetNode,
  keyAliasPrefix: string,
): SelectionSetNode {
  return {
    kind: Kind.SELECTION_SET,
    selections: selectionSet.selections.map(sel => {
      if (sel.kind === Kind.FIELD) {
        return {
          ...sel,
          alias: { kind: Kind.NAME, value: `${keyAliasPrefix}${sel.name.value}` },
          ...(sel.selectionSet
            ? { selectionSet: aliasNestedKeySelections(sel.selectionSet, keyAliasPrefix) }
            : {}),
        };
      }
      if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
        return {
          ...sel,
          selectionSet: aliasNestedKeySelections(sel.selectionSet, keyAliasPrefix),
        };
      }
      return sel;
    }),
  };
}

/**
 * Clone configured key fields with collision-safe aliases, keeping arguments
 * (e.g. `sku(region: "US")`). Argument-free leaves such as `id` stay unchanged
 * aside from the alias.
 */
export function buildAliasedKeyFieldNodes(
  keyFields: readonly FieldNode[],
  typeName: string,
  keyAliasPrefix: string,
  existingAliases?: Set<string>,
): FieldNode[] {
  const fields: FieldNode[] = [];
  for (const field of keyFields) {
    const alias = encodePubSubPublishKeyAlias(keyAliasPrefix, typeName, field.name.value);
    if (existingAliases?.has(alias)) {
      continue;
    }
    fields.push({
      ...field,
      alias: { kind: Kind.NAME, value: alias },
      ...(field.selectionSet
        ? { selectionSet: aliasNestedKeySelections(field.selectionSet, keyAliasPrefix) }
        : {}),
    });
  }
  return fields;
}

export function buildKeyPathFieldNodes(
  paths: string[][],
  typeName: string,
  keyAliasPrefix: string,
  existingAliases?: Set<string>,
): FieldNode[] {
  type KeyPathNode = { children: Map<string, KeyPathNode> };
  const root: KeyPathNode = { children: new Map() };
  for (const path of paths) {
    let cur = root;
    for (const seg of path) {
      let next = cur.children.get(seg);
      if (!next) {
        next = { children: new Map() };
        cur.children.set(seg, next);
      }
      cur = next;
    }
  }

  const toFieldNodes = (node: KeyPathNode, isTopLevel: boolean): FieldNode[] => {
    const fields: FieldNode[] = [];
    for (const [fieldName, child] of node.children) {
      const alias = isTopLevel
        ? encodePubSubPublishKeyAlias(keyAliasPrefix, typeName, fieldName)
        : `${keyAliasPrefix}${fieldName}`;
      if (isTopLevel && existingAliases?.has(alias)) {
        continue;
      }
      fields.push({
        kind: Kind.FIELD,
        alias: { kind: Kind.NAME, value: alias },
        name: { kind: Kind.NAME, value: fieldName },
        ...(child.children.size > 0
          ? {
              selectionSet: {
                kind: Kind.SELECTION_SET,
                selections: toFieldNodes(child, false),
              },
            }
          : {}),
      });
    }
    return fields;
  };

  return toFieldNodes(root, true);
}

export function collectClientResponseKeys(document: DocumentNode): Set<string> {
  const keys = new Set<string>();
  visit(document, {
    Field(node) {
      keys.add(node.alias?.value ?? node.name.value);
    },
  });
  return keys;
}

export function allocateNonConflictingPrefix(clientKeys: Set<string>, base: string): string {
  let prefix = base;
  let n = 0;
  const conflicts = () => {
    for (const key of clientKeys) {
      if (key.startsWith(prefix)) {
        return true;
      }
    }
    return false;
  };
  while (conflicts()) {
    n += 1;
    prefix = `${base}${n}_`;
  }
  return prefix;
}
