import {
  getNamedType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type GraphQLUnionType,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import { batchFieldPathsFromJsonSelection } from '@graphql-mesh/json-selection';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { parseSelectionSet } from '@graphql-tools/utils';
import { isLocalField } from '../../localFields.js';
import { markPlannerStitchKeyInject, mergeKeyResponseName } from '../../stitchKeyAlias.js';
import { EMPTY_FRAGMENTS } from '../../types.js';
import { fieldsConflict, hasArgumentsDeep } from '../selection/conflicts.js';
import { fieldNodeKey } from '../selection/fieldNodeKey.js';
import { stampSkipIncludeOntoFields } from '../selection/skipIncludeStamp.js';
import {
  decodeJsonPointerToken,
  ensureSelectionContainsPath,
  RESOLVE_TO_RSS_ALIAS_PREFIX,
  rootPathsFromSourceArgTemplates,
  SIMPLE_RESOLVE_TO_PARENT_PATH,
  tryObjectArgsToJsonSelection,
  type ResolveToArgMap,
  type ResolveToArgValue,
  type ResolveToPlanConfig,
} from './config.js';
import { readResolveToConfigForTypeField } from './interfaceInherit.js';
import {
  isResolveToJsonSourceArgs,
  parentPathsFromJsonSelection,
  resolveToJsonSourceArgsUsesBatch,
} from './jsonSelection/index.js';

/**
 * Explicit planning bag for one `buildQueryPlan` call. Filled once there,
 * then threaded read-only into planners (no module globals / AsyncLocalStorage).
 */
export type FieldNodesByFieldTable = Record<string, Record<string, FieldNode[]>>;

export type PlanCtx = {
  schema: GraphQLSchema;
  stitchingInfo: StitchingInfo;
  /** Accumulated incomplete-plan reasons for this build. */
  incompleteReasons: Set<string>;
  /** Labels-only bag for progressive-override / DPB handlers */
  context: any;
  /** Forced @skip/@include bag for DPB / getFieldsNotInSubschema */
  planVars: Record<string, any>;
  /** In-flight planning operation (alias-aware `@context` provider path walks). */
  operation: OperationDefinitionNode;
  /** Planning fragments for the in-flight operation. */
  fragments: Record<string, FragmentDefinitionNode>;
  /**
   * Client operation execute and projection read. Node planning stays on
   * {@link operation}. Execute stamps use this when pubsub inject widened the
   * planning document. Absent means the planning operation is also the client.
   */
  executeOperation?: OperationDefinitionNode;
  /** Client fragments paired with {@link executeOperation}. */
  executeFragments?: Record<string, FragmentDefinitionNode>;
  /**
   * Filtered copies of named fragments, one per ownership context. Planning
   * fills this while it keeps fragment spreads instead of expanding them.
   */
  ownedFragments?: {
    subschemaIds: WeakMap<Subschema, number>;
    nextSubschema: number;
    nextName: number;
    memo: Map<string, string | null>;
  };
  /**
   * Per-plan overlay for inferred `@resolveTo` key / requiredSelectionSet deps
   * and conflict aliases. Must not mutate shared `stitchingInfo.fieldNodesByField`
   * (stitch-time @requires / merge deps stay there).
   */
  fieldNodesByFieldOverlay: FieldNodesByFieldTable;
  /** Per-plan `{root.*}` remaps after requiredSelectionSet isolation. */
  resolveToRssRemaps: Map<string, Record<string, string>>;
  /**
   * When mutation `@pubsubPublish` key inject ran for this plan, ignore only
   * allocated inject aliases during shared-root owner ranking.
   */
  pubsubPublishInject?: {
    keyAliasPrefix: string;
    typenameAlias: string;
  };
};

/** Operation execute stamps read. Planning keeps {@link PlanCtx.operation}. */
export function stampOperation(planCtx: PlanCtx): OperationDefinitionNode {
  return planCtx.executeOperation ?? planCtx.operation;
}

/** Fragments execute stamps read. */
export function stampFragments(planCtx: PlanCtx): Record<string, FragmentDefinitionNode> {
  return planCtx.executeFragments ?? planCtx.fragments;
}

export function allocateResolveToRssAlias(
  fieldName: string,
  occupied: ReadonlySet<string>,
): string {
  const base = `${RESOLVE_TO_RSS_ALIAS_PREFIX}${fieldName}`;
  if (!occupied.has(base)) {
    return base;
  }
  let n = 1;
  while (occupied.has(`${base}_${n}`)) {
    n++;
  }
  return `${base}_${n}`;
}

/** Merged stitch-time deps + per-plan overlay (overlay wins per type.field). */
export function planFieldNodesByField(planCtx: PlanCtx): FieldNodesByFieldTable | undefined {
  const stitchingInfo = planCtx.stitchingInfo;
  const base = stitchingInfo.fieldNodesByField as FieldNodesByFieldTable | undefined;
  const overlay = planCtx.fieldNodesByFieldOverlay;
  if (!overlay || Object.keys(overlay).length === 0) {
    return base;
  }
  if (!base) {
    return overlay;
  }
  const out: FieldNodesByFieldTable = Object.create(null);
  for (const typeName of new Set([...Object.keys(base), ...Object.keys(overlay)])) {
    const baseType = base[typeName];
    const overType = overlay[typeName];
    if (!overType) {
      out[typeName] = baseType!;
      continue;
    }
    if (!baseType) {
      out[typeName] = overType;
      continue;
    }
    const merged: Record<string, FieldNode[]> = Object.create(null);
    for (const fieldName of new Set([...Object.keys(baseType), ...Object.keys(overType)])) {
      merged[fieldName] = overType[fieldName] ?? baseType[fieldName]!;
    }
    out[typeName] = merged;
  }
  return out;
}

export function overlayDepsForType(
  planCtx: PlanCtx,
  typeName: string,
): Record<string, FieldNode[]> {
  let byType = planCtx.fieldNodesByFieldOverlay[typeName];
  if (!byType) {
    byType = Object.create(null);
    planCtx.fieldNodesByFieldOverlay[typeName] = byType;
  }
  return byType;
}

export function rememberResolveToRssRemap(
  planCtx: PlanCtx,
  typeName: string,
  fieldName: string,
  naturalKey: string,
  alias: string,
): void {
  const mapKey = `${typeName}.${fieldName}`;
  const remaps = planCtx.resolveToRssRemaps.get(mapKey) ?? {};
  // Collapse remap chains so repeated isolation of the same dependency maps
  // every earlier source key straight to the final alias.
  for (const [from, to] of Object.entries(remaps)) {
    if (to === naturalKey) {
      remaps[from] = alias;
    }
  }
  remaps[naturalKey] = alias;
  planCtx.resolveToRssRemaps.set(mapKey, remaps);
}

export function resolveToRssRemapsForField(
  planCtx: PlanCtx,
  typeName: string,
  fieldName: string,
): Record<string, string> {
  return planCtx.resolveToRssRemaps.get(`${typeName}.${fieldName}`) ?? {};
}

const ROOT_PLACEHOLDER = /\{([^}]+)\}/g;

