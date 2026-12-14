import {
  getNamedType,
  getNullableType,
  isAbstractType,
  isInterfaceType,
  isListType,
  isObjectType,
  isUnionType,
  Kind,
  type FieldNode,
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type InlineFragmentNode,
  type SelectionSetNode,
} from 'graphql';
import { normalizeResolveToArgs } from '@graphql-mesh/json-selection';
import { getInterpolationKeys } from '@graphql-mesh/string-interpolation';
import type { Subschema } from '@graphql-tools/delegate';
import { getDirectiveExtensions, parseSelectionSet } from '@graphql-tools/utils';
import type { QueryPlanBuildNode } from '../../types.js';
import {
  collectResolveToArgStrings,
  evaluateResolveToArgValue,
  flattenSourceArgTemplates,
  mergeFlattenedResolveToArgTemplates,
  normalizePrefixedBrackets,
  parseResolveToArgPath,
  sourceArgsSupportedByResolveToWrite,
  templatesNeedFieldArgs,
  tryObjectArgsToJsonSelection,
  validateResolveToConfig,
  type ResolveToArgMap,
  type ResolveToArgPrimitive,
  type ResolveToArgValue,
} from './arg/index.js';
import {
  argsFromParentFromJsonSelection,
  isResolveToDottedResultSelection,
  nestedResultSelectionForField,
  parentPathsFromJsonSelection,
  remoteFieldPathsFromResultJsonSelection,
  topLevelResultFieldMappings,
} from './jsonSelection/index.js';

export {
  collectResolveToArgStrings,
  evaluateResolveToArgValue,
  flattenSourceArgTemplates,
  mergeFlattenedResolveToArgTemplates,
  normalizePrefixedBrackets,
  parseResolveToArgPath,
  sourceArgsSupportedByResolveToWrite,
  templatesNeedFieldArgs,
  tryObjectArgsToJsonSelection,
  validateResolveToConfig,
  type ResolveToArgMap,
  type ResolveToArgPrimitive,
  type ResolveToArgValue,
};

/**
 * Simple dotted identifier path (no brackets / JSON-pointer). Used when
 * injecting parent selections for `@resolveTo` join keys / `{root.*}` args.
 */
