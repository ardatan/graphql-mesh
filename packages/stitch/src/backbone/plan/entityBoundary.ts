import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  Kind,
  type FieldNode,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { fieldNeedsEnclosingEntityKey } from './abstract/enclosingEntity.js';
import { concretesOnSubschema } from './abstract/expandHelpers.js';
import { entityTypeIsSelfRecursive } from './optimize/batchShape.js';
import { fieldAvailableOnSubschema, isEntityBoundaryType } from './ownership.js';
import { fieldNamesFromProvidesSelectionSet } from './provides.js';
import { planFieldNodesByField } from './resolveTo/deps.js';
import type { PlanCtx } from './resolveTo/deps.js';
import { fieldNodeKey } from './selection/fieldNodeKey.js';
import { mergeFieldNodes } from './selection/mergeFieldNodes.js';
import { mergeKeyFieldForInjection } from './selection/mergeKeyInject.js';
import { selectionSetHasUnaliasedField } from './selection/selectionSetHas.js';
import { selectionSetOf, TYPENAME_FIELD } from './selection/setBasics.js';

/**
 * True when `typeName` is fetched as an entity from more than one subgraph.
 * Single-subgraph types (e.g. Review on REVIEWS only) do not need subgraph
 * `__typename` leaves in lean docs — the gateway stamps concrete typenames.
 * Cross-subgraph entities (User, Product) still need them for representations.
 */
function entityNeedsSubgraphTypename(
  typeName: string,
  stitchingInfo: StitchingInfo | undefined,
): boolean {
  if (!stitchingInfo) {
    return true;
  }
  const merged = stitchingInfo.mergedTypes[typeName];
  if (!merged) {
    return false;
  }
  const targets = merged.targetSubschemas;
  if (targets == null) {
    return false;
  }
  if (typeof (targets as { size?: number }).size === 'number') {
    return (targets as { size: number }).size > 0;
  }
  if (Array.isArray(targets)) {
    return targets.length > 0;
  }
  return false;
}

/** Merge-key field names for a concrete/abstract type from stitching info. */
export function mergeKeyNamesForType(
  typeName: string,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): Set<string> {
  return new Set(mergeKeyFieldNodesForType(typeName, schema, stitchingInfo).map(f => f.name.value));
}

/**
 * Merge-key field nodes for a type (and its possible types), including composite
 * keys such as `warehouse { code }` with their nested selection sets.
 */
export function mergeKeyFieldNodesForType(
  typeName: string,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): FieldNode[] {
  const byName = new Map<string, FieldNode>();
  const addFrom = (name: string) => {
    const info = stitchingInfo.mergedTypes[name];
    if (!info) return;
    for (const ss of info.selectionSets.values()) {
      for (const k of ss.selections) {
        if (k.kind !== Kind.FIELD || k.name.value === '__typename') {
          continue;
        }
        const existing = byName.get(k.name.value);
        if (!existing) {
          byName.set(k.name.value, k);
        } else if (k.selectionSet || existing.selectionSet) {
          byName.set(k.name.value, mergeFieldNodes(existing, k));
        }
      }
    }
  };
  addFrom(typeName);
  const t = schema.getType(typeName);
  if (t && isAbstractType(t)) {
    for (const pt of schema.getPossibleTypes(t)) {
      addFrom(pt.name);
    }
  }
  return [...byName.values()];
}

/**
 * Keys-only selection for a nested entity under a reentry cut (Router QP
 * entityReuse stops the client tree here). Unions cannot hold bare member
 * key fields; emit each merged member's keys under `... on Member`.
 */
function nestedEntityKeysOnlySelection(
  typeName: string,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): SelectionSetNode {
  const type = schema.getType(typeName);
  if (type && isUnionType(type)) {
    const selections: SelectionNode[] = [TYPENAME_FIELD];
    for (const pt of schema.getPossibleTypes(type)) {
      if (!stitchingInfo.mergedTypes[pt.name]) {
        continue;
      }
      const ptKeyNodes = mergeKeyFieldNodesForType(pt.name, schema, stitchingInfo);
      if (!ptKeyNodes.length) {
        continue;
      }
      selections.push({
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: {
          kind: Kind.NAMED_TYPE,
          name: { kind: Kind.NAME, value: pt.name },
        },
        selectionSet: selectionSetOf([TYPENAME_FIELD, ...ptKeyNodes]),
      });
    }
    return selectionSetOf(selections);
  }
  const keys = mergeKeyFieldNodesForType(typeName, schema, stitchingInfo);
  return selectionSetOf([TYPENAME_FIELD, ...keys]);
}

