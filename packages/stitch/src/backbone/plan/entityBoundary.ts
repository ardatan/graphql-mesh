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
import { sharesFragments } from '../referencedFragments.js';
import { mergeKeyResponseName } from '../stitchKeyAlias.js';
import { implementingTypeKeySelections } from './abstract/implementingTypeKeys.js';
import { entityTypeIsSelfRecursive } from './optimize/batchShape.js';
import { ownedFragmentSpread } from './ownedFragments.js';
import { fieldAvailableOnSubschema, isEntityBoundaryType } from './ownership.js';
import { fieldNamesFromProvidesSelectionSet, forEachProvidedField } from './provides.js';
import { planFieldNodesByField } from './resolveTo/deps.js';
import type { PlanCtx } from './resolveTo/deps.js';
import { fieldNodeKey } from './selection/fieldNodeKey.js';
import { mergeFieldNodes } from './selection/mergeFieldNodes.js';
import {
  compositeKeyBesideConflict,
  mergeKeyFieldForInjection,
} from './selection/mergeKeyInject.js';
import { fragmentConditionCoversType } from './selection/responseKeys.js';
import {
  isGate,
  selectionSetHasMergeKey,
  selectionSetHasUnaliasedField,
} from './selection/selectionSetHas.js';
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
  // Same response name on different fields (`id` and `id: sku`) stays two keys.
  // Each merge callback reads its own field, so collapsing them drops one key.
  const byKey = new Map<string, FieldNode>();
  const addFrom = (name: string) => {
    const info = stitchingInfo.mergedTypes[name];
    if (!info) return;
    for (const ss of info.selectionSets.values()) {
      for (const k of ss.selections) {
        if (k.kind !== Kind.FIELD || k.name.value === '__typename') {
          continue;
        }
        const responseName = mergeKeyResponseName(k);
        const mapKey = `${k.name.value}\0${responseName}`;
        const existing = byKey.get(mapKey);
        if (!existing) {
          byKey.set(mapKey, k);
        } else if (k.selectionSet || existing.selectionSet) {
          byKey.set(mapKey, mergeFieldNodes(existing, k));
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
  return [...byKey.values()];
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
   */
  entityPath: readonly string[] = [],
  /** The full `@provides` selection of the parent field, for the fields below `typeName`. */
  provided?: SelectionSetNode,
): SelectionSetNode {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  const mergeKeys = mergeKeyNamesForType(typeName, schema, stitchingInfo);
  const type = schema.getType(typeName);
  const kept: SelectionNode[] = [];
  let hasTypename = false;
  const pathForChildren = entityPath.includes(typeName) ? entityPath : [...entityPath, typeName];
  const interfaceFieldsOwnedElsewhere: FieldNode[] = [];
  const injectedDeps = new Map<string, FieldNode>();

  const injectFieldDeps = (ownerTypeName: string, fieldName: string): void => {
    // Gateway-local / computed field deps that *are* fetchable here
    // (Book.author → authorId) so nested Islands can run after shallowing.
    const deps = planFieldNodesByField(planCtx)?.[ownerTypeName]?.[fieldName];
    if (!deps?.length) {
      return;
    }
    const supplies = (dep: FieldNode) =>
      kept.some(
        s =>
          s.kind === Kind.FIELD &&
          s.name.value === dep.name.value &&
          mergeKeyResponseName(s) === mergeKeyResponseName(dep),
      );
    for (const dep of deps) {
      const added = injectedDeps.get(fieldNodeKey(dep));
      if (added && dep.selectionSet) {
        // `maker { name }` for one field and `maker { code }` for another.
        const merged = mergeFieldNodes(added, dep);
        kept[kept.indexOf(added)] = merged;
        injectedDeps.set(fieldNodeKey(dep), merged);
        continue;
      }
      if (dep.name.value === '__typename' || (!dep.selectionSet && supplies(dep))) {
        continue;
      }
      if (!fieldAvailableOnSubschema(subschema, ownerTypeName, dep.name.value)) {
        continue;
      }
      // Keep composite key subtrees (e.g. warehouse { code }) when injecting deps.
      const injected = mergeKeyFieldForInjection(dep, selectionSetOf(kept), planCtx.fragments);
      kept.push(injected);
      injectedDeps.set(fieldNodeKey(dep), injected);
    }
  };

  const keepField = (fieldSel: FieldNode, ownerTypeName: string): void => {
    const nestedName = fieldSel.name.value;
    if (nestedName === '__typename') {
      hasTypename = true;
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
      )
    ) {
      if (isInterfaceType(ownerGw)) {
        interfaceFieldsOwnedElsewhere.push(fieldSel);
      }
      if (!(
        ownerGw &&
        isAbstractType(ownerGw) &&
        schema
          .getPossibleTypes(ownerGw)
          .some(pt => fieldAvailableOnSubschema(subschema, pt.name, nestedName))
      )) {
        // Foreign field: still pull fetchable key deps (same as partitionSelections).
        injectFieldDeps(ownerTypeName, nestedName);
        return;
      }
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
      if (
        nestedIsEntity &&
        pathForChildren.includes(nestedReturnName) &&
        // Self-recursive entities (many-plans Node.n*: Node) must keep the full
        // client tree; shallowing them drops shareable f* leaves.
        !entityTypeIsSelfRecursive(nestedReturnName, schema, stitchingInfo)
      ) {
        // Reentering an entity already on the hop path (User under me.reviews.author).
        // Every field this subgraph owns must stay, however deep the reentry:
        // appendNestedForFields plans no follow-up for a field its producer owns,
        // so a field cut here is never fetched and resolves to null.
        // Honor @provides so external leaves (username) stay on the hop too.
        const providesSS = bothProvided(
          providedBelow(provided, ownerTypeName, nestedName, schema),
          subschema.merge?.[typeName]?.fields?.[nestedName]?.provides,
        );
        const providedFromField = providesSS
          ? fieldNamesFromProvidesSelectionSet(providesSS, nestedReturnName, schema)
          : undefined;
        kept.push({
          ...fieldSel,
          selectionSet: shallowEntityBoundarySelections(
            fieldSel.selectionSet,
            subschema,
            nestedReturnName,
            planCtx,
            providedFromField,
            pathForChildren,
            providesSS,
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
            bothProvided(
              providedBelow(provided, ownerTypeName, nestedName, schema),
              subschema.merge?.[typeName]?.fields?.[nestedName]?.provides,
            ),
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
        provided,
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
  // An interface field that another subgraph owns is different: every implementing
  // type then needs its key, or the follow-up fetch has nothing to look up.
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
          !selectionSetHasMergeKey(
            selectionSetOf(inner),
            keyNode,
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
    kept.push(
      ...implementingTypeKeySelections(
        subschema,
        typeName,
        interfaceFieldsOwnedElsewhere,
        kept,
        selectionSet,
        planCtx,
      ),
    );
    if (!hasTypename) {
      kept.unshift(TYPENAME_FIELD);
    }
  } else if (type && isObjectType(type)) {
    const ss = () => selectionSetOf(kept);
    for (const keyNode of mergeKeyFieldNodesForType(typeName, schema, stitchingInfo)) {
      const key = keyNode.name.value;
      if (selectionSetHasMergeKey(ss(), keyNode, typeName, schema, planCtx.fragments)) {
        const idx = kept.findIndex(
          s =>
            s.kind === Kind.FIELD &&
            s.name.value === key &&
            mergeKeyResponseName(s) === mergeKeyResponseName(keyNode),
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
              !selectionSetHasMergeKey(
                selectionSetOf(inner),
                keyNode,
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

/** What `provided` selects below `typeName.fieldName`, for example `nick` below `owner`. */
function providedBelow(
  provided: SelectionSetNode | undefined,
  typeName: string,
  fieldName: string,
  schema: GraphQLSchema,
): SelectionSetNode | undefined {
  const below: SelectionNode[] = [];
  if (provided) {
    forEachProvidedField(provided, typeName, schema, field => {
      if (field.name.value === fieldName && field.selectionSet) {
        below.push(...field.selectionSet.selections);
      }
    });
  }
  return below.length ? selectionSetOf(below) : undefined;
}

/** The part of a composite `keyNode` that the fragments around its field do not select. */
function missingBelowFragments(
  selections: readonly SelectionNode[],
  keyNode: FieldNode,
  typeName: string,
  schema: GraphQLSchema,
  fragments: PlanCtx['fragments'],
): FieldNode | undefined {
  const below: SelectionNode[] = [];
  const seen = new Set<string>();
  const walk = (list: readonly SelectionNode[]) => {
    for (const sel of list) {
      if (sel.directives?.length && sel.directives.some(isGate)) {
        continue;
      }
      if (sel.kind === Kind.FIELD) {
        if (
          sel.name.value === keyNode.name.value &&
          mergeKeyResponseName(sel) === mergeKeyResponseName(keyNode) &&
          sel.selectionSet
        ) {
          for (const child of sel.selectionSet.selections) {
            below.push(child);
          }
        }
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        if (seen.has(sel.name.value)) {
          continue;
        }
        seen.add(sel.name.value);
      }
      const fragment = sel.kind === Kind.FRAGMENT_SPREAD ? fragments[sel.name.value] : sel;
      const on = fragment?.typeCondition?.name.value;
      if (fragment && (on == null || fragmentConditionCoversType(on, typeName, schema))) {
        walk(fragment.selectionSet.selections);
      }
    }
  };
  walk(selections);
  const type = schema.getType(typeName);
  const field =
    isObjectType(type) || isInterfaceType(type) ? type.getFields()[keyNode.name.value] : undefined;
  const belowType = field ? getNamedType(field.type).name : typeName;
  const missing: SelectionNode[] = [];
  for (const child of keyNode.selectionSet!.selections) {
    if (child.kind !== Kind.FIELD) {
      missing.push(child);
    } else if (child.selectionSet) {
      const rest = missingBelowFragments(below, child, belowType, schema, fragments);
      if (rest) {
        missing.push(rest);
      }
    } else if (
      !selectionSetHasMergeKey(selectionSetOf(below), child, belowType, schema, fragments)
    ) {
      missing.push(child);
    }
  }
  return missing.length ? { ...keyNode, selectionSet: selectionSetOf(missing) } : undefined;
}

function bothProvided(
  inherited: SelectionSetNode | undefined,
  own: SelectionSetNode | undefined,
): SelectionSetNode | undefined {
  if (!inherited || !own) {
    return inherited ?? own;
  }
  return selectionSetOf([...inherited.selections, ...own.selections]);
}

function inlineFragmentSpread(
  selection: SelectionNode,
  fragments: PlanCtx['fragments'],
): SelectionNode {
  const fragment =
    selection.kind === Kind.FRAGMENT_SPREAD ? fragments[selection.name.value] : undefined;
  return fragment
    ? {
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: fragment.typeCondition,
        directives: selection.directives,
        selectionSet: fragment.selectionSet,
      }
    : selection;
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
  /**
   * What the field that returns `parentTypeName` `@provides`. Value types pass it on, so that
   * `box: Box @provides(fields: "owner { nick }")` keeps `nick`.
   */
  provided?: SelectionSetNode,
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
      provided,
    );
  }
  const fieldComputedOnType = (fieldName: string, typeName: string): boolean =>
    subschema.merge?.[typeName]?.fields?.[fieldName]?.computed === true;

  // Later passes read this selection to decide which fetch a field comes from, so a nested
  // entity must not list fields this subgraph does not have.
  const checksOwnership =
    stripComputedLeaves &&
    isObjectType(parentType) &&
    stitchingInfo.mergedTypes[parentTypeName] != null;
  const providedNames =
    checksOwnership && provided
      ? fieldNamesFromProvidesSelectionSet(provided, parentTypeName, schema)
      : undefined;
  const isForeignField = (fieldName: string): boolean =>
    checksOwnership &&
    !fieldAvailableOnSubschema(subschema, parentTypeName, fieldName, providedNames);

  const next: SelectionNode[] = [];
  const foreignFieldDeps: FieldNode[] = [];
  const sharedFragments = checksOwnership && sharesFragments(planCtx.fragments);
  for (const selection of selectionSet.selections) {
    // The fields inside a named fragment need the same checks. A fragment graph that would
    // grow too large when expanded stays shared and is filtered once.
    if (checksOwnership && selection.kind === Kind.FRAGMENT_SPREAD && sharedFragments) {
      const kept = ownedFragmentSpread(
        selection,
        subschema,
        parentTypeName,
        planCtx,
        path,
        provided,
        (fragmentSelection, fragmentType) =>
          shallowMergedNestedSelections(
            fragmentSelection,
            subschema,
            fragmentType,
            planCtx,
            stripComputedLeaves,
            path,
            fragmentType === parentTypeName ||
              (provided && fragmentConditionCoversType(fragmentType, parentTypeName, schema))
              ? provided
              : undefined,
          ),
      );
      if (kept) {
        next.push(kept);
      }
      continue;
    }
    const sel = checksOwnership ? inlineFragmentSpread(selection, planCtx.fragments) : selection;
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
          provided,
        ),
      });
      continue;
    }
    if (sel.kind === Kind.FIELD && isForeignField(sel.name.value)) {
      // The merge keys below miss types with several entry points, so keep what the
      // fetch for this field needs.
      for (const dep of planFieldNodesByField(planCtx)?.[parentTypeName]?.[sel.name.value] ?? []) {
        if (
          dep.name.value !== '__typename' &&
          fieldAvailableOnSubschema(subschema, parentTypeName, dep.name.value)
        ) {
          foreignFieldDeps.push(dep);
        }
      }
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
    const inherited = providedBelow(provided, parentTypeName, sel.name.value, schema);
    const ownProvides = subschema.merge?.[parentTypeName]?.fields?.[sel.name.value]?.provides;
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
          bothProvided(inherited, ownProvides),
        ),
      });
      continue;
    }
    // Prefer the plan-time map; fall back to merge config when it is empty.
    const providedSelection = bothProvided(
      inherited,
      stitchingInfo.mergedTypes[parentTypeName]?.providedSelectionsByField?.get(subschema)?.[
        sel.name.value
      ] ?? ownProvides,
    );
    next.push({
      ...sel,
      selectionSet: shallowEntityBoundarySelections(
        sel.selectionSet,
        subschema,
        namedReturn.name,
        planCtx,
        providedSelection
          ? fieldNamesFromProvidesSelectionSet(providedSelection, namedReturn.name, schema)
          : undefined,
        path,
        providedSelection,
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
    const mergeKeyNodes = [
      ...mergeKeyFieldNodesForType(parentTypeName, schema, stitchingInfo),
      ...foreignFieldDeps,
    ];
    const ss = () => selectionSetOf(next);
    for (const keyNode of mergeKeyNodes) {
      const key = keyNode.name.value;
      if (selectionSetHasMergeKey(ss(), keyNode, parentTypeName, schema, planCtx.fragments)) {
        // Upgrade a bare parent-level key to the composite selection when needed.
        const idx = next.findIndex(
          s =>
            s.kind === Kind.FIELD &&
            s.name.value === key &&
            mergeKeyResponseName(s) === mergeKeyResponseName(keyNode),
        );
        if (idx >= 0 && keyNode.selectionSet && (next[idx] as FieldNode).selectionSet == null) {
          next[idx] = keyNode;
        } else if (idx >= 0 && keyNode.selectionSet && (next[idx] as FieldNode).selectionSet) {
          const beside = compositeKeyBesideConflict(keyNode, ss(), planCtx.fragments);
          if (beside) {
            next.push(beside);
          } else {
            next[idx] = mergeFieldNodes(next[idx] as FieldNode, keyNode);
          }
        } else if (idx < 0 && keyNode.selectionSet && parentType.getFields()[key] != null) {
          const missing = missingBelowFragments(
            next,
            keyNode,
            parentTypeName,
            schema,
            planCtx.fragments,
          );
          if (missing) {
            next.push(compositeKeyBesideConflict(keyNode, ss(), planCtx.fragments) ?? missing);
          }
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
            !selectionSetHasMergeKey(
              selectionSetOf(inner),
              keyNode,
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