export const SIMPLE_RESOLVE_TO_PARENT_PATH = /^[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*$/;

/** Internal response-key prefix when requiredSelectionSet args collide with client fields. */
export const RESOLVE_TO_RSS_ALIAS_PREFIX = '__mesh_rss_';

/** `@resolveTo` directive args used by the backbone planner. */
export interface ResolveToPlanConfig {
  sourceName: string;
  sourceTypeName: string;
  sourceFieldName: string;
  /** Nested map (`{root.*}`) or string JSONSelection (`$this` / `$batch`). */
  sourceArgs?: ResolveToArgMap | string;
  /** Batch join: extra args (map or JSONSelection) merged beside packed keys / `$batch`. */
  additionalArgs?: ResolveToArgMap | string;
  result?: string;
  /** Connectors-style JSONSelection on the subgraph payload before write-back. */
  resultSelection?: string;
  /** Classic selection override used instead of the client field selection. */
  sourceSelectionSet?: string;
  /**
   * Parent fields this node needs available after projection (merged into
   * `fieldNodesByField` deps before inferred `{root.*}` / keyField paths).
   */
  requiredSelectionSet?: string;
  /** Classic abstract-result fragment under `result` when the path is abstract. */
  resultType?: string;
  /** Batch join: pack parent `keyField` values under `keysArg`. */
  keyField?: string;
  keysArg?: string;
  valueKeyField?: string;
}

/** Raw `@resolveTo` argument bag from directive extensions (old and/or new names). */
export function readResolveToDirectiveArgs(
  field: { extensions?: unknown; astNode?: unknown } | undefined,
): Record<string, unknown> | undefined {
  if (field == null) {
    return undefined;
  }
  const dirs = getDirectiveExtensions<{ resolveTo: Record<string, unknown> }>(field as any);
  return dirs?.resolveTo?.[0];
}

/**
 * Alias / coordinate diagnostics for a field's `@resolveTo` (empty when clean).
 * Prefer this before planning so conflict errors are not silent.
 */
export function resolveToAliasErrors(
  field: { extensions?: unknown; astNode?: unknown } | undefined,
  locationLabel: string,
): string[] {
  const raw = readResolveToDirectiveArgs(field);
  if (!raw) {
    return [];
  }
  return normalizeResolveToArgs(raw, locationLabel).errors;
}

export function readResolveToConfig(
  field: { extensions?: unknown; astNode?: unknown } | undefined,
  locationLabel = 'field',
): ResolveToPlanConfig | undefined {
  const raw = readResolveToDirectiveArgs(field);
  if (!raw) {
    return undefined;
  }
  const { config, errors } = normalizeResolveToArgs(raw, locationLabel);
  if (errors.length || !config) {
    return undefined;
  }
  if (config.sourceName && config.sourceTypeName && config.sourceFieldName) {
    return {
      sourceName: config.sourceName,
      sourceTypeName: config.sourceTypeName,
      sourceFieldName: config.sourceFieldName,
      sourceArgs: config.sourceArgs as ResolveToPlanConfig['sourceArgs'],
      additionalArgs: config.additionalArgs as ResolveToPlanConfig['additionalArgs'],
      result: config.result,
      resultSelection: config.resultSelection,
      sourceSelectionSet: config.sourceSelectionSet,
      requiredSelectionSet: config.requiredSelectionSet,
      resultType: config.resultType,
      keyField: config.keyField,
      keysArg: config.keysArg,
      valueKeyField: config.valueKeyField,
    };
  }
  return undefined;
}
/** RFC 6901 JSON-pointer token unescape (`~1` -> `/`, `~0` -> `~`). */
export function decodeJsonPointerToken(seg: string): string {
  return seg.replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * Normalize root brackets into dotted paths for dependency collectors:
 * `root[id][x]` / `root['id']` / `root["id"]` -> `root.id.x`.
 * Returns null when the bracket form is malformed.
 */
export function normalizeRootBrackets(key: string): string | null {
  return normalizePrefixedBrackets(key, 'root');
}

/**
 * Split a `{root…}` interpolation key into GraphQL base segments + JSON-pointer
 * identifier segments. Bare `{root}` → null (unsupported for field-path deps).
 * Accepts `root.id`, `root[id]`, `root['id']`, and `root#/id`.
 */
export function splitRootInterpolationKey(
  key: string,
): { base: string[]; pointer: string[] } | null {
  // `{$this…}` is an alias of `{root…}` (parent object).
  const aliased = /^\$this(?:[.#|[\]]|$)/.test(key) ? 'root' + key.slice('$this'.length) : key;
  if (aliased === 'root') {
    return null;
  }
  const normalized = normalizeRootBrackets(aliased);
  if (normalized == null) {
    return null;
  }
  const parsePointer = (ptrBody: string): string[] => {
    const pointer: string[] = [];
    if (!ptrBody.startsWith('/')) {
      return pointer;
    }
    for (const seg of ptrBody.slice(1).split('/')) {
      if (!seg.length || /^\d+$/.test(seg)) {
        continue;
      }
      pointer.push(decodeJsonPointerToken(seg));
    }
    return pointer;
  };
  // Whole-root pointer: `{root#/id}` — empty GraphQL base, pointer segments only.
  if (normalized.startsWith('root#')) {
    const rest = normalized.slice('root'.length).split('|', 1)[0]!;
    if (!rest.startsWith('#')) {
      return null;
    }
    return { base: [], pointer: parsePointer(rest.slice(1)) };
  }
  if (!normalized.startsWith('root.')) {
    return null;
  }
  let rest = normalized.slice('root.'.length).split('|', 1)[0]!;
  let pointer: string[] = [];
  const hashIdx = rest.indexOf('#');
  if (hashIdx >= 0) {
    pointer = parsePointer(rest.slice(hashIdx + 1));
    rest = rest.slice(0, hashIdx);
  }
  const base = parseResolveToResultPath(rest).filter(p => p.length > 0 && !/^\d+$/.test(p));
  return { base, pointer };
}

/** Named type at the end of a field path under `parentTypeName`, or undefined. */
function namedTypeAtFieldPath(
  schema: GraphQLSchema,
  parentTypeName: string,
  fieldPath: readonly string[],
): GraphQLNamedType | undefined {
  let type: GraphQLNamedType | undefined | null = schema.getType(parentTypeName);
  for (const seg of fieldPath) {
    if (!type || !(isObjectType(type) || isInterfaceType(type))) {
      return undefined;
    }
    const field = type.getFields()[seg];
    if (!field) {
      return undefined;
    }
    type = getNamedType(field.type as GraphQLOutputType);
  }
  return type ?? undefined;
}

/**
 * Field segments to inject / coalesce for a `{root…}` key. JSON-pointer tails
 * append GraphQL field segments only when the pointed-to parent is an object /
 * interface (`account#/id` → `account.id`). Scalar / leaf / union parents keep
 * the parent field only (`meta#/foo`, `account#/id` when `account` is a union):
 * the interpolator still applies `#` on the runtime object (no Island).
 */
export function parentFieldPathFromRootInterpolationKey(
  key: string,
  schema?: GraphQLSchema,
  parentTypeName?: string,
): string[] | null {
  const split = splitRootInterpolationKey(key);
  if (!split) {
    return null;
  }
  const { base, pointer } = split;
  if (!pointer.length) {
    return base.length ? base : null;
  }
  if (schema && parentTypeName) {
    const leaf = namedTypeAtFieldPath(schema, parentTypeName, base);
    if (leaf && (isObjectType(leaf) || isInterfaceType(leaf))) {
      const path = [...base];
      let cur: GraphQLNamedType | undefined = leaf;
      for (const seg of pointer) {
        if (!cur || isUnionType(cur) || !(isObjectType(cur) || isInterfaceType(cur))) {
          // Union / leaf mid-path: stop; parent-only path is enough for deps.
          break;
        }
        const field = cur.getFields()[seg];
        if (!field) {
          break;
        }
        path.push(seg);
        cur = getNamedType(field.type as GraphQLOutputType);
      }
      return path;
    }
    // Scalar / enum / union / leaf: parent field only; interpolator still applies `#`.
    return base.length ? base : null;
  }
  // No schema context (legacy callers): keep pointer segments.
  return [...base, ...pointer];
}

/** Map flattened `{root…}` templates -> parent path for deps/coalesce. */
export function argsFromParentTemplates(
  sourceArgs: ResolveToArgMap | undefined,
  schema?: GraphQLSchema,
  parentTypeName?: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [argName, value] of Object.entries(flattenSourceArgTemplates(sourceArgs))) {
    let found = false;
    for (const expr of collectResolveToArgStrings(value)) {
      for (const key of getInterpolationKeys(expr)) {
        // Bare `{root}`: no field-path deps yet (whole-parent enrichment not modeled).
        // Keep Fetch (Island would regress working nodes); sibling hydration races
        // stay a known limitation until enrichment deps land.
        if (
          key === 'root' ||
          key === '$this' ||
          (!key.startsWith('root.') &&
            !key.startsWith('root[') &&
            !key.startsWith('root#') &&
            !key.startsWith('$this.') &&
            !key.startsWith('$this[') &&
            !key.startsWith('$this#'))
        ) {
          continue;
        }
        // First `{root…}` path wins per arg (coalesce identity uses one path).
        const fieldPath = parentFieldPathFromRootInterpolationKey(key, schema, parentTypeName);
        if (fieldPath?.length) {
          out[argName] = fieldPath.join('.');
        }
        found = true;
        break;
      }
      if (found) {
        break;
      }
    }
  }
  return out;
}

/** Every `{root.*}` path in string templates (multi-placeholder and array args included). */
export function rootPathsFromSourceArgTemplates(
  sourceArgs: ResolveToArgMap | undefined,
  schema?: GraphQLSchema,
  parentTypeName?: string,
): string[] {
  const out: string[] = [];
  for (const expr of collectResolveToArgStrings(flattenSourceArgTemplates(sourceArgs))) {
    for (const key of getInterpolationKeys(expr)) {
      const fieldPath = parentFieldPathFromRootInterpolationKey(key, schema, parentTypeName);
      if (fieldPath?.length) {
        out.push(fieldPath.join('.'));
      }
    }
  }
  return out;
}

/** Map flattened `{args…}` templates -> gateway field arg path. */
export function argsFromFieldArgTemplates(
  sourceArgs: ResolveToArgMap | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [argName, value] of Object.entries(flattenSourceArgTemplates(sourceArgs))) {
    let found = false;
    for (const expr of collectResolveToArgStrings(value)) {
      for (const key of getInterpolationKeys(expr)) {
        const normalized =
          key === 'args' ||
          key.startsWith('args.') ||
          key.startsWith('args[') ||
          key === '$args' ||
          key.startsWith('$args.') ||
          key.startsWith('$args[')
            ? normalizePrefixedBrackets(key, 'args')
            : key;
        if (!normalized || normalized === 'args' || !normalized.startsWith('args.')) {
          continue;
        }
        const rest = normalized.slice('args.'.length).split(/[|#]/, 1)[0]!;
        if (rest.length) {
          out[argName] = rest;
        }
        found = true;
        break;
      }
      if (found) {
        break;
      }
    }
  }
  return out;
}

/** True when `keyField` ends on a list-valued parent field (classic loadMany). */
export function resolveToKeyFieldSelectsList(
  parentType: GraphQLObjectType | GraphQLInterfaceType | null | undefined,
  keyField: string,
): boolean {
  if (
    !parentType ||
    !(isObjectType(parentType) || isInterfaceType(parentType)) ||
    !SIMPLE_RESOLVE_TO_PARENT_PATH.test(keyField)
  ) {
    return false;
  }
  let current: GraphQLObjectType | GraphQLInterfaceType = parentType;
  const parts = keyField.split('.');
  for (let i = 0; i < parts.length; i++) {
    const field = current.getFields()[parts[i]!];
    if (!field) {
      return false;
    }
    if (i === parts.length - 1) {
      return isListType(getNullableType(field.type));
    }
    const next = getNamedType(field.type);
    if (!isObjectType(next) && !isInterfaceType(next)) {
      return false;
    }
    current = next;
  }
  return false;
}

/**
 * Derive parent field-path suffixes from `@resolveTo` template maps for
 * producer-wait dependency edges (handles dotted, bracket, and JSON-pointer
 * forms such as `{root.account#/num}` inside both string and array leaves).
 */
export function rootInputSuffixesFromResolveToTemplates(
  templates: Record<string, ResolveToArgValue> | undefined,
): string[][] {
  const inputSuffixes: string[][] = [];
  for (const expr of collectResolveToArgStrings(templates)) {
    for (const key of getInterpolationKeys(expr)) {
      const parts = parentFieldPathFromRootInterpolationKey(key);
      if (parts?.length) {
        inputSuffixes.push(parts);
      }
    }
  }
  return inputSuffixes;
}

/** Parent property paths needed by resolveToWrite for selection deps. */
export function resolveToWriteNeededParentPaths(
  write: NonNullable<Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>['resolveToWrite']>,
): string[][] {
  const out: string[][] = [];
  const add = (parts: string[]) => {
    if (!parts.length) {
      return;
    }
    out.push(parts);
  };
  if (write.argsFromParent) {
    for (const path of Object.values(write.argsFromParent)) {
      add(path.split('.').filter(p => p.length > 0 && !/^\d+$/.test(p)));
    }
  }
  if (write.sourceArgTemplates) {
    for (const expr of collectResolveToArgStrings(write.sourceArgTemplates)) {
      for (const key of getInterpolationKeys(expr)) {
        const parts = parentFieldPathFromRootInterpolationKey(key);
        if (parts?.length) {
          add(parts);
        }
      }
    }
  }
  if (write.sourceArgsJsonSelection) {
    for (const parts of parentPathsFromJsonSelection(write.sourceArgsJsonSelection)) {
      add(parts);
    }
  }
  return out;
}

/** Flatten nested `sourceArgs` for execute-time interpolation. */
export function sourceArgTemplatesFromResolveTo(
  sourceArgs: ResolveToArgMap | undefined,
): Record<string, ResolveToArgValue> | undefined {
  const out = flattenSourceArgTemplates(sourceArgs);
  return Object.keys(out).length ? out : undefined;
}

/**
 * Parse `@resolveTo(result:)` like lodash `toPath`: `items[0]` / `items.0` →
 * `['items','0']`. Numeric segments are list indices (skipped when wrapping
 * selections; used when extracting from the subgraph payload).
 */
export function parseResolveToResultPath(resultPath: string | undefined): string[] {
  if (resultPath == null || resultPath === '') {
    return [];
  }
  const out: string[] = [];
  // Split on `.` then further on `[n]` brackets (lodash.topath parity).
  for (const chunk of resultPath.split('.')) {
    if (!chunk.length) {
      continue;
    }
    const re = /([^[\]]+)|\[(\d+)\]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(chunk))) {
      out.push(m[1] ?? m[2]!);
    }
  }
  return out;
}

/** Wrap client selections under a `result` path (e.g. `items` then index skip). */
export function wrapSelectionUnderResultPath(
  selectionSet: SelectionSetNode | undefined,
  resultPath: string | undefined,
): SelectionSetNode {
  const clientSels = selectionSet?.selections ?? [];
  if (!resultPath) {
    return { kind: Kind.SELECTION_SET, selections: [...clientSels] };
  }
  // Skip numeric index segments — only field names become wrapping AST Fields.
  const parts = parseResolveToResultPath(resultPath).filter(p => p.length && !/^\d+$/.test(p));
  let sel: SelectionSetNode = {
    kind: Kind.SELECTION_SET,
    selections: [...clientSels],
  };
  for (let i = parts.length - 1; i >= 0; i--) {
    sel = {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.FIELD,
          name: { kind: Kind.NAME, value: parts[i]! },
          selectionSet: sel.selections.length ? sel : undefined,
        },
      ],
    };
  }
  return sel;
}