/**
 * Re-entered entity under a parent entity field (Product.reviews → Review when
 * Review is already on the path). Mirrors Hive Router QP entityReuse shaping:
 * keep local leaves; back-edge to the parent keeps locals with nested entities
 * keys-only (not bare keys — that dropped siblings like User.reviews);
 * `@provides` nested entities expand once more; other nested entities stay keys-only.
 */
function shallowEntityReentrySelections(
  selectionSet: SelectionSetNode,
  subschema: Subschema,
  typeName: string,
  backEdgeParentType: string,
  planCtx: PlanCtx,
  entityPath: readonly string[],
  providedLeafNames?: ReadonlySet<string>,
): SelectionSetNode {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  const pathWithSelf = entityPath.includes(typeName) ? entityPath : [...entityPath, typeName];
  // First reentry of this type: allow one `@provides` side expand. Deeper
  // reentries (author.reviews under product.reviews.author) stay keys-only on
  // every nested entity — matches Router fragment `a` tails.
  const priorHits = entityPath.filter(t => t === typeName).length;
  const allowProvidesSideExpand = priorHits < 2;

  return shallowEntityBoundarySelections(
    selectionSet,
    subschema,
    typeName,
    planCtx,
    providedLeafNames,
    pathWithSelf,
    {
      backEdgeParentType,
      allowProvidesSideExpand,
    },
  );
}

/**
 * `depot { zone }` on an interface, where `zone` is loaded through the possible types: each
 * of them needs its key.
 */
function addPossibleTypeKeys(
  kept: SelectionNode[],
  selectionSet: SelectionSetNode,
  subschema: Subschema,
  typeName: string,
  planCtx: PlanCtx,
): void {
  const needsKeys = selectionSet.selections.some(
    s =>
      s.kind === Kind.FIELD &&
      fieldAvailableOnSubschema(subschema, typeName, s.name.value) &&
      fieldNeedsEnclosingEntityKey(planCtx, subschema, typeName, s),
  );
  if (!needsKeys) {
    return;
  }
  const { schema, stitchingInfo } = planCtx;
  for (const pt of concretesOnSubschema(subschema, typeName, schema)) {
    const ptKeyNodes = mergeKeyFieldNodesForType(pt.name, schema, stitchingInfo).filter(key =>
      fieldAvailableOnSubschema(subschema, pt.name, key.name.value),
    );
    if (
      ptKeyNodes.length &&
      !kept.some(s => s.kind === Kind.INLINE_FRAGMENT && s.typeCondition?.name.value === pt.name)
    ) {
      kept.push({
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: { kind: Kind.NAMED_TYPE, name: { kind: Kind.NAME, value: pt.name } },
        selectionSet: selectionSetOf(ptKeyNodes),
      });
    }
  }
}

/**
 * Under an entity-boundary nested selection, keep only `__typename`, merge
 * keys, and non-computed fields local to `subschema`. External fields and
 * nested computed fields are planned as separate nodes by appendNestedForFields.
 */
