import { Kind, type FieldNode, type GraphQLSchema, type SelectionSetNode } from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import {
  getContextProviders,
  parseContextSelectionPath,
  pathSegmentMatchesContextKey,
} from '../../contextArguments.js';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import { memoFetchFlattenPaths, memoSelectedFieldNames } from '../planCaches.js';
import { resolveToWriteNeededParentPaths } from '../resolveTo/config.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import {
  addKeyPathsFromContextPath,
  keySelectionSetsForSubschema,
  selectionsShareLeaf,
} from './dependsOnHelpers.js';
import { entityTypeKey } from './fetchKeys.js';
import { fetchFlattenPaths, pathIsPrefix, pathsEqual } from './paths.js';
import { collectSelectedFieldNames, findMergeFieldConfig } from './requires.js';

function flattenPathsFor(fetch: Extract<PlanDraftNode, { kind: 'Fetch' }>, planCtx?: PlanCtx) {
  return planCtx
    ? memoFetchFlattenPaths(planCtx, fetch, () => fetchFlattenPaths(fetch))
    : fetchFlattenPaths(fetch);
}

/**
 * True when `earlier` sits on the declared provider occurrence and selects the
 * context path: at the provider selecting the root key, or under
 * provider/…/ctxPrefix selecting the next segment.
 */

export function earlierProvidesContextAtProvider(
  earlier: PathSegment[],
  providerPath: PathSegment[],
  ctxPath: readonly string[],
  provided: ReadonlySet<string>,
): boolean {
  if (!ctxPath.length) {
    return false;
  }
  if (pathsEqual(earlier, providerPath)) {
    // At User: `preferences { isoCode }` → top-level name `preferences`.
    // Schema field name is what collectSelectedFieldNames records even when
    // the bridge was injected under `__mesh_ctx_preferences`.
    return provided.has(ctxPath[0]!);
  }
  if (!(pathIsPrefix(providerPath, earlier) && earlier.length > providerPath.length)) {
    return false;
  }
  const intoCtx = earlier.slice(providerPath.length);
  if (intoCtx.length > ctxPath.length) {
    return false;
  }
  for (let i = 0; i < intoCtx.length; i++) {
    // Match natural keys and allocated bridge response keys
    // (`__mesh_ctx_preferences` / `__mesh_ctx_preferences_1`).
    if (!pathSegmentMatchesContextKey(intoCtx[i]!, ctxPath[i]!)) {
      return false;
    }
  }
  // At provider/preferences: need isoCode (next segment). Full ctx path means
  // earlier is the leaf selection node — scalars are not entity Fetches.
  if (intoCtx.length >= ctxPath.length) {
    return false;
  }
  return provided.has(ctxPath[intoCtx.length]!);
}

/** Context Key sequences + declared provider type names for `@fromContext` fields. */

export function collectContextNeeds(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  typeName: string,
  selectionSet: SelectionSetNode,
  out: Array<{ path: string[]; providers: string[] }> = [],
  planCtx?: PlanCtx,
): Array<{ path: string[]; providers: string[] }> {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      collectContextNeeds(
        schema,
        stitchingInfo,
        subschema,
        sel.typeCondition?.name.value ?? typeName,
        sel.selectionSet,
        out,
        planCtx,
      );
      continue;
    }
    if (sel.kind !== Kind.FIELD || sel.name.value === '__typename') {
      continue;
    }
    const cfg = findMergeFieldConfig(stitchingInfo, subschema, typeName, sel.name.value, planCtx);
    if (!cfg?.contextArguments?.length) {
      continue;
    }
    for (const ca of cfg.contextArguments) {
      const providers = getContextProviders(schema, stitchingInfo, ca.context);
      if (!providers.length) {
        continue;
      }
      const paths: string[][] = [];
      addKeyPathsFromContextPath(parseContextSelectionPath(ca.selection), paths);
      for (const path of paths) {
        out.push({ path, providers });
      }
    }
  }
  return out;
}

/**
 * True when `earlier` sits under `later`'s path and provides fields that
 * appear in `later`'s nested entity-key selection (e.g. ProductList.products
 * keys need `pid` from a Product node at `…/products`).
 */