/**
 * Ensure `path` fields exist in a selection set (for `valueKeyField` joins).
 * When the leaf level is typed inline fragments only (e.g. sourceSelectionSet
 * `{ ... on Author { name } }`), inject inside those fragments so keys that
 * exist only on concrete types are not stripped as undefined interface fields.
 */
export function ensureSelectionContainsPath(
  selectionSet: SelectionSetNode,
  path: string[],
): SelectionSetNode {
  const fieldParts = path.filter(p => p.length && !/^\d+$/.test(p));
  if (!fieldParts.length) {
    return selectionSet;
  }
  const [head, ...rest] = fieldParts;
  const selections = [...selectionSet.selections];
  // Classic ensurePathInSelectionSet: only unaliased, unconditional fields
  // count as the key (`{ authorId: id }` / `@skip` on `id` must not satisfy
  // valueKeyField `id`).
  const existing = selections.find(
    (s): s is FieldNode =>
      s.kind === Kind.FIELD &&
      !s.alias &&
      s.name.value === head &&
      !(s.directives ?? []).some(d => d.name.value === 'skip' || d.name.value === 'include'),
  );
  if (existing) {
    if (!rest.length) {
      return selectionSet;
    }
    const nested = ensureSelectionContainsPath(
      existing.selectionSet ?? { kind: Kind.SELECTION_SET, selections: [] },
      rest,
    );
    return {
      kind: Kind.SELECTION_SET,
      selections: selections.map(s =>
        s === existing
          ? {
              ...existing,
              selectionSet: nested.selections.length ? nested : existing.selectionSet,
            }
          : s,
      ),
    };
  }
  // Prefer concrete-type fragments over a sibling field when the selection is
  // fragment-shaped (interface remotes drop undeclared top-level key fields).
  const typedFragments = selections.filter(
    (s): s is InlineFragmentNode => s.kind === Kind.INLINE_FRAGMENT && s.typeCondition != null,
  );
  if (typedFragments.length) {
    return {
      kind: Kind.SELECTION_SET,
      selections: selections.map(s => {
        if (s.kind !== Kind.INLINE_FRAGMENT || !s.typeCondition) {
          return s;
        }
        return {
          ...s,
          selectionSet: ensureSelectionContainsPath(
            s.selectionSet ?? { kind: Kind.SELECTION_SET, selections: [] },
            fieldParts,
          ),
        };
      }),
    };
  }
  const nested =
    rest.length > 0
      ? ensureSelectionContainsPath({ kind: Kind.SELECTION_SET, selections: [] }, rest)
      : undefined;
  selections.push({
    kind: Kind.FIELD,
    name: { kind: Kind.NAME, value: head! },
    selectionSet: nested?.selections.length ? nested : undefined,
  });
  return { kind: Kind.SELECTION_SET, selections };
}