/**
 * Rewrite the leading field of one `root…` interpolation key onto its isolated
 * response key. Covers every form `splitRootInterpolationKey` accepts:
 * `root.x[...]` / `root.x.y` / `root.x#/p` (dotted, with index / pointer tails),
 * `root[x]` / `root['x']` / `root["x"]` (bracketed), and whole-root pointers
 * `root#/x/0/y` (first non-numeric segment is the field). Bare `root` and
 * unrelated fields are returned unchanged.
 */
function remapRootKey(key: string, remaps: Record<string, string>): string {
  // Preserve `{$this…}` spelling when remapping; internally treat as `root…`.
  const thisAlias = /^\$this(?:[.#|[\]]|$)/.test(key);
  const rootKey = thisAlias ? 'root' + key.slice('$this'.length) : key;
  const remapped = remapRootKeyAsRoot(rootKey, remaps);
  if (!thisAlias) {
    return remapped;
  }
  if (remapped === rootKey) {
    return key;
  }
  return '$this' + remapped.slice('root'.length);
}

function remapRootKeyAsRoot(key: string, remaps: Record<string, string>): string {
  const lookup = (name: string): string | undefined =>
    Object.hasOwn(remaps, name) ? remaps[name] : undefined;
  if (key.startsWith('root.')) {
    const head = /^root\.([^.[#]+)/.exec(key);
    const to = head && lookup(head[1]!);
    return to ? `root.${to}${key.slice(head![0].length)}` : key;
  }
  if (key.startsWith('root[')) {
    const quote = key[5];
    let name: string;
    let end: number;
    if (quote === "'" || quote === '"') {
      // Same backslash-escape decoding as normalizePrefixedBrackets.
      name = '';
      end = -1;
      for (let j = 6; j < key.length; j++) {
        const c = key[j]!;
        if (c === '\\' && j + 1 < key.length) {
          name += key[++j]!;
        } else if (c === quote && key[j + 1] === ']') {
          end = j + 2;
          break;
        } else {
          name += c;
        }
      }
      if (end < 0) {
        return key;
      }
    } else {
      const close = key.indexOf(']', 5);
      if (close < 0) {
        return key;
      }
      name = key.slice(5, close);
      end = close + 1;
    }
    const to = lookup(name);
    if (!to) {
      return key;
    }
    const open = quote === "'" || quote === '"' ? quote : '';
    return `root[${open}${to}${open}]${key.slice(end)}`;
  }
  if (key.startsWith('root#/')) {
    const segments = key.slice('root#'.length).split('/');
    for (let i = 1; i < segments.length; i++) {
      const seg = segments[i]!;
      if (!seg.length || /^\d+$/.test(seg)) {
        continue;
      }
      const to = lookup(decodeJsonPointerToken(seg));
      if (!to) {
        return key;
      }
      segments[i] = to;
      return `root#${segments.join('/')}`;
    }
  }
  return key;
}

function remapRootPathsInString(value: string, remaps: Record<string, string>): string {
  return value.replace(ROOT_PLACEHOLDER, (placeholder, inner: string) => {
    if (!inner.startsWith('root') && !inner.startsWith('$this')) {
      return placeholder;
    }
    // Interpolator key ends at the first `:` (default text) or `|` (modifiers).
    const colon = inner.indexOf(':');
    const pipe = inner.indexOf('|');
    const cut = Math.min(colon < 0 ? inner.length : colon, pipe < 0 ? inner.length : pipe);
    const key = inner.slice(0, cut);
    const remapped = remapRootKey(key, remaps);
    return remapped === key ? placeholder : `{${remapped}${inner.slice(cut)}}`;
  });
}

function remapRootPathsInArgValue(
  value: ResolveToArgValue,
  remaps: Record<string, string>,
): ResolveToArgValue {
  if (typeof value === 'string') {
    return remapRootPathsInString(value, remaps);
  }
  if (Array.isArray(value)) {
    return value.map(item => remapRootPathsInArgValue(item, remaps));
  }
  if (value != null && typeof value === 'object') {
    const out: Record<string, ResolveToArgValue> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = remapRootPathsInArgValue(v, remaps);
    }
    return out;
  }
  return value;
}

/**
 * Rewrite `{root…}` placeholders (dotted, bracketed, JSON-pointer, with
 * `#` / `|` / `:` tails) onto aliased response keys after isolation.
 */
export function remapRootPathsInResolveToTemplates(
  templates: Record<string, ResolveToArgValue>,
  remaps: Record<string, string>,
): Record<string, ResolveToArgValue> {
  if (!Object.keys(remaps).length) {
    return templates;
  }
  const out: Record<string, ResolveToArgValue> = {};
  for (const [arg, template] of Object.entries(templates)) {
    out[arg] = remapRootPathsInArgValue(template, remaps);
  }
  return out;
}

/**
 * Top-level Field nodes from a selection set (inline fragments flattened with
 * `@skip`/`@include` stamped onto fields; fragment spreads ignored). Used for
 * `@resolveTo(requiredSelectionSet:)`.
 */
export function collectTopLevelFieldsFromSelectionSet(selectionSet: SelectionSetNode): FieldNode[] {
  const out: FieldNode[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      out.push(sel);
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
      out.push(
        ...stampSkipIncludeOntoFields(
          collectTopLevelFieldsFromSelectionSet(sel.selectionSet),
          sel.directives,
        ),
      );
    }
  }
  return out;
}

/** fieldNodeKey identity ignoring alias (for idempotent requiredSelectionSet merges). */
export function fieldNodeKeyIgnoringAlias(field: FieldNode): string {
  return fieldNodeKey({ ...field, alias: undefined });
}

/**
 * Union requiredSelectionSet fields into deps, preserving aliases / args and
 * merging nested selections when the same name+args already exists (including
 * under an `__mesh_rss_*` alias from conflict isolation).
 */
export function mergeRequiredSelectionFields(
  deps: readonly FieldNode[],
  required: readonly FieldNode[],
): FieldNode[] {
  const byKey = new Map<string, FieldNode>();
  const byIdentity = new Map<string, string>();
  for (const dep of deps) {
    const key = fieldNodeKey(dep);
    byKey.set(key, dep);
    byIdentity.set(fieldNodeKeyIgnoringAlias(dep), key);
  }
  for (const field of required) {
    const identity = fieldNodeKeyIgnoringAlias(field);
    const existingKey = byIdentity.get(identity);
    const existing = existingKey ? byKey.get(existingKey) : undefined;
    if (!existing) {
      const key = fieldNodeKey(field);
      byKey.set(key, field);
      byIdentity.set(identity, key);
      continue;
    }
    const existingSelections = existing.selectionSet?.selections ?? [];
    const incomingSelections = field.selectionSet?.selections ?? [];
    // Only skip when the incoming selection set itself is empty — fragment-only
    // nests (e.g. `profile { ... on Profile { email } }`) must still merge.
    if (!incomingSelections.length) {
      continue;
    }
    const existingNested = existingSelections.filter((s): s is FieldNode => s.kind === Kind.FIELD);
    const incomingNested = incomingSelections.filter((s): s is FieldNode => s.kind === Kind.FIELD);
    const mergedNested = incomingNested.length
      ? mergeRequiredSelectionFields(existingNested, incomingNested)
      : existingNested;
    const otherExisting = existingSelections.filter(s => s.kind !== Kind.FIELD);
    const otherIncoming = incomingSelections.filter(s => s.kind !== Kind.FIELD);
    byKey.set(existingKey!, {
      ...existing,
      selectionSet: {
        kind: Kind.SELECTION_SET,
        selections: [...otherExisting, ...otherIncoming, ...mergedNested],
      },
    });
  }
  return [...byKey.values()];
}

export function ensureResolveToKeyFieldDeps(
  planCtx: PlanCtx,
  typeName: string,
  fieldNodes: readonly FieldNode[],
  stack: Set<string> = new Set(),
): void {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  const fragments = planCtx.fragments;
  const parentType = schema.getType(typeName);
  if (!parentType || !(isObjectType(parentType) || isInterfaceType(parentType))) {
    return;
  }
  const fields = parentType.getFields();
  for (const fieldNode of fieldNodes) {
    const fieldName = fieldNode.name.value;
    if (!isLocalField(stitchingInfo.localFields, typeName, fieldName)) {
      continue;
    }
    const resolveTo = readResolveToConfigForTypeField(parentType, fieldName);
    if (!resolveTo) {
      continue;
    }
    const parentPaths: string[][] = [];
    const addPath = (path: string) => {
      // Reject bracket / JSON-pointer segments so Island configs cannot pollute
      // fieldNodesByField with invalid GraphQL names.
      if (!SIMPLE_RESOLVE_TO_PARENT_PATH.test(path)) {
        return;
      }
      const parts = path.split('.').filter(p => p.length > 0);
      if (!parts.length || parts[0] === '__typename') {
        return;
      }
      parentPaths.push(parts);
    };
    if (resolveTo.keyField) {
      addPath(resolveTo.keyField);
    }
    // Batch `{root…}` / JSONSelection `$this` deps need parent fields after projection.
    const collectResolveToArgDepPaths = (
      templates: ResolveToPlanConfig['sourceArgs'],
      role: 'sourceArgs' | 'additionalArgs',
    ) => {
      const jsonSelection = isResolveToJsonSourceArgs(templates)
        ? templates
        : tryObjectArgsToJsonSelection(
            templates && typeof templates === 'object' ? (templates as ResolveToArgMap) : undefined,
          );
      if (jsonSelection) {
        if (
          role === 'sourceArgs' &&
          isResolveToJsonSourceArgs(templates) &&
          resolveToJsonSourceArgsUsesBatch(jsonSelection)
        ) {
          for (const path of batchFieldPathsFromJsonSelection(jsonSelection)) {
            addPath(path);
          }
        }
        for (const parts of parentPathsFromJsonSelection(jsonSelection, schema, typeName)) {
          if (parts.length) {
            addPath(parts.join('.'));
          }
        }
        return;
      }
      for (const path of rootPathsFromSourceArgTemplates(
        templates && typeof templates === 'object' ? (templates as ResolveToArgMap) : undefined,
        schema,
        typeName,
      )) {
        addPath(path);
      }
    };
    collectResolveToArgDepPaths(resolveTo.additionalArgs, 'additionalArgs');
    collectResolveToArgDepPaths(resolveTo.sourceArgs, 'sourceArgs');
    const requiredFieldsRaw = resolveTo.requiredSelectionSet
      ? collectTopLevelFieldsFromSelectionSet(parseSelectionSet(resolveTo.requiredSelectionSet))
      : [];
    if (!parentPaths.length && !requiredFieldsRaw.length) {
      continue;
    }
    // Inferred deps live on the per-plan overlay only — never mutate shared
    // stitchingInfo.fieldNodesByField (would leak into later operations).
    const byType = overlayDepsForType(planCtx, typeName);
    let deps = byType[fieldName];
    if (!deps) {
      const baseDeps = stitchingInfo.fieldNodesByField?.[typeName]?.[fieldName];
      deps = byType[fieldName] = baseDeps ? [...baseDeps] : [];
    }
    // Merge required selections before inferred `{root.*}` / keyField paths so
    // argued fields (e.g. `profile(lang: "tr")`) are reused by path injection
    // instead of a bare `profile` winning the later response-key merge.
    // Response-key conflicts with client selections are isolated later under
    // `__mesh_rss_*` (see `isolateResolveToDepAgainstSelection`).
    if (requiredFieldsRaw.length) {
      deps = mergeRequiredSelectionFields(deps, requiredFieldsRaw);
    }
    const rssRemaps = resolveToRssRemapsForField(planCtx, typeName, fieldName);
    for (const parts of parentPaths) {
      const head = parts[0]!;
      // After conflict isolation, argued required fields live under `__mesh_rss_*`.
      // That remapped dep already satisfies `{root.head}` — do not re-inject a bare
      // `head` (that would later overwrite client args on merge). Explicit aliases
      // like `joinId: authorId` must NOT block a bare `authorId` keyField path.
      const rssCovered = deps.some(
        d =>
          d.name.value === head &&
          typeof d.alias?.value === 'string' &&
          d.alias.value.startsWith(RESOLVE_TO_RSS_ALIAS_PREFIX),
      );
      if (rssRemaps[head] || rssCovered) {
        if (parts.length === 1) {
          continue;
        }
        const aliased =
          deps.find(d => d.alias?.value === rssRemaps[head]) ??
          deps.find(
            d =>
              d.name.value === head &&
              typeof d.alias?.value === 'string' &&
              d.alias.value.startsWith(RESOLVE_TO_RSS_ALIAS_PREFIX),
          );
        if (aliased) {
          const nested = ensureSelectionContainsPath(
            aliased.selectionSet ?? { kind: Kind.SELECTION_SET, selections: [] },
            parts.slice(1),
          );
          deps = deps.map(d =>
            d === aliased
              ? {
                  ...aliased,
                  selectionSet: nested.selections.length ? nested : aliased.selectionSet,
                }
              : d,
          );
          continue;
        }
      }
      const withPath = ensureSelectionContainsPath(
        { kind: Kind.SELECTION_SET, selections: deps },
        parts,
      );
      deps = withPath.selections.filter((s): s is FieldNode => s.kind === Kind.FIELD);
    }
    byType[fieldName] = deps;
  }

  if (stack.has(typeName)) {
    return;
  }
  stack.add(typeName);
  const walkNested = (
    named: GraphQLObjectType | GraphQLInterfaceType | GraphQLUnionType,
    selectionSet: SelectionSetNode | undefined,
  ): void => {
    if (!selectionSet) {
      return;
    }
    if (isUnionType(named)) {
      for (const sel of selectionSet.selections) {
        if (sel.kind === Kind.INLINE_FRAGMENT && sel.typeCondition) {
          const cond = schema.getType(sel.typeCondition.name.value);
          if (cond && (isObjectType(cond) || isInterfaceType(cond) || isUnionType(cond))) {
            walkNested(cond, sel.selectionSet);
          }
          continue;
        }
        if (sel.kind === Kind.FRAGMENT_SPREAD) {
          const fragment = fragments[sel.name.value];
          if (!fragment) {
            continue;
          }
          const cond = schema.getType(fragment.typeCondition.name.value);
          if (cond && (isObjectType(cond) || isInterfaceType(cond) || isUnionType(cond))) {
            walkNested(cond, fragment.selectionSet);
          }
        }
      }
      return;
    }
    const nestedFields: FieldNode[] = [];
    for (const sel of selectionSet.selections) {
      if (sel.kind === Kind.FIELD) {
        nestedFields.push(sel);
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        if (sel.typeCondition) {
          const cond = schema.getType(sel.typeCondition.name.value);
          if (cond && (isObjectType(cond) || isInterfaceType(cond) || isUnionType(cond))) {
            walkNested(cond, sel.selectionSet);
          }
        } else {
          walkNested(named, sel.selectionSet);
        }
      } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments[sel.name.value];
        if (!fragment) {
          continue;
        }
        const condType = schema.getType(fragment.typeCondition.name.value);
        if (
          condType &&
          (isObjectType(condType) || isInterfaceType(condType) || isUnionType(condType))
        ) {
          walkNested(condType, fragment.selectionSet);
        } else {
          walkNested(named, fragment.selectionSet);
        }
      }
    }
    if (nestedFields.length) {
      // Registers this type's `@resolveTo` deps and recurses into nested
      // selections (including further object/interface/union fields).
      ensureResolveToKeyFieldDeps(planCtx, named.name, nestedFields, stack);
    }
  };
  for (const fieldNode of fieldNodes) {
    const field = fields[fieldNode.name.value];
    if (!field?.type || !fieldNode.selectionSet) {
      continue;
    }
    const nestedNamed = getNamedType(field.type);
    if (isObjectType(nestedNamed) || isInterfaceType(nestedNamed) || isUnionType(nestedNamed)) {
      walkNested(nestedNamed, fieldNode.selectionSet);
    }
  }
  stack.delete(typeName);
}

export function isolateResolveToDepAgainstSelection(
  planCtx: PlanCtx,
  typeName: string,
  dep: FieldNode,
  occupiedResponseKeys: ReadonlySet<string>,
  /**
   * After combining every same-key owner's nested children, optionally refine
   * the merged field (e.g. re-partition for the fetch subschema) so foreign
   * children are not restored onto the aliased selection.
   */
  refineMerged?: (merged: FieldNode) => FieldNode,
): FieldNode {
  const stitchingInfo = planCtx.stitchingInfo;
  const naturalKey = dep.alias?.value ?? dep.name.value;
  const alias = allocateResolveToRssAlias(dep.name.value, occupiedResponseKeys);
  const beforeKey = fieldNodeKey(dep);
  // Update overlay copies only — seed from stitch-time base when first touched.
  // fieldNodeKey ignores children, so author.profile{id} and editor.profile{editorId}
  // share a key: merge every owner's nested selections into the aliased fetch so
  // remapped nodes still see editorId / id (not only the first owner's children).
  const mergedType = planFieldNodesByField(planCtx)?.[typeName];
  // Compatibility is not transitive: `maker { score(currency: 1) }` and
  // `maker { score(currency: 2) }` are each compatible with `maker { name }`.
  // The group therefore starts from `dep` and accepts a candidate only when it
  // conflicts with none of the owners already in the group.
  const sameKeyDeps: FieldNode[] = [dep];
  const sameDep = (d: FieldNode) =>
    d !== dep &&
    fieldNodeKey(d) === beforeKey &&
    (!dep.selectionSet ||
      sameKeyDeps.every(g => !fieldsConflict(d, g, planCtx.schema, planCtx.fragments)));
  if (mergedType) {
    for (const ownerDeps of Object.values(mergedType)) {
      for (const d of ownerDeps) {
        if (!sameKeyDeps.includes(d) && sameDep(d)) {
          sameKeyDeps.push(d);
        }
      }
    }
  }
  const withAllChildren =
    sameKeyDeps.length > 1
      ? (mergeRequiredSelectionFields(
          [dep],
          sameKeyDeps.filter(d => d !== dep),
        ).find(d => fieldNodeKeyIgnoringAlias(d) === fieldNodeKeyIgnoringAlias(dep)) ?? dep)
      : dep;
  const refined = refineMerged ? refineMerged(withAllChildren) : withAllChildren;
  let aliased: FieldNode = {
    ...refined,
    alias: { kind: Kind.NAME, value: alias },
  };
  // Merge keys are read by their response name, so without the mark a client alias
  // on the natural key (`upc: tag`) would be sent as the entity key. An argued
  // field, also below, is a variant of that field and must not stand in for it.
  if (!hasArgumentsDeep(aliased)) {
    aliased = markPlannerStitchKeyInject(aliased, mergeKeyResponseName(dep));
  }
  if (mergedType) {
    const byType = overlayDepsForType(planCtx, typeName);
    for (const [ownerField, ownerDeps] of Object.entries(mergedType)) {
      for (let i = 0; i < ownerDeps.length; i++) {
        if (sameKeyDeps.includes(ownerDeps[i]!)) {
          if (!byType[ownerField]) {
            byType[ownerField] = [...ownerDeps];
          }
          byType[ownerField]![i] = aliased;
          rememberResolveToRssRemap(planCtx, typeName, ownerField, naturalKey, alias);
        }
      }
    }
  }
  return aliased;
}