export function nestedEntityKeyDependsOn(
  stitchingInfo: StitchingInfo,
  later: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  earlier: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  planCtx?: PlanCtx,
): boolean {
  if (!later.entityTypeName || !earlier.entityTypeName) {
    return false;
  }
  const merged = stitchingInfo.mergedTypes[later.entityTypeName];
  const keySels = keySelectionSetsForSubschema(merged, later.subschema);
  if (!keySels.length) {
    return false;
  }
  const laterPaths = flattenPathsFor(later, planCtx);
  const earlierPaths = flattenPathsFor(earlier, planCtx);
  const provided = new Set(
    planCtx
      ? memoSelectedFieldNames(planCtx, earlier, () =>
          collectSelectedFieldNames(earlier.selectionSet),
        )
      : collectSelectedFieldNames(earlier.selectionSet),
  );
  provided.delete('__typename');
  if (!provided.size) {
    return false;
  }
  for (const keySel of keySels) {
    for (const lp of laterPaths) {
      for (const ep of earlierPaths) {
        if (!(pathIsPrefix(lp, ep) && ep.length > lp.length)) {
          continue;
        }
        const suffix = ep.slice(lp.length).map(String);
        let cursor: SelectionSetNode | undefined = keySel;
        for (let i = 0; i < suffix.length; i++) {
          if (!cursor) {
            break;
          }
          const seg = suffix[i]!;
          let next: SelectionSetNode | undefined;
          for (const sel of cursor.selections) {
            if (sel.kind !== Kind.FIELD) {
              continue;
            }
            const key = sel.alias?.value ?? sel.name.value;
            if (key !== seg && sel.name.value !== seg) {
              continue;
            }
            if (i === suffix.length - 1) {
              // earlier is at this key field - need any nested key leaf it provides.
              if (!sel.selectionSet) {
                if (provided.has(sel.name.value)) {
                  return true;
                }
                break;
              }
              for (const leaf of sel.selectionSet.selections) {
                if (
                  leaf.kind === Kind.FIELD &&
                  leaf.name.value !== '__typename' &&
                  provided.has(leaf.name.value)
                ) {
                  return true;
                }
              }
            }
            next = sel.selectionSet;
            break;
          }
          cursor = next;
        }
      }
    }
  }
  return false;
}

/**
 * Enrichment for first-class `@resolveTo`: later.resolveToWrite reads parent
 * props via argsFromParent / sourceArgTemplates (`{root…}`).
 * - Same flatten path: earlier selects the first segment (`account` for
 *   `account.id`).
 * - Descendant path: earlier at `laterPath + account` selecting `id` also
 *   gates a node that needs `account.id` (remote nested hydration).
 * Kept out of the prefix loop's same-path exclusion (avoids A↔B cycles there).
 */
export function resolveToArgsDependsOn(
  later: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  earlier: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  planCtx?: PlanCtx,
): boolean {
  const write = later.resolveToWrite;
  if (!write) {
    return false;
  }
  const neededPaths = resolveToWriteNeededParentPaths(write);
  if (!neededPaths.length) {
    return false;
  }
  const laterPaths = flattenPathsFor(later, planCtx);
  const earlierPaths = flattenPathsFor(earlier, planCtx);
  // Root resolveToWrite reads `{root.*}` from GraphQL rootValue, not from
  // sibling root mutation results. Enrichment waits here can invert mutation
  // document order after equal-depth cycle stripping.
  if (laterPaths.every(p => p.length === 0) && earlierPaths.every(p => p.length === 0)) {
    return false;
  }
  // resolveToWrite providers only write `responseKey` onto the parent — nested
  // selections (author { id }) are not parent-field writes and must not fake a
  // provider for `{root.id}` / sibling deps. Ordinary entity Fetches still use
  // selection-based matching.
  const provided = earlier.resolveToWrite
    ? new Set(earlier.resolveToWrite.responseKey ? [earlier.resolveToWrite.responseKey] : [])
    : collectSelectedFieldNames(earlier.selectionSet);
  for (const lp of laterPaths) {
    for (const ep of earlierPaths) {
      if (pathsEqual(lp, ep)) {
        for (const need of neededPaths) {
          if (need[0] && provided.has(need[0])) {
            return true;
          }
        }
        continue;
      }
      // earlier at a nested path under later: must match a prefix of a needed
      // parent path and provide the next segment (targets.account → num).
      // Ordinary Fetches use selection names; nested resolveToWrite nodes use
      // `responseKey` only (via `provided` above) so author { id } nested
      // selections cannot fake a `{root.id}` provider.
      if (!(pathIsPrefix(lp, ep) && ep.length > lp.length)) {
        continue;
      }
      const into = ep.slice(lp.length).map(String);
      for (const need of neededPaths) {
        if (into.length >= need.length) {
          continue;
        }
        let prefixMatch = true;
        for (let i = 0; i < into.length; i++) {
          if (into[i] !== need[i]) {
            prefixMatch = false;
            break;
          }
        }
        if (!prefixMatch) {
          continue;
        }
        const next = need[into.length];
        if (next && provided.has(next)) {
          return true;
        }
      }
    }
  }
  return false;
}