/**
 * Classic selection factory parity: `sourceSelectionSet` replaces the client
 * selection; otherwise wrap the client (optionally with `resultType` fragment)
 * under `result`. Inject `valueKeyField` after JSON resultSelection rewrite and
 * before the `resultType` fragment so batch keys stay raw inside `... on Type { … }`.
 * With `sourceSelectionSet` + `result`, inject the key under the result path
 * (`items { name id }`, not wrapper-level `id` beside `items`).
 */
/**
 * Rewrite client fields onto JSON resultSelection sources so the remote query
 * asks for `displayName` when the client selects `name` mapped as
 * `name: displayName`. Nested selections under the rewritten field are kept.
 * Lookup uses the GraphQL field name (not the response alias) so
 * `label: name` still maps through `name: displayName`.
 */
function rewriteClientSelectionForResultJson(
  selectionSet: SelectionSetNode,
  resultSelection: string,
): SelectionSetNode {
  const mappings = topLevelResultFieldMappings(resultSelection);
  return {
    kind: Kind.SELECTION_SET,
    selections: selectionSet.selections.map(sel => {
      if (sel.kind !== Kind.FIELD) {
        return sel;
      }
      const source = mappings[sel.name.value];
      const nestedBody = nestedResultSelectionForField(resultSelection, sel.name.value);
      // Shorthand parents (`profile { name: displayName }`) have no top-level
      // alias entry; still rewrite nested client fields under the nested body.
      if (!source) {
        if (nestedBody && sel.selectionSet) {
          return {
            ...sel,
            selectionSet: rewriteClientSelectionForResultJson(sel.selectionSet, nestedBody),
          };
        }
        return sel;
      }
      const parts = source.split('.').filter(Boolean);
      if (!parts.length) {
        return sel;
      }
      if (parts.length === 1) {
        let nextSel: typeof sel =
          sel.name.value === parts[0]
            ? sel
            : {
                ...sel,
                // Remote response key is the source field; execute resultSelection maps
                // it back onto the client response key.
                alias: undefined,
                name: { kind: Kind.NAME, value: parts[0]! },
              };
        if (nestedBody && nextSel.selectionSet) {
          nextSel = {
            ...nextSel,
            selectionSet: rewriteClientSelectionForResultJson(nextSel.selectionSet, nestedBody),
          };
        }
        return nextSel;
      }
      // `person: payload.author` + `person { name }` → `payload { author { name } }`
      let inner: SelectionSetNode | undefined = sel.selectionSet;
      for (let i = parts.length - 1; i >= 1; i--) {
        inner = {
          kind: Kind.SELECTION_SET,
          selections: [
            {
              kind: Kind.FIELD,
              name: { kind: Kind.NAME, value: parts[i]! },
              selectionSet: inner,
            },
          ],
        };
      }
      return {
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: parts[0]! },
        selectionSet: inner,
      };
    }),
  };
}