export function shallowEntityBoundarySelections(
  selectionSet: SelectionSetNode,
  subschema: Subschema,
  typeName: string,
  planCtx: PlanCtx,
  /**
   * Leaf names the parent field `@provides` on `subschema` (Review.author →
   * displayName): external on the child type but still returned by this node.
   */
  providedLeafNames?: ReadonlySet<string>,
  /**
   * Entity types already entered on this hop selection path (root entity first).
   * Re-entering a type uses Router-like entityReuse shaping instead of rebuilding
   * the full client tree (Review↔Product↔Review…).
   */
  entityPath: readonly string[] = [],
  /**
   * When set, this boundary is a reentry expand: nested entity policy follows
   * back-edge / `@provides` rules instead of unrestricted recursion.
   */
  reentry?: {
    backEdgeParentType: string;
    allowProvidesSideExpand: boolean;
  },
): SelectionSetNode {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  const mergeKeys = mergeKeyNamesForType(typeName, schema, stitchingInfo);
  const type = schema.getType(typeName);
  const kept: SelectionNode[] = [];
  let hasTypename = false;
  const pathForChildren = entityPath.includes(typeName) ? entityPath : [...entityPath, typeName];

  const injectFieldDeps = (ownerTypeName: string, fieldName: string): void => {
    // Gateway-local / computed field deps that *are* fetchable here
    // (Book.author → authorId) so nested Islands can run after shallowing.
    const deps = planFieldNodesByField(planCtx)?.[ownerTypeName]?.[fieldName];
    if (!deps?.length) {
      return;
    }
    const keptNames = new Set(
      kept.filter((s): s is FieldNode => s.kind === Kind.FIELD).map(s => s.name.value),
    );
    for (const dep of deps) {
      if (dep.name.value === '__typename') {
        continue;
      }
      if (!fieldAvailableOnSubschema(subschema, ownerTypeName, dep.name.value)) {
        continue;
      }
      if (keptNames.has(dep.name.value)) {
        // The key `site { code }` and the required `site { floor }` are both needed.
        const idx = dep.selectionSet
          ? kept.findIndex(
              s =>
                s.kind === Kind.FIELD &&
                s.selectionSet != null &&
                !s.directives?.length &&
                fieldNodeKey(s) === fieldNodeKey(dep),
            )
          : -1;
        if (idx >= 0) {
          kept[idx] = mergeFieldNodes(kept[idx] as FieldNode, dep);
        }
        continue;
      }
      // Keep composite key subtrees (e.g. warehouse { code }) when injecting deps.
      kept.push(dep);
      keptNames.add(dep.name.value);
    }
  };

  const keepField = (fieldSel: FieldNode, ownerTypeName: string): void => {
    const nestedName = fieldSel.name.value;
    if (nestedName === '__typename') {
      hasTypename ||= fieldSel.alias == null;
      kept.push(fieldSel);
      return;
    }
    if (mergeKeys.has(nestedName)) {
      // Retain composite merge-key selection subtrees (warehouse { code }).
      kept.push(fieldSel);
      return;
    }
    // Computed on any merged concrete that owns this field under the boundary.
    const ownerMerged = stitchingInfo.mergedTypes[ownerTypeName];
    const computedOnOwner =
      subschema.merge?.[ownerTypeName]?.fields?.[nestedName]?.computed === true;
    if (computedOnOwner) {
      injectFieldDeps(ownerTypeName, nestedName);
      return;
    }
    // Also skip if computed on a possible type when owner is abstract.
    const ownerGw = schema.getType(ownerTypeName);
    if (ownerGw && isAbstractType(ownerGw)) {
      for (const pt of schema.getPossibleTypes(ownerGw)) {
        if (subschema.merge?.[pt.name]?.fields?.[nestedName]?.computed) {
          injectFieldDeps(ownerTypeName, nestedName);
          injectFieldDeps(pt.name, nestedName);
          return;
        }
      }
    }
    if (
      !fieldAvailableOnSubschema(
        subschema,
        ownerTypeName,
        nestedName,
        !fieldSel.selectionSet && ownerTypeName === typeName ? providedLeafNames : undefined,
      ) &&
      !(
        ownerGw &&
        isAbstractType(ownerGw) &&
        schema
          .getPossibleTypes(ownerGw)
          .some(pt => fieldAvailableOnSubschema(subschema, pt.name, nestedName))
      )
    ) {
      // Foreign field: still pull fetchable key deps (same as partitionSelections).
      injectFieldDeps(ownerTypeName, nestedName);
      return;
    }
    if (!fieldSel.selectionSet) {
      kept.push(fieldSel);
      return;
    }
    // Resolve nested return type for further shallowing.
    let nestedReturnName: string | undefined;
    if (isObjectType(ownerGw) || isInterfaceType(ownerGw)) {
      const f = ownerGw.getFields()[nestedName];
      if (f) nestedReturnName = getNamedType(f.type).name;
    } else if (ownerGw && isAbstractType(ownerGw)) {
      for (const pt of schema.getPossibleTypes(ownerGw)) {
        const f = pt.getFields()[nestedName];
        if (f) {
          nestedReturnName = getNamedType(f.type).name;
          break;
        }
      }
    }
    if (nestedReturnName) {
      const nestedIsEntity = isEntityBoundaryType(nestedReturnName, schema, stitchingInfo);
      if (nestedIsEntity && reentry) {
        // Reentry policy (Router entityReuse):
        // - back-edge to the parent entity → identity keys + local client fields
        //   (bare keys-only dropped siblings like User.reviews under Review.author,
        //   leaving reviews:null with no follow-up hop)
        // - `@provides` nested entity → one side expand when allowed
        // - otherwise → keys only
        if (nestedReturnName === reentry.backEdgeParentType) {
          // Bare keys-only drops sibling client fields on the back-edge entity
          // (e.g. User.reviews under Review.author → reviews:null, no follow-up).
          // Shallow without a reentry flag so nested entity fields use normal
          // stripComputed shallowing (reviews { id } stays local) instead of
          // keys-only / recursive reentry that oscillates User↔Review.
          const providesSS = subschema.merge?.[typeName]?.fields?.[nestedName]?.provides;
          const providedFromField = providesSS
            ? fieldNamesFromProvidesSelectionSet(providesSS, nestedReturnName, schema)
            : providedLeafNames;
          kept.push({
            ...fieldSel,
            selectionSet: shallowEntityBoundarySelections(
              fieldSel.selectionSet,
              subschema,
              nestedReturnName,
              planCtx,
              providedFromField,
              pathForChildren,
            ),
          });
        } else if (
          reentry.allowProvidesSideExpand &&
          subschema.merge?.[typeName]?.fields?.[nestedName]?.provides != null
        ) {
          const providesSS = subschema.merge?.[typeName]?.fields?.[nestedName]?.provides;
          kept.push({
            ...fieldSel,
            selectionSet: shallowEntityBoundarySelections(
              fieldSel.selectionSet,
              subschema,
              nestedReturnName,
              planCtx,
              providesSS
                ? fieldNamesFromProvidesSelectionSet(providesSS, nestedReturnName, schema)
                : undefined,
              pathForChildren,
            ),
          });
        } else {
          kept.push({
            ...fieldSel,
            selectionSet: nestedEntityKeysOnlySelection(nestedReturnName, schema, stitchingInfo),
          });
        }
      } else if (
        nestedIsEntity &&
        pathForChildren.includes(nestedReturnName) &&
        // Self-recursive entities (many-plans Node.n*: Node) must keep the full
        // client tree; cutting them to keys drops shareable f* leaves. Mutual
        // cycles (Review↔Product) still take lean-schedule reentry below.
        !entityTypeIsSelfRecursive(nestedReturnName, schema, stitchingInfo)
      ) {
        // Reentering an entity already on the hop path (User under me.reviews.author).
        // Still honor @provides on this field so external leaves (username) stay on
        // the hop — bare reentry without providedLeafNames drops them as unavailable.
        const providesSS = subschema.merge?.[typeName]?.fields?.[nestedName]?.provides;
        const providedFromField = providesSS
          ? fieldNamesFromProvidesSelectionSet(providesSS, nestedReturnName, schema)
          : undefined;
        kept.push({
          ...fieldSel,
          selectionSet: shallowEntityReentrySelections(
            fieldSel.selectionSet,
            subschema,
            nestedReturnName,
            typeName,
            planCtx,
            pathForChildren,
            providedFromField,
          ),
        });
      } else {
        // Nested entity boundaries (Review.product -> Product): strip computed
        // leaves so @requires become follow-up nodes, but keep other leaves
        // including @provides/@external (Review.author.username). Full entity
        // shallow would drop those provided fields and force extra subgraph calls.
        const stripComputed = nestedIsEntity;
        kept.push({
          ...fieldSel,
          selectionSet: shallowMergedNestedSelections(
            fieldSel.selectionSet,
            subschema,
            nestedReturnName,
            planCtx,
            stripComputed,
            nestedIsEntity ? pathForChildren : entityPath,
          ),
        });
      }
    } else {
      kept.push({ ...fieldSel, selectionSet: undefined });
    }
  };

  for (const nested of selectionSet.selections) {
    if (nested.kind === Kind.FIELD) {
      keepField(nested, typeName);
      continue;
    }
    if (nested.kind === Kind.INLINE_FRAGMENT) {
      const cond = nested.typeCondition?.name.value ?? typeName;
      const inner = shallowEntityBoundarySelections(
        nested.selectionSet,
        subschema,
        cond,
        planCtx,
        providedLeafNames,
        pathForChildren,
        reentry,
      );
      if (inner.selections.length) {
        kept.push({ ...nested, selectionSet: inner });
      }
      continue;
    }
    // Fragment spreads: keep as-is (rare in planned selections).
    kept.push(nested);
  }

  // Delegation planners strip gateway-local nested fields (Book.author) before
  // shallow runs. Nested Islands still need those fields' key deps (authorId)
  // on this Fetch — inject fieldNodesByField deps for localFields on this
  // boundary even when the local field itself is absent from the selection.
  const localNames = stitchingInfo.localFields?.get(typeName);
  if (localNames?.size) {
    for (const fieldName of localNames) {
      if (fieldAvailableOnSubschema(subschema, typeName, fieldName)) {
        continue;
      }
      injectFieldDeps(typeName, fieldName);
    }
  }

  // Inject merge keys so follow-up nodes can identify the nested object.
  // Interfaces: only enrich *existing* concrete fragments with their keys.
  // Bare interface keys (or synthesizing new `... on HomeAddress { id }`
  // fragments) defeat type-conditioned @requires such as
  // `address { ... on WorkAddress { id } }` by also fetching id for HomeAddress.
  // Skip keys already present unaliased under inline fragments (client
  // `fragment Product on Product { upc }`). Aliased identity does not count;
  // inject full FieldNodes so composite keys keep nested selections.
  if (type && isInterfaceType(type)) {
    for (const pt of schema.getPossibleTypes(type)) {
      const ptKeyNodes = mergeKeyFieldNodesForType(pt.name, schema, stitchingInfo);
      if (!ptKeyNodes.length) {
        continue;
      }
      const fragIdx = kept.findIndex(
        s => s.kind === Kind.INLINE_FRAGMENT && s.typeCondition?.name.value === pt.name,
      );
      if (fragIdx < 0) {
        continue;
      }
      const frag = kept[fragIdx] as Extract<SelectionNode, { kind: Kind.INLINE_FRAGMENT }>;
      const inner = [...frag.selectionSet.selections];
      for (const keyNode of ptKeyNodes) {
        if (
          !selectionSetHasUnaliasedField(
            selectionSetOf(inner),
            keyNode.name.value,
            pt.name,
            schema,
            planCtx.fragments,
          )
        ) {
          inner.push(mergeKeyFieldForInjection(keyNode, selectionSetOf(inner), planCtx.fragments));
        }
      }
      if (
        !selectionSetHasUnaliasedField(
          selectionSetOf(inner),
          '__typename',
          pt.name,
          schema,
          planCtx.fragments,
        )
      ) {
        inner.unshift(TYPENAME_FIELD);
      }
      kept[fragIdx] = { ...frag, selectionSet: selectionSetOf(inner) };
    }
    addPossibleTypeKeys(kept, selectionSet, subschema, typeName, planCtx);
    if (!hasTypename) {
      kept.unshift(TYPENAME_FIELD);
    }
  } else if (type && isObjectType(type)) {
    const ss = () => selectionSetOf(kept);
    for (const keyNode of mergeKeyFieldNodesForType(typeName, schema, stitchingInfo)) {
      const key = keyNode.name.value;
      if (selectionSetHasUnaliasedField(ss(), key, typeName, schema, planCtx.fragments)) {
        const idx = kept.findIndex(
          s => s.kind === Kind.FIELD && s.alias == null && s.name.value === key,
        );
        if (idx >= 0 && keyNode.selectionSet && (kept[idx] as FieldNode).selectionSet == null) {
          kept[idx] = keyNode;
        } else if (idx >= 0 && keyNode.selectionSet && (kept[idx] as FieldNode).selectionSet) {
          kept[idx] = mergeFieldNodes(kept[idx] as FieldNode, keyNode);
        }
        continue;
      }
      kept.push(mergeKeyFieldForInjection(keyNode, ss(), planCtx.fragments));
    }
    if (!hasTypename && entityNeedsSubgraphTypename(typeName, stitchingInfo)) {
      kept.unshift(TYPENAME_FIELD);
    }
  } else if (type && isUnionType(type)) {
    // Unions: ensure each merged concrete has a key-bearing inline fragment.
    const presentConds = new Set<string>();
    for (const s of kept) {
      if (s.kind === Kind.INLINE_FRAGMENT && s.typeCondition) {
        presentConds.add(s.typeCondition.name.value);
      }
    }
    for (const pt of schema.getPossibleTypes(type)) {
      if (!stitchingInfo.mergedTypes[pt.name]) continue;
      const ptKeyNodes = mergeKeyFieldNodesForType(pt.name, schema, stitchingInfo);
      if (!ptKeyNodes.length) continue;
      if (!presentConds.has(pt.name)) {
        kept.push({
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: { kind: Kind.NAMED_TYPE, name: { kind: Kind.NAME, value: pt.name } },
          selectionSet: selectionSetOf([TYPENAME_FIELD, ...ptKeyNodes]),
        });
      } else {
        // Ensure keys exist inside existing fragment.
        const fragIdx = kept.findIndex(
          s => s.kind === Kind.INLINE_FRAGMENT && s.typeCondition?.name.value === pt.name,
        );
        if (fragIdx >= 0) {
          const frag = kept[fragIdx] as Extract<SelectionNode, { kind: Kind.INLINE_FRAGMENT }>;
          const inner = [...frag.selectionSet.selections];
          for (const keyNode of ptKeyNodes) {
            if (
              !selectionSetHasUnaliasedField(
                selectionSetOf(inner),
                keyNode.name.value,
                pt.name,
                schema,
                planCtx.fragments,
              )
            ) {
              inner.push(
                mergeKeyFieldForInjection(keyNode, selectionSetOf(inner), planCtx.fragments),
              );
            }
          }
          if (
            !selectionSetHasUnaliasedField(
              selectionSetOf(inner),
              '__typename',
              pt.name,
              schema,
              planCtx.fragments,
            )
          ) {
            inner.unshift(TYPENAME_FIELD);
          }
          kept[fragIdx] = { ...frag, selectionSet: selectionSetOf(inner) };
        }
      }
    }
    if (!hasTypename && !kept.some(s => s.kind === Kind.FIELD && s.name.value === '__typename')) {
      kept.unshift(TYPENAME_FIELD);
    }
  }

  return selectionSetOf(kept);
}