export function entityKeyDependsOn(
  stitchingInfo: StitchingInfo,
  later: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  earlier: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  planCtx?: PlanCtx,
): boolean {
  if (!later.entityTypeName || !earlier.entityTypeName) {
    return false;
  }
  if (later.entityTypeName !== earlier.entityTypeName) {
    return false;
  }
  const laterPaths = flattenPathsFor(later, planCtx);
  const earlierPaths = flattenPathsFor(earlier, planCtx);
  let samePath = false;
  for (const lp of laterPaths) {
    for (const ep of earlierPaths) {
      if (pathsEqual(lp, ep)) {
        samePath = true;
        break;
      }
    }
    if (samePath) {
      break;
    }
  }
  if (!samePath) {
    return false;
  }
  const merged = stitchingInfo.mergedTypes[later.entityTypeName];
  if (!merged) {
    return false;
  }
  // Only this node's entity key selection - do not widen to every uniqueFields
  // entry (that falsely edges LINK↔PRICE via `price` and creates cycles).
  // Multi-entryPoints: any key field from any entry can satisfy the node.
  const keyFields: FieldNode[] = [];
  for (const keySel of keySelectionSetsForSubschema(merged, later.subschema)) {
    for (const sel of keySel.selections) {
      if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
        keyFields.push(sel);
      }
    }
  }
  if (!keyFields.length) {
    return false;
  }
  const provided = planCtx
    ? memoSelectedFieldNames(planCtx, earlier, () =>
        collectSelectedFieldNames(earlier.selectionSet),
      )
    : collectSelectedFieldNames(earlier.selectionSet);
  const laterSelects = planCtx
    ? memoSelectedFieldNames(planCtx, later, () => collectSelectedFieldNames(later.selectionSet))
    : collectSelectedFieldNames(later.selectionSet);
  for (const keyField of keyFields) {
    const k = keyField.name.value;
    if (!provided.has(k)) {
      continue;
    }
    // Parent object gains `k` from earlier; later's representations need it.
    // Skip when later already selects `k` (it can carry its own key).
    if (laterSelects.has(k)) {
      continue;
    }
    if (
      keyField.selectionSet &&
      !selectionsShareLeaf([keyField], earlier.selectionSet.selections)
    ) {
      continue;
    }
    return true;
  }
  return false;
}

export function collectEntityFetchOrders(
  node: PlanDraftNode,
  locs: Array<{
    fetch: Extract<PlanDraftNode, { kind: 'Fetch' }>;
    order: number;
  }>,
  counter: { n: number },
): void {
  if (node.kind === 'Fetch') {
    if (entityTypeKey(node)) {
      locs.push({ fetch: node, order: counter.n });
    }
    counter.n++;
    if (node.continue) {
      collectEntityFetchOrders(node.continue, locs, counter);
    }
    return;
  }
  if (node.kind === 'Island' || node.kind === 'Subscription') {
    if (node.continue) {
      collectEntityFetchOrders(node.continue, locs, counter);
    }
    return;
  }
  if (node.kind === 'Condition') {
    if (node.ifClause) {
      collectEntityFetchOrders(node.ifClause, locs, counter);
    }
    if (node.elseClause) {
      collectEntityFetchOrders(node.elseClause, locs, counter);
    }
    return;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      collectEntityFetchOrders(child, locs, counter);
    }
  }
}

export function applyFetchOrderUpdates(
  node: PlanDraftNode,
  updates: Map<number, Extract<PlanDraftNode, { kind: 'Fetch' }> | null>,
  counter: { n: number },
): PlanDraftNode | null {
  if (node.kind === 'Fetch') {
    const my = counter.n++;
    let next: Extract<PlanDraftNode, { kind: 'Fetch' }> | null = node;
    if (updates.has(my)) {
      next = updates.get(my) ?? null;
    }
    if (!next) {
      return null;
    }
    if (!next.continue) {
      return next;
    }
    const cont = applyFetchOrderUpdates(next.continue, updates, counter);
    if (!cont) {
      return { ...next, continue: undefined };
    }
    return cont === next.continue ? next : { ...next, continue: cont };
  }
  if (node.kind === 'Island' || node.kind === 'Subscription') {
    if (!node.continue) {
      return node;
    }
    const cont = applyFetchOrderUpdates(node.continue, updates, counter);
    if (!cont) {
      return { ...node, continue: undefined };
    }
    return { ...node, continue: cont };
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause
        ? (applyFetchOrderUpdates(node.ifClause, updates, counter) ?? undefined)
        : undefined,
      elseClause: node.elseClause
        ? (applyFetchOrderUpdates(node.elseClause, updates, counter) ?? undefined)
        : undefined,
    };
  }
  if (node.kind !== 'Sequence' && node.kind !== 'Parallel') {
    return node;
  }
  const next: PlanDraftNode[] = [];
  for (const child of node.nodes) {
    const mapped = applyFetchOrderUpdates(child, updates, counter);
    if (mapped) {
      next.push(mapped);
    }
  }
  if (!next.length) {
    return null;
  }
  if (next.length === 1) {
    return next[0]!;
  }
  return { kind: node.kind, nodes: next };
}