export function resolveToSourceSelection(
  clientSelectionSet: SelectionSetNode | undefined,
  resolveTo: Pick<
    ResolveToPlanConfig,
    'result' | 'resultSelection' | 'sourceSelectionSet' | 'resultType' | 'valueKeyField'
  >,
): SelectionSetNode {
  let clientSelection: SelectionSetNode;
  if (resolveTo.sourceSelectionSet) {
    clientSelection = parseSelectionSet(resolveTo.sourceSelectionSet);
    if (resolveTo.valueKeyField) {
      // Dotted resultSelection clears classic `result`; still inject the key
      // under that dotted path inside an explicit sourceSelectionSet.
      const dottedWrap =
        resolveTo.resultSelection && isResolveToDottedResultSelection(resolveTo.resultSelection)
          ? resolveTo.resultSelection.trim()
          : undefined;
      const effectiveResultPath = resolveTo.result ?? dottedWrap;
      const resultFieldParts = parseResolveToResultPath(effectiveResultPath).filter(
        p => p.length > 0 && !/^\d+$/.test(p),
      );
      const keyParts = parseResolveToResultPath(resolveTo.valueKeyField);
      clientSelection = ensureSelectionContainsPath(clientSelection, [
        ...resultFieldParts,
        ...keyParts,
      ]);
    }
    // Classic: sourceSelectionSet is the full remote selection; `result` is
    // only used for payload extraction at execute.
    return clientSelection;
  }
  clientSelection = clientSelectionSet ?? {
    kind: Kind.SELECTION_SET,
    selections: [],
  };
  // JSON resultSelection reads source fields (e.g. `name: displayName`); fetch them
  // and rewrite client response keys onto those source fields for the remote query.
  // Inject valueKeyField after rewrite so `id: publicId` does not rename the raw
  // batch join key out of the remote selection.
  if (resolveTo.resultSelection && !isResolveToDottedResultSelection(resolveTo.resultSelection)) {
    clientSelection = rewriteClientSelectionForResultJson(
      clientSelection,
      resolveTo.resultSelection,
    );
    for (const path of remoteFieldPathsFromResultJsonSelection(resolveTo.resultSelection)) {
      clientSelection = ensureSelectionContainsPath(clientSelection, path);
    }
  }
  if (resolveTo.valueKeyField) {
    clientSelection = ensureSelectionContainsPath(
      clientSelection,
      parseResolveToResultPath(resolveTo.valueKeyField),
    );
  }
  if (resolveTo.resultType) {
    clientSelection = {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: {
            kind: Kind.NAMED_TYPE,
            name: { kind: Kind.NAME, value: resolveTo.resultType },
          },
          selectionSet: clientSelection,
        },
      ],
    };
  }
  // Dotted resultSelection wraps the remote selection like classic `result`.
  const wrapPath =
    resolveTo.result ??
    (resolveTo.resultSelection && isResolveToDottedResultSelection(resolveTo.resultSelection)
      ? resolveTo.resultSelection.trim()
      : undefined);
  return wrapSelectionUnderResultPath(clientSelection, wrapPath);
}