/**
 * For entity Fetches: under nested merged / abstract entity-boundary return
 * types, keep only `__typename`, merge keys, and non-computed fields local to
 * `subschema`. External fields and nested computed fields are planned as
 * separate nodes.
 */
export function shallowMergedNestedSelections(
  selectionSet: SelectionSetNode,
  subschema: Subschema,
  parentTypeName: string,
  planCtx: PlanCtx,
  /**
   * When true, drop computed (@requires) leaves on this type. Used for nested
   * entity selections under another node so they do not resolve without deps.
   * Top-level entity nodes leave this false so their own computed fields stay.
   */
  stripComputedLeaves = false,
  /**
   * Entity types already entered on this hop path. Defaults to `[parent]` when
   * `parentTypeName` is itself an entity boundary (entity Fetch root).
   */
  entityPath?: readonly string[],
): SelectionSetNode {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  const parentType = schema.getType(parentTypeName);
  if (
    !parentType ||
    (!isObjectType(parentType) && !isInterfaceType(parentType) && !isUnionType(parentType))
  ) {
    return selectionSet;
  }
  const path: readonly string[] =
    entityPath ??
    (isEntityBoundaryType(parentTypeName, schema, stitchingInfo) ? [parentTypeName] : []);
  // Union parents: only inline fragments / typename; rewrite each fragment.
  if (isUnionType(parentType)) {
    return shallowEntityBoundarySelections(
      selectionSet,
      subschema,
      parentTypeName,
      planCtx,
      undefined,
      path,
    );
  }
  const fieldComputedOnType = (fieldName: string, typeName: string): boolean =>
    subschema.merge?.[typeName]?.fields?.[fieldName]?.computed === true;

  const next: SelectionNode[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const cond = sel.typeCondition?.name.value ?? parentTypeName;
      next.push({
        ...sel,
        selectionSet: shallowMergedNestedSelections(
          sel.selectionSet,
          subschema,
          cond,
          planCtx,
          stripComputedLeaves,
          path,
        ),
      });
      continue;
    }
    if (sel.kind !== Kind.FIELD || !sel.selectionSet) {
      if (stripComputedLeaves && sel.kind === Kind.FIELD && !sel.selectionSet) {
        const fieldName = sel.name.value;
        if (fieldComputedOnType(fieldName, parentTypeName)) {
          // Object / interface itself marks the leaf computed: defer entirely.
          continue;
        }
        const parentGw = schema.getType(parentTypeName);
        if (parentGw && isAbstractType(parentGw)) {
          const possibles = schema.getPossibleTypes(parentGw);
          const nonComputedPts = possibles.filter(pt => {
            if (fieldComputedOnType(fieldName, pt.name)) {
              return false;
            }
            return isObjectType(pt) && pt.getFields()[fieldName] != null;
          });
          const anyComputed = possibles.some(pt => fieldComputedOnType(fieldName, pt.name));
          if (anyComputed) {
            // Some implementations compute this leaf: keep it only under
            // type conditions for non-computed concretes. Do not keep the bare
            // interface field (that would still resolve computed concretes
            // before their @requires deps are available).
            for (const pt of nonComputedPts) {
              next.push({
                kind: Kind.INLINE_FRAGMENT,
                typeCondition: {
                  kind: Kind.NAMED_TYPE,
                  name: { kind: Kind.NAME, value: pt.name },
                },
                selectionSet: {
                  kind: Kind.SELECTION_SET,
                  selections: [sel],
                },
              });
            }
            continue;
          }
        }
      }
      next.push(sel);
      continue;
    }
    const field = parentType.getFields()[sel.name.value];
    if (!field) {
      next.push(sel);
      continue;
    }
    const namedReturn = getNamedType(field.type);
    if (!isObjectType(namedReturn) && !isInterfaceType(namedReturn) && !isUnionType(namedReturn)) {
      next.push(sel);
      continue;
    }
    if (!isEntityBoundaryType(namedReturn.name, schema, stitchingInfo)) {
      next.push({
        ...sel,
        selectionSet: shallowMergedNestedSelections(
          sel.selectionSet,
          subschema,
          namedReturn.name,
          planCtx,
          stripComputedLeaves,
          path,
        ),
      });
      continue;
    }
    const providedSelection =
      stitchingInfo.mergedTypes[parentTypeName]?.providedSelectionsByField?.get(subschema)?.[
        sel.name.value
      ];
    const providedLeafNames = providedSelection
      ? fieldNamesFromProvidesSelectionSet(providedSelection, namedReturn.name, schema)
      : undefined;
    if (
      path.includes(namedReturn.name) &&
      !entityTypeIsSelfRecursive(namedReturn.name, schema, stitchingInfo)
    ) {
      // Prefer field @provides from merge config when plan-time map is empty.
      const providesSS =
        providedLeafNames == null
          ? subschema.merge?.[parentTypeName]?.fields?.[sel.name.value]?.provides
          : undefined;
      const provided =
        providedLeafNames ??
        (providesSS
          ? fieldNamesFromProvidesSelectionSet(providesSS, namedReturn.name, schema)
          : undefined);
      next.push({
        ...sel,
        selectionSet: shallowEntityReentrySelections(
          sel.selectionSet,
          subschema,
          namedReturn.name,
          parentTypeName,
          planCtx,
          path,
          provided,
        ),
      });
      continue;
    }
    next.push({
      ...sel,
      selectionSet: shallowEntityBoundarySelections(
        sel.selectionSet,
        subschema,
        namedReturn.name,
        planCtx,
        providedLeafNames,
        path,
      ),
    });
  }

  // When stripComputedLeaves drops a nested entity's only computed leaves
  // (e.g. product { acceptsNewReviews }), keep merge keys so follow-up nodes
  // can still identify the object. Mirrors shallowEntityBoundarySelections.
  // Skip keys already present unaliased for this parent type (bare field,
  // `... on Product { upc }`, or a Product fragment spread) so
  // federation-batching-plan queries stay lean. A key only under a concrete
  // sibling (`... on Toy { upc }`) does not cover the interface parent — inject
  // parent-level identity so Book (etc.) still has a follow-up key.
  // Inject full FieldNodes (composite keys keep `warehouse { code }`).
  if (stripComputedLeaves) {
    const mergeKeyNodes = mergeKeyFieldNodesForType(parentTypeName, schema, stitchingInfo);
    const ss = () => selectionSetOf(next);
    for (const keyNode of mergeKeyNodes) {
      const key = keyNode.name.value;
      if (selectionSetHasUnaliasedField(ss(), key, parentTypeName, schema, planCtx.fragments)) {
        // Upgrade a bare parent-level key to the composite selection when needed.
        const idx = next.findIndex(
          s => s.kind === Kind.FIELD && s.alias == null && s.name.value === key,
        );
        if (idx >= 0 && keyNode.selectionSet && (next[idx] as FieldNode).selectionSet == null) {
          next[idx] = keyNode;
        } else if (idx >= 0 && keyNode.selectionSet && (next[idx] as FieldNode).selectionSet) {
          next[idx] = mergeFieldNodes(next[idx] as FieldNode, keyNode);
        }
        continue;
      }
      if (
        fieldAvailableOnSubschema(subschema, parentTypeName, key) ||
        (isObjectType(parentType) && parentType.getFields()[key] != null) ||
        (isInterfaceType(parentType) && parentType.getFields()[key] != null)
      ) {
        next.push(mergeKeyFieldForInjection(keyNode, ss(), planCtx.fragments));
      }
    }
    if (isInterfaceType(parentType) || isUnionType(parentType)) {
      for (const pt of schema.getPossibleTypes(parentType)) {
        const ptKeyNodes = mergeKeyFieldNodesForType(pt.name, schema, stitchingInfo);
        if (!ptKeyNodes.length) {
          continue;
        }
        const fragIdx = next.findIndex(
          s => s.kind === Kind.INLINE_FRAGMENT && s.typeCondition?.name.value === pt.name,
        );
        if (fragIdx < 0) {
          continue;
        }
        const frag = next[fragIdx] as Extract<SelectionNode, { kind: Kind.INLINE_FRAGMENT }>;
        const inner = [...frag.selectionSet.selections];
        for (const keyNode of ptKeyNodes) {
          if (
            !selectionSetHasUnaliasedField(
              selectionSetOf(inner),
              keyNode.name.value,
              pt.name,
              schema,
              planCtx.fragments,
            )
          ) {
            inner.push(
              mergeKeyFieldForInjection(keyNode, selectionSetOf(inner), planCtx.fragments),
            );
          }
        }
        next[fragIdx] = { ...frag, selectionSet: selectionSetOf(inner) };
      }
      addPossibleTypeKeys(next, selectionSet, subschema, parentTypeName, planCtx);
    }
    if (
      !selectionSetHasUnaliasedField(
        ss(),
        '__typename',
        parentTypeName,
        schema,
        planCtx.fragments,
      ) &&
      entityNeedsSubgraphTypename(parentTypeName, stitchingInfo)
    ) {
      next.unshift(TYPENAME_FIELD);
    }
  }

  return selectionSetOf(next);
}