/** Client selection + optional valueKeyField, then wrap under `result`. */
/**
 * Walk a GraphQL output type along a result path (skipping list indexes),
 * matching classic additionalResolvers `getTypeByPath`.
 */
export function namedTypeAtResolveToResultPath(
  rootType: GraphQLOutputType | undefined,
  resultPath: string | undefined,
): ReturnType<typeof getNamedType> | undefined {
  if (rootType == null) {
    return undefined;
  }
  let current: GraphQLOutputType = rootType;
  for (const seg of parseResolveToResultPath(resultPath)) {
    if (/^\d+$/.test(seg)) {
      current = getNamedType(current) as GraphQLOutputType;
      continue;
    }
    const named = getNamedType(current);
    if (!isObjectType(named) && !isInterfaceType(named)) {
      return named;
    }
    const field = named.getFields()[seg];
    if (!field) {
      return undefined;
    }
    current = field.type;
  }
  return getNamedType(current);
}

export function resolveToBatchSourceSelection(
  clientSelectionSet: SelectionSetNode | undefined,
  resultPath: string | undefined,
  valueKeyField: string | undefined,
  opts?: {
    /** Gateway schema (for target field return type). */
    schema?: GraphQLSchema;
    /** Source/subgraph schema (for `result` field type). */
    sourceSchema?: GraphQLSchema;
    sourceTypeName?: string;
    sourceFieldName?: string;
    /** Parent type declaring the `@resolveTo` field (e.g. Book). */
    targetTypeName?: string;
    /** Gateway field name with `@resolveTo` (e.g. author). */
    targetFieldName?: string;
    /** Optional `@resolveTo(resultType:)`. */
    resultType?: string;
  },
): SelectionSetNode {
  // Unified sourceSelection path when abstract-result opts are absent.
  if (!opts?.sourceSchema || !resultPath || !opts.sourceTypeName || !opts.sourceFieldName) {
    return resolveToSourceSelection(clientSelectionSet, {
      result: resultPath,
      valueKeyField,
      resultType: opts?.resultType,
    });
  }
  let clientSelection: SelectionSetNode = clientSelectionSet ?? {
    kind: Kind.SELECTION_SET,
    selections: [],
  };
  if (valueKeyField) {
    clientSelection = ensureSelectionContainsPath(
      clientSelection,
      parseResolveToResultPath(valueKeyField).filter(p => p.length && !/^\d+$/.test(p)),
    );
  }

  // Classic generateSelectionSetFactory: when `result` lands on an abstract
  // type and the gateway field returns a concrete implementation, wrap
  // client/key selections in `... on Concrete` before nesting under result.
  const sourceSchema = opts?.sourceSchema;
  if (resultPath && sourceSchema && opts?.sourceTypeName && opts.sourceFieldName) {
    const sourceType = sourceSchema.getType(opts.sourceTypeName);
    const sourceField =
      sourceType && (isObjectType(sourceType) || isInterfaceType(sourceType))
        ? sourceType.getFields()[opts.sourceFieldName]
        : undefined;
    const resultFieldType = namedTypeAtResolveToResultPath(sourceField?.type, resultPath);
    if (resultFieldType && isAbstractType(resultFieldType)) {
      let concreteName = opts.resultType;
      if (!concreteName && opts.schema && opts.targetTypeName && opts.targetFieldName) {
        const parent = opts.schema.getType(opts.targetTypeName);
        const gwField =
          parent && (isObjectType(parent) || isInterfaceType(parent))
            ? parent.getFields()[opts.targetFieldName]
            : undefined;
        concreteName = gwField ? getNamedType(gwField.type).name : undefined;
      }
      if (concreteName && concreteName !== resultFieldType.name) {
        clientSelection = {
          kind: Kind.SELECTION_SET,
          selections: [
            {
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: {
                kind: Kind.NAMED_TYPE,
                name: { kind: Kind.NAME, value: concreteName },
              },
              selectionSet: clientSelection,
            },
          ],
        };
      }
    }
  }

  return wrapSelectionUnderResultPath(clientSelection, resultPath);
}
/**
 * Schema that owns `sourceFieldName` on `sourceTypeName` for a subschema node.
 * Prefer transformedSchema when the public/renamed field exists there so
 * resolveToBatchSourceSelection can resolve abstract result wrappers.
 */
export function resolveToNodeSourceSchema(
  subschema: Subschema,
  sourceTypeName: string | undefined,
  sourceFieldName: string,
): GraphQLSchema {
  if (sourceTypeName) {
    const transformed = subschema.transformedSchema;
    if (transformed) {
      const type = transformed.getType(sourceTypeName);
      if (
        type &&
        (isObjectType(type) || isInterfaceType(type)) &&
        type.getFields()[sourceFieldName] != null
      ) {
        return transformed;
      }
    }
  }
  return subschema.schema;
}

/**
 * Map a gateway `@resolveTo(sourceFieldName:)` onto the field name that exists
 * on the transport subgraph.
 *
 * Encapsulate hides the real source as `_encapsulated_<name>_<field>`:
 * - some paths use the subgraph/`sourceName` (`_encapsulated_BooksService_heartbeat`)
 * - the encapsulate transform uses the group name (`_encapsulated_library_heartbeat`)
 * Transport still exposes the original field (`heartbeat`). Prefer an exact
 * remote hit, then the gateway field name (authoritative encapsulate original),
 * then sourceName prefix, then a unique encapsulate group-prefix split.
 */
export function remoteFieldNameForResolveTo(
  remoteRoot: GraphQLObjectType | GraphQLInterfaceType | GraphQLNamedType | null | undefined,
  sourceFieldName: string,
  sourceName: string,
  gatewayFieldName?: string,
): string | undefined {
  if (!remoteRoot || (!isObjectType(remoteRoot) && !isInterfaceType(remoteRoot))) {
    return undefined;
  }
  const fields = remoteRoot.getFields();
  if (fields[sourceFieldName] != null) {
    return sourceFieldName;
  }
  // Prefix transform (`includeRootOperations`): mesh configs often name
  // `sourceFieldName` with the public prefixed form (`Githubsearch`) while the
  // transport subgraph still exposes the original (`search`). Strip `sourceName`
  // when that yields a real remote field (postgres-geodb / similar).
  if (sourceName.length > 0 && sourceFieldName.startsWith(sourceName)) {
    const stripped = sourceFieldName.slice(sourceName.length);
    if (stripped.length > 0 && fields[stripped] != null) {
      return stripped;
    }
  }
  // Encapsulate stamps `_encapsulated_<group>_<originalField>` while the gateway
  // field keeps the original name. Prefer that over guessing underscore splits
  // when both `heartbeat` and `group_heartbeat` exist on the remote.
  if (
    gatewayFieldName &&
    fields[gatewayFieldName] != null &&
    sourceFieldName.startsWith('_encapsulated_') &&
    sourceFieldName.endsWith(`_${gatewayFieldName}`)
  ) {
    return gatewayFieldName;
  }
  const bySource = `_encapsulated_${sourceName}_`;
  if (sourceFieldName.startsWith(bySource)) {
    const stripped = sourceFieldName.slice(bySource.length);
    if (stripped.length > 0 && fields[stripped] != null) {
      return stripped;
    }
  }
  if (sourceFieldName.startsWith('_encapsulated_')) {
    const rest = sourceFieldName.slice('_encapsulated_'.length);
    const matches: string[] = [];
    for (let i = rest.indexOf('_'); i !== -1; i = rest.indexOf('_', i + 1)) {
      const candidate = rest.slice(i + 1);
      if (candidate.length > 0 && fields[candidate] != null) {
        matches.push(candidate);
      }
    }
    // Ambiguous suffix matches (e.g. heartbeat vs group_heartbeat): refuse to
    // guess without an authoritative gateway field name.
    if (matches.length === 1) {
      return matches[0];
    }
  }
  return undefined;
}
