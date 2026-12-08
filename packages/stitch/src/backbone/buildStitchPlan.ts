import {
  getNamedType,
  getNullableType,
  isAbstractType,
  isInterfaceType,
  isLeafType,
  isListType,
  isObjectType,
  isUnionType,
  Kind,
  OperationTypeNode,
  type ArgumentNode,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type GraphQLUnionType,
  type InlineFragmentNode,
  type OperationDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
  type ValueNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { handleOverrideByDelegation, leftOverByDelegationPlan } from '@graphql-tools/delegate';
import {
  getDefinedRootType,
  getDirectiveExtensions,
  parseSelectionSet,
} from '@graphql-tools/utils';
import { getStitchingInfo } from '../getStitchingInfo.js';
import {
  buildContextArgumentsForFetch,
  getContextProviders,
  injectContextBridgesIntoSelections,
  parseContextSelectionPath,
  pathSegmentMatchesContextKey,
  selectionHasContextArguments,
  typeMatchesContextProvider,
  typeNamesAlongFlattenPath,
} from './contextArguments.js';
import { isLocalField } from './localFields.js';
import { getBatchedMergeEntry, inferMergeArgName } from './mergeEntry.js';
import {
  argsFromFieldArgTemplates,
  argsFromParentTemplates,
  flattenSourceArgTemplates,
  mergeFlattenedResolveToArgTemplates,
  parseResolveToArgPath,
  remoteFieldNameForResolveTo,
  resolveToBatchSourceSelection,
  resolveToHopSourceSchema,
  resolveToSourceSelection,
  resolveToWriteNeededParentPaths,
  SIMPLE_RESOLVE_TO_PARENT_PATH,
  validateResolveToConfig,
  type ResolveToArgValue,
} from './plan/resolveTo/config.js';
import {
  ensureResolveToKeyFieldDeps,
  isolateResolveToDepAgainstSelection,
  planFieldNodesByField,
  remapRootPathsInResolveToTemplates,
  resolveToRssRemapsForField,
  type PlanCtx,
} from './plan/resolveTo/deps.js';
import {
  readResolveToConfigForTypeField,
  resolveToAliasErrorsForTypeField,
} from './plan/resolveTo/interfaceInherit.js';
import { compileResolveToJsonArgs } from './plan/resolveTo/jsonArgs.js';
import {
  argsFromParentFromJsonSelection,
  joinKeyFieldFromBatchSourceArgs,
  remapJsonSelectionParentRefs,
  subgraphArgNamesFromJsonSelection,
} from './plan/resolveTo/jsonSelection/index.js';
import { resolveToBatchInputPathSuffixes } from './plan/resolveTo/planBatch/deps.js';
import { wireResolveToBatchArgDeps } from './plan/resolveTo/planBatch/wire.js';
import { readPubSubTopicConfig } from './plan/resolveTo/pubsubTopic.js';
import {
  ancestorTypeGuardsCanOverlap,
  ancestorTypeGuardsImpliedBy,
  concreteMatchesParentTypeGuard,
  descendGuardScope,
  narrowGuardScope,
  resolveHopTypeGuards,
  stampAncestorTypeGuardsOnLocalHops,
  typeGuardsKey,
  type LocalHopGuardScope,
} from './plan/typeGuards.js';
import { buildPlanSchedule, collectExecutableHops, planHasCondition } from './planSchedule.js';
import { flattenPlanControlFlow } from './planShape.js';
import { preparePlanDocuments } from './preparePlanDocuments.js';
import { decodePubSubPublishKeyAlias } from './pubsub/publish/keys.js';
import { prepareMutationPubSubPublishPlan } from './pubsub/publish/plan.js';
import {
  andRunIf,
  collectVariableDefaults,
  flattenConditionsToRunIf,
  isNeverRunIf,
  negateRunIf,
  neverRunIf,
  orRunIf,
  runIfKey,
  stampRunIf,
} from './runIf.js';
import { markPlannerStitchKeyInject } from './stitchKeyAlias.js';
import {
  EMPTY_FRAGMENTS,
  EMPTY_PARALLEL,
  type PathSegment,
  type StitchContextPathSegment,
  type StitchPlan,
  type StitchPlanNode,
  type StitchRunIf,
  type StitchRunIfClause,
} from './types.js';

/**
 * Aggressive (earliest-wave) fold only kicks in when the plan still has many
 * foldable entity hops after the safe exact-dependsOn pass. Federation-example
 * TestQuery stays under this threshold so continuous dispatch is preserved;
 * planning-large (100+ hops) gets earliest-wave coalesce.
 */
const AGGRESSIVE_WAVE_FOLD_MIN_ENTITY_HOPS = 16;

const TYPENAME_FIELD = Object.freeze<FieldNode>({
  kind: Kind.FIELD,
  name: Object.freeze({ kind: Kind.NAME, value: '__typename' }),
});

function selectionSetOf(selections: readonly SelectionNode[]): SelectionSetNode {
  // Nest repeated @skip/@include into inline-fragment scopes so stamped
  // same-name gates stay valid GraphQL (non-repeatable on one location).
  return {
    kind: Kind.SELECTION_SET,
    selections: selections.map(sel =>
      sel.kind === Kind.FIELD ? fieldToSelectionNestingSkipInclude(sel) : sel,
    ),
  };
}

/** Same key fusion sets on request context with per-request active labels. */
const OVERRIDE_LABELS_CONTEXT_KEY = Symbol.for('hive.gateway.overrideLabels');

function ensureTypename(selectionSet: SelectionSetNode): SelectionSetNode {
  const hasTypename = selectionSet.selections.some(
    sel => sel.kind === Kind.FIELD && sel.name.value === '__typename',
  );
  if (hasTypename) {
    return selectionSet;
  }
  return selectionSetOf([TYPENAME_FIELD, ...selectionSet.selections]);
}

/** True when `owner` exposes the interface but not its concrete implementers. */
function isInterfaceObjectOwner(
  owner: Subschema,
  returnType: GraphQLInterfaceType | GraphQLUnionType,
  schema: GraphQLSchema,
): boolean {
  if (owner.transformedSchema.getType(returnType.name) == null) {
    return false;
  }
  if (!isInterfaceType(returnType) && !isUnionType(returnType)) {
    return false;
  }
  return schema
    .getPossibleTypes(returnType)
    .some(concrete => owner.transformedSchema.getType(concrete.name) == null);
}

/**
 * Prefer a target subgraph that defines at least one concrete implementer
 * (so entity resolution can replace interface-object __typename).
 */
function findConcreteImplementerSubschema(
  mergedTypeInfo: NonNullable<StitchingInfo['mergedTypes'][string]>,
  source: Subschema,
  returnType: GraphQLInterfaceType | GraphQLUnionType,
  schema: GraphQLSchema,
): Subschema | undefined {
  const targets = mergedTypeInfo.targetSubschemas.get(source) ?? [];
  const possibles = schema.getPossibleTypes(returnType);
  return targets.find(t => possibles.some(c => t.transformedSchema.getType(c.name) != null));
}

function rootTypeOf(schema: GraphQLSchema, operation: OperationDefinitionNode['operation']) {
  return operation === 'mutation'
    ? schema.getMutationType()
    : operation === 'subscription'
      ? schema.getSubscriptionType()
      : schema.getQueryType();
}

/**
 * Every Subschema known to stitching - `subschemaMap` holds the primary
 * entry; entry-point splits also appear on mergedTypes.
 */
function allKnownSubschemas(stitchingInfo: StitchingInfo): Subschema[] {
  const seen = new Set<Subschema>();
  const out: Subschema[] = [];
  const add = (s: Subschema | undefined | null) => {
    if (s != null && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  };
  for (const s of stitchingInfo.subschemaMap.values()) {
    add(s);
  }
  for (const typeName in stitchingInfo.mergedTypes) {
    const merged = stitchingInfo.mergedTypes[typeName];
    if (!merged) {
      continue;
    }
    for (const s of merged.selectionSets.keys()) {
      add(s);
    }
    if (merged.entryPointSelectionSets) {
      for (const s of merged.entryPointSelectionSets.keys()) {
        add(s);
      }
    }
    for (const s of merged.resolvers.keys()) {
      add(s);
    }
    for (const targets of merged.targetSubschemas.values()) {
      for (const s of targets) {
        add(s);
      }
    }
    for (const fieldName in merged.uniqueFields) {
      add(merged.uniqueFields[fieldName]);
    }
    for (const fieldName in merged.nonUniqueFields) {
      for (const s of merged.nonUniqueFields[fieldName] ?? []) {
        add(s);
      }
    }
  }
  return out;
}

/**
 * Canonical root-field ownership (mergeDefinitions): prefer
 * `merge.Query.fields.field.canonical`, else `merge.Query.canonical`, else all
 * owners. Without this, Parallel Fetches to every owner let the last write win.
 */
function preferCanonicalRootOwners(
  owners: Subschema[],
  rootTypeName: string,
  fieldName: string,
): Subschema[] {
  if (owners.length <= 1) {
    return owners;
  }
  const byField = owners.filter(
    owner => owner.merge?.[rootTypeName]?.fields?.[fieldName]?.canonical,
  );
  if (byField.length) {
    return byField;
  }
  const byType = owners.filter(owner => owner.merge?.[rootTypeName]?.canonical);
  if (byType.length) {
    return byType;
  }
  return owners;
}

function findOwningSubschemasForRootField(
  stitchingInfo: StitchingInfo,
  operation: OperationDefinitionNode['operation'],
  fieldName: string,
): Subschema[] {
  const transformedOwners: Subschema[] = [];
  const rawOnlyOwners: Subschema[] = [];
  const consider = (subschema: Subschema) => {
    const transformedRoot = rootTypeOf(subschema.transformedSchema, operation);
    if (transformedRoot?.getFields()[fieldName] != null) {
      transformedOwners.push(subschema);
      return;
    }
    // Fall back to raw when transforms drop a still-executable root field
    // (e.g. @interfaceObject).
    const rawRoot = rootTypeOf(subschema.schema, operation);
    if (rawRoot?.getFields()[fieldName] != null) {
      rawOnlyOwners.push(subschema);
    }
  };
  for (const subschema of stitchingInfo.subschemaMap.values()) {
    consider(subschema);
  }
  if (transformedOwners.length) {
    return transformedOwners;
  }
  // Entry-point splits may live only on mergedTypes - scan those next.
  const seen = new Set(stitchingInfo.subschemaMap.values());
  for (const subschema of allKnownSubschemas(stitchingInfo)) {
    if (seen.has(subschema)) {
      continue;
    }
    const transformedRoot = rootTypeOf(subschema.transformedSchema, operation);
    if (transformedRoot?.getFields()[fieldName] != null) {
      transformedOwners.push(subschema);
    }
  }
  if (transformedOwners.length) {
    return transformedOwners;
  }
  return rawOnlyOwners;
}

function fieldAvailableOnSubschema(
  subschema: Subschema,
  typeName: string,
  fieldName: string,
  providedFieldNames?: ReadonlySet<string>,
): boolean {
  if (fieldName === '__typename') {
    return true;
  }
  if (providedFieldNames?.has(fieldName)) {
    return true;
  }
  // Prefer transformedSchema; fall back to raw when the type is absent there.
  const transformed = subschema.transformedSchema.getType(typeName);
  if (transformed && 'getFields' in transformed) {
    return (transformed as GraphQLObjectType).getFields()[fieldName] != null;
  }
  const raw = subschema.schema.getType(typeName);
  if (raw && 'getFields' in raw) {
    return (raw as GraphQLObjectType).getFields()[fieldName] != null;
  }
  return false;
}

/** Merge-key field names for a concrete/abstract type from stitching info. */
function mergeKeyNamesForType(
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
function mergeKeyFieldNodesForType(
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

/** True when `typeName` (or a possible type) participates in type merging. */
function isEntityBoundaryType(
  typeName: string,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): boolean {
  if (stitchingInfo.mergedTypes[typeName]) {
    return true;
  }
  const t = schema.getType(typeName);
  if (t && isAbstractType(t)) {
    return schema.getPossibleTypes(t).some(pt => !!stitchingInfo.mergedTypes[pt.name]);
  }
  return false;
}

/**
 * Under an entity-boundary nested selection, keep only `__typename`, merge
 * keys, and non-computed fields local to `subschema`. External fields and
 * nested computed fields are planned as separate hops by appendNestedForFields.
 */
function shallowEntityBoundarySelections(
  selectionSet: SelectionSetNode,
  subschema: Subschema,
  typeName: string,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  planCtx: PlanCtx,
): SelectionSetNode {
  const mergeKeys = mergeKeyNamesForType(typeName, schema, stitchingInfo);
  const type = schema.getType(typeName);
  const kept: SelectionNode[] = [];
  let hasTypename = false;

  const injectFieldDeps = (ownerTypeName: string, fieldName: string): void => {
    // Gateway-local / computed field deps that *are* fetchable here
    // (Book.author → authorId) so nested Islands can run after shallowing.
    const deps = planFieldNodesByField(stitchingInfo, planCtx)?.[ownerTypeName]?.[fieldName];
    if (!deps?.length) {
      return;
    }
    const keptNames = new Set(
      kept.filter((s): s is FieldNode => s.kind === Kind.FIELD).map(s => s.name.value),
    );
    for (const dep of deps) {
      if (dep.name.value === '__typename' || keptNames.has(dep.name.value)) {
        continue;
      }
      if (!fieldAvailableOnSubschema(subschema, ownerTypeName, dep.name.value)) {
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
      !fieldAvailableOnSubschema(subschema, ownerTypeName, nestedName) &&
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
      // Nested entity boundaries (Review.product -> Product): strip computed
      // leaves so @requires become follow-up hops, but keep other leaves
      // including @provides/@external (Review.author.username). Full entity
      // shallow would drop those provided fields and force extra subgraph calls.
      const stripComputed = isEntityBoundaryType(nestedReturnName, schema, stitchingInfo);
      kept.push({
        ...fieldSel,
        selectionSet: shallowMergedNestedSelections(
          fieldSel.selectionSet,
          subschema,
          nestedReturnName,
          schema,
          stitchingInfo,
          planCtx,
          stripComputed,
        ),
      });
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
        schema,
        stitchingInfo,
        planCtx,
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

  // Inject merge keys so follow-up hops can identify the nested object.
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
    if (!hasTypename) {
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
 * Whether a fragment/type condition `cond` covers selections for `typeName`.
 * `... on Toy` does not cover interface `Product`; `... on Product` covers
 * concrete `Book` when Book implements Product.
 */
function fragmentConditionCoversType(
  cond: string,
  typeName: string,
  schema: GraphQLSchema,
): boolean {
  if (cond === typeName) {
    return true;
  }
  const condType = schema.getType(cond);
  const target = schema.getType(typeName);
  if (!condType || !target) {
    return false;
  }
  // Fragment on an abstract type covers `typeName` when every runtime value of
  // `typeName` matches that abstract (subtype / same abstract).
  if (isAbstractType(condType) && (isObjectType(target) || isInterfaceType(target))) {
    return schema.isSubType(condType, target);
  }
  // Concrete fragment only covers that exact concrete parent.
  return false;
}

/**
 * True when an *unaliased* `fieldName` appears for `typeName` (bare field, or
 * under inline fragments / spreads whose type condition covers `typeName`).
 * A key only under `... on Toy` must not suppress parent-level injection for
 * interface `Product` (Book would otherwise lack identity for its follow-up).
 * Aliased identity (`keyAlias: upc`) does not satisfy merge-key needs.
 */
function selectionSetHasUnaliasedField(
  selectionSet: SelectionSetNode,
  fieldName: string,
  typeName: string,
  schema: GraphQLSchema,
  fragments?: Record<string, FragmentDefinitionNode>,
  seenSpreads?: Set<string>,
): boolean {
  const seen = seenSpreads ?? new Set<string>();
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD && sel.alias == null && sel.name.value === fieldName) {
      return true;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const cond = sel.typeCondition?.name.value;
      if (cond && !fragmentConditionCoversType(cond, typeName, schema)) {
        continue;
      }
      if (
        selectionSetHasUnaliasedField(
          sel.selectionSet,
          fieldName,
          typeName,
          schema,
          fragments,
          seen,
        )
      ) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD && fragments) {
      const name = sel.name.value;
      if (seen.has(name)) {
        continue;
      }
      const frag = fragments[name];
      if (!frag) {
        continue;
      }
      const cond = frag.typeCondition.name.value;
      if (!fragmentConditionCoversType(cond, typeName, schema)) {
        continue;
      }
      seen.add(name);
      if (
        selectionSetHasUnaliasedField(
          frag.selectionSet,
          fieldName,
          typeName,
          schema,
          fragments,
          seen,
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Response keys that land on the same object (fields + nested type conditions). */
function collectObjectResponseKeys(
  selectionSet: SelectionSetNode,
  fragments?: Record<string, FragmentDefinitionNode>,
  seenSpreads?: Set<string>,
): Set<string> {
  const names = new Set<string>();
  const seen = seenSpreads ?? new Set<string>();
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      names.add(sel.alias?.value ?? sel.name.value);
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      for (const n of collectObjectResponseKeys(sel.selectionSet, fragments, seen)) {
        names.add(n);
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD && fragments) {
      const name = sel.name.value;
      if (seen.has(name)) {
        continue;
      }
      const frag = fragments[name];
      if (!frag) {
        continue;
      }
      seen.add(name);
      for (const n of collectObjectResponseKeys(frag.selectionSet, fragments, seen)) {
        names.add(n);
      }
    }
  }
  return names;
}

/**
 * True when response key `keyName` is already used by a *different* field
 * (e.g. client `upc: name`). Same-field selections (`upc` / `... on Toy { upc }`)
 * are not collisions.
 */
function responseKeyTakenByDifferentField(
  selectionSet: SelectionSetNode,
  keyName: string,
  fragments?: Record<string, FragmentDefinitionNode>,
  seenSpreads?: Set<string>,
): boolean {
  const seen = seenSpreads ?? new Set<string>();
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      const responseKey = sel.alias?.value ?? sel.name.value;
      if (responseKey === keyName && sel.name.value !== keyName) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (responseKeyTakenByDifferentField(sel.selectionSet, keyName, fragments, seen)) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD && fragments) {
      const name = sel.name.value;
      if (seen.has(name)) {
        continue;
      }
      const frag = fragments[name];
      if (!frag) {
        continue;
      }
      seen.add(name);
      if (responseKeyTakenByDifferentField(frag.selectionSet, keyName, fragments, seen)) {
        return true;
      }
    }
  }
  return false;
}

function allocateStitchKeyResponseName(fieldName: string, usedResponseNames: Set<string>): string {
  if (!usedResponseNames.has(fieldName)) {
    usedResponseNames.add(fieldName);
    return fieldName;
  }
  let i = 0;
  let candidate: string;
  do {
    candidate = `__stitch_key_${fieldName}_${i++}`;
  } while (usedResponseNames.has(candidate));
  usedResponseNames.add(candidate);
  return candidate;
}

/**
 * Inject a merge-key FieldNode without stealing a client alias response key
 * (`upc: name` + injected `upc` would both use response key `upc`). Follow-up
 * hops read `__stitch_key_*` aliases via parentWithStitchKeysAsFields in execute.
 */
function mergeKeyFieldForInjection(
  keyNode: FieldNode,
  selectionSet: SelectionSetNode,
  fragments?: Record<string, FragmentDefinitionNode>,
): FieldNode {
  if (!responseKeyTakenByDifferentField(selectionSet, keyNode.name.value, fragments)) {
    return keyNode;
  }
  const used = collectObjectResponseKeys(selectionSet, fragments);
  const responseName = allocateStitchKeyResponseName(keyNode.name.value, used);
  if (responseName === keyNode.name.value) {
    return keyNode;
  }
  return markPlannerStitchKeyInject({
    ...keyNode,
    alias: { kind: Kind.NAME, value: responseName },
  });
}

/**
 * For entity Fetches: under nested merged / abstract entity-boundary return
 * types, keep only `__typename`, merge keys, and non-computed fields local to
 * `subschema`. External fields and nested computed fields are planned as
 * separate hops.
 */
function shallowMergedNestedSelections(
  selectionSet: SelectionSetNode,
  subschema: Subschema,
  parentTypeName: string,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  planCtx: PlanCtx,
  /**
   * When true, drop computed (@requires) leaves on this type. Used for nested
   * entity selections under another hop so they do not resolve without deps.
   * Top-level entity hops leave this false so their own computed fields stay.
   */
  stripComputedLeaves = false,
): SelectionSetNode {
  const parentType = schema.getType(parentTypeName);
  if (
    !parentType ||
    (!isObjectType(parentType) && !isInterfaceType(parentType) && !isUnionType(parentType))
  ) {
    return selectionSet;
  }
  // Union parents: only inline fragments / typename; rewrite each fragment.
  if (isUnionType(parentType)) {
    return shallowEntityBoundarySelections(
      selectionSet,
      subschema,
      parentTypeName,
      schema,
      stitchingInfo,
      planCtx,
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
          schema,
          stitchingInfo,
          planCtx,
          stripComputedLeaves,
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
          schema,
          stitchingInfo,
          planCtx,
          stripComputedLeaves,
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
        schema,
        stitchingInfo,
        planCtx,
      ),
    });
  }

  // When stripComputedLeaves drops a nested entity's only computed leaves
  // (e.g. product { acceptsNewReviews }), keep merge keys so follow-up hops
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
    }
    if (
      !selectionSetHasUnaliasedField(ss(), '__typename', parentTypeName, schema, planCtx.fragments)
    ) {
      next.unshift(TYPENAME_FIELD);
    }
  }

  return selectionSetOf(next);
}

function isSkipOrIncludeDirective(d: DirectiveNode): boolean {
  return d.name.value === 'skip' || d.name.value === 'include';
}

/**
 * Move `@skip`/`@include` from a field onto an inline fragment wrap so two
 * independently gated occurrences of the same response key can coexist as
 * separate scopes (GraphQL OR). Optional type condition keeps concrete arms
 * valid under abstract parents.
 */
function wrapFieldWithSkipIncludeGates(
  field: FieldNode,
  typeConditionName?: string,
): SelectionNode {
  const gates = (field.directives ?? []).filter(isSkipOrIncludeDirective);
  if (!gates.length) {
    return field;
  }
  const nonGates = (field.directives ?? []).filter(d => !isSkipOrIncludeDirective(d));
  return {
    kind: Kind.INLINE_FRAGMENT,
    typeCondition: typeConditionName
      ? {
          kind: Kind.NAMED_TYPE,
          name: { kind: Kind.NAME, value: typeConditionName },
        }
      : undefined,
    directives: gates,
    selectionSet: selectionSetOf([
      {
        ...field,
        directives: nonGates.length ? nonGates : undefined,
      },
    ]),
  };
}

/**
 * Response keys still occupied after gated leaves are rewritten into inline
 * fragments (`availableNames` drops the plain key so a later sibling can wrap).
 * Walks shallow wrap contents so `__mesh_rss_*` isolation sees them.
 */
function collectOccupiedResponseKeys(
  available: readonly SelectionNode[],
  availableNames: ReadonlyMap<string, number>,
): Set<string> {
  const occupied = new Set(availableNames.keys());
  for (const sel of available) {
    if (sel.kind === Kind.FIELD) {
      occupied.add(sel.alias?.value ?? sel.name.value);
      continue;
    }
    if (sel.kind !== Kind.INLINE_FRAGMENT) {
      continue;
    }
    for (const nested of sel.selectionSet.selections) {
      if (nested.kind === Kind.FIELD) {
        occupied.add(nested.alias?.value ?? nested.name.value);
      }
    }
  }
  return occupied;
}

/** First field (plain or inside a gated wrap) that claims `responseKey`. */
function findFieldOccupyingResponseKey(
  available: readonly SelectionNode[],
  responseKey: string,
): FieldNode | undefined {
  for (const sel of available) {
    if (sel.kind === Kind.FIELD) {
      if ((sel.alias?.value ?? sel.name.value) === responseKey) {
        return sel;
      }
      continue;
    }
    if (sel.kind !== Kind.INLINE_FRAGMENT) {
      continue;
    }
    for (const nested of sel.selectionSet.selections) {
      if (
        nested.kind === Kind.FIELD &&
        (nested.alias?.value ?? nested.name.value) === responseKey
      ) {
        return nested;
      }
    }
  }
  return undefined;
}

/**
 * Gated wrap (`... on T @include/@skip { field }`) that already claims
 * `responseKey`. Gates live on the fragment after leaf rewriting.
 */
function findGatedWrapOccupyingResponseKey(
  available: readonly SelectionNode[],
  responseKey: string,
): { wrap: InlineFragmentNode; field: FieldNode } | undefined {
  for (const sel of available) {
    if (sel.kind !== Kind.INLINE_FRAGMENT) {
      continue;
    }
    const gates = (sel.directives ?? []).filter(isSkipOrIncludeDirective);
    if (!gates.length) {
      continue;
    }
    for (const nested of sel.selectionSet.selections) {
      if (
        nested.kind === Kind.FIELD &&
        (nested.alias?.value ?? nested.name.value) === responseKey
      ) {
        return { wrap: sel, field: nested };
      }
    }
  }
  return undefined;
}

/**
 * Collect `@skip`/`@include` only. Spread→inline rewrites must not copy
 * FRAGMENT_SPREAD-only directives onto INLINE_FRAGMENT (subgraph validation).
 */
function skipIncludeDirectives(
  ...groups: Array<readonly DirectiveNode[] | undefined>
): DirectiveNode[] | undefined {
  const out: DirectiveNode[] = [];
  for (const group of groups) {
    for (const d of group ?? []) {
      if (isSkipOrIncludeDirective(d)) {
        out.push(d);
      }
    }
  }
  return out.length ? out : undefined;
}

/**
 * Same gate + field identity already wrapped: merge child selections into that
 * wrap instead of dropping the later occurrence (`{ id }` then `{ lang }`).
 * Returns true when a matching wrap was found (and updated in place).
 * Do not merge into a narrower type condition than `typeName` (e.g. Book wrap
 * must not absorb an interface-level Node.profile).
 */
function mergeFieldIntoMatchingGatedWrap(
  available: SelectionNode[],
  field: FieldNode,
  typeName: string,
): boolean {
  const responseKey = field.alias?.value ?? field.name.value;
  const selGates = (field.directives ?? []).filter(isSkipOrIncludeDirective);
  const selGateId = directivesIdentity(selGates);
  const selKey = fieldNodeKey(field);
  const ungatedIncoming: FieldNode = {
    ...field,
    directives: (() => {
      const nonGates = (field.directives ?? []).filter(d => !isSkipOrIncludeDirective(d));
      return nonGates.length ? nonGates : undefined;
    })(),
  };
  for (let i = 0; i < available.length; i++) {
    const wrap = available[i]!;
    if (wrap.kind !== Kind.INLINE_FRAGMENT) {
      continue;
    }
    const wrapCond = wrap.typeCondition?.name.value;
    if (wrapCond != null && wrapCond !== typeName) {
      continue;
    }
    const wrapGates = (wrap.directives ?? []).filter(isSkipOrIncludeDirective);
    if (directivesIdentity(wrapGates) !== selGateId) {
      continue;
    }
    const nested = [...wrap.selectionSet.selections];
    for (let j = 0; j < nested.length; j++) {
      const n = nested[j]!;
      if (
        n.kind !== Kind.FIELD ||
        (n.alias?.value ?? n.name.value) !== responseKey ||
        fieldNodeKey(n) !== selKey
      ) {
        continue;
      }
      // Nested field may still carry its own @include/@skip (e.g. Book@$a {
      // profile@$b { id } }). Merging incoming@$a { lang } into that profile
      // would AND $b onto lang — skip when $a && !$b. Only merge when the
      // nested field has no extra gate, or the same gate as the incoming field.
      const nestedGates = (n.directives ?? []).filter(isSkipOrIncludeDirective);
      if (nestedGates.length && directivesIdentity(nestedGates) !== selGateId) {
        continue;
      }
      nested[j] = mergeFieldNodes(n, ungatedIncoming);
      available[i] = {
        ...wrap,
        selectionSet: selectionSetOf(nested),
      };
      return true;
    }
  }
  return false;
}

/** Merge two field nodes that share a response key (union nested selections). */
/**
 * Find a typed inline fragment in `set`, including under enclosing abstract
 * arms (`... on Action { ... on OnlyA { … } }` vs a top-level OnlyA stub).
 */
function findTypedInlineFragment(
  set: SelectionSetNode,
  typeName: string,
): InlineFragmentNode | undefined {
  for (const m of set.selections) {
    if (m.kind === Kind.INLINE_FRAGMENT && m.typeCondition?.name.value === typeName) {
      return m;
    }
  }
  for (const m of set.selections) {
    if (m.kind === Kind.INLINE_FRAGMENT && m.selectionSet) {
      const nested = findTypedInlineFragment(m.selectionSet, typeName);
      if (nested) {
        return nested;
      }
    }
  }
  return undefined;
}

/**
 * True when `extra` selects non-__typename fields under a typed inline fragment
 * that `base` only carries as a typename stub (exclusive shareable prune).
 * Merging those would undo intersection-null and leak exclusive values.
 * Compares across enclosing fragment scopes so
 * `{ ... on Action { ... on OnlyA { tag } } }` still matches a client
 * `... on OnlyA { __typename }` stub.
 */
function expandsTypenameOnlyArms(base: FieldNode, extra: FieldNode): boolean {
  if (!base.selectionSet || !extra.selectionSet) {
    return false;
  }
  const expandsSet = (baseSet: SelectionSetNode, extraSet: SelectionSetNode): boolean => {
    for (const sel of extraSet.selections) {
      if (sel.kind === Kind.INLINE_FRAGMENT && sel.typeCondition) {
        const cond = sel.typeCondition.name.value;
        const baseFrag = findTypedInlineFragment(baseSet, cond);
        if (baseFrag?.selectionSet) {
          const baseOnlyTypename = baseFrag.selectionSet.selections.every(
            s => s.kind === Kind.FIELD && s.name.value === '__typename' && !s.alias,
          );
          const extraHasMore = sel.selectionSet.selections.some(
            s => !(s.kind === Kind.FIELD && s.name.value === '__typename' && !s.alias),
          );
          if (baseOnlyTypename && extraHasMore) {
            return true;
          }
          if (expandsSet(baseFrag.selectionSet, sel.selectionSet)) {
            return true;
          }
        } else if (expandsSet(baseSet, sel.selectionSet)) {
          // Enclosing abstract arm in `extra` with no peer in `base` — compare
          // its nested concrete selections against this baseSet.
          return true;
        }
        continue;
      }
      if (sel.kind === Kind.FIELD && sel.selectionSet) {
        const responseKey = sel.alias?.value ?? sel.name.value;
        const baseField = baseSet.selections.find(
          (m): m is FieldNode =>
            m.kind === Kind.FIELD && (m.alias?.value ?? m.name.value) === responseKey,
        );
        if (baseField?.selectionSet && expandsSet(baseField.selectionSet, sel.selectionSet)) {
          return true;
        }
      }
    }
    return false;
  };
  return expandsSet(base.selectionSet, extra.selectionSet);
}

function mergeFieldNodes(existing: FieldNode, incoming: FieldNode): FieldNode {
  if (!incoming.selectionSet) {
    // Prefer the existing leaf when both are leaves. Independently gated
    // occurrences must not reach here as a single merge — callers wrap them
    // into separate gated inline fragments (true OR) instead of stripping
    // gates (unconditional fetch when both are false).
    return existing.selectionSet ? existing : incoming;
  }
  if (!existing.selectionSet) {
    return incoming;
  }
  const merged: SelectionNode[] = [];
  const push = (sel: SelectionNode) => {
    if (sel.kind === Kind.FIELD) {
      const responseKey = sel.alias?.value ?? sel.name.value;
      const selGates = (sel.directives ?? []).filter(isSkipOrIncludeDirective);
      const selGateId = directivesIdentity(selGates);
      // Same response key + different skip/include → wrap both so they stay
      // as sibling gated fragments (OR). Duplicate response-key fields are
      // invalid GraphQL; stripping gates would over-fetch when both are false.
      const conflictIdx = merged.findIndex(m => {
        if (m.kind !== Kind.FIELD) {
          return false;
        }
        if ((m.alias?.value ?? m.name.value) !== responseKey) {
          return false;
        }
        const prevGates = (m.directives ?? []).filter(isSkipOrIncludeDirective);
        return (
          directivesIdentity(prevGates) !== selGateId &&
          (prevGates.length > 0 || selGates.length > 0)
        );
      });
      if (conflictIdx >= 0) {
        const prev = merged[conflictIdx] as FieldNode;
        merged[conflictIdx] = wrapFieldWithSkipIncludeGates(prev);
        merged.push(wrapFieldWithSkipIncludeGates(sel));
        return;
      }
      // Keep independently gated siblings with identical gate sets merged.
      const key = `${responseKey}:${directivesIdentity(sel.directives)}`;
      const idx = merged.findIndex(
        m =>
          m.kind === Kind.FIELD &&
          `${m.alias?.value ?? m.name.value}:${directivesIdentity(m.directives)}` === key,
      );
      if (idx >= 0) {
        merged[idx] = mergeFieldNodes(merged[idx] as FieldNode, sel);
        return;
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      // Self-merge of a field (client selection plus the same dependency node)
      // used to append the fragment twice. Same type condition and directives
      // are one fragment; nested fields still merge by response key.
      const cond = sel.typeCondition?.name.value ?? '';
      const dirKey = directivesIdentity(sel.directives);
      const idx = merged.findIndex(
        m =>
          m.kind === Kind.INLINE_FRAGMENT &&
          (m.typeCondition?.name.value ?? '') === cond &&
          directivesIdentity(m.directives) === dirKey,
      );
      if (idx >= 0) {
        const prev = merged[idx] as InlineFragmentNode;
        const combined = mergeFieldNodes(
          {
            kind: Kind.FIELD,
            name: { kind: Kind.NAME, value: '__fragment__' },
            selectionSet: prev.selectionSet,
          },
          {
            kind: Kind.FIELD,
            name: { kind: Kind.NAME, value: '__fragment__' },
            selectionSet: sel.selectionSet,
          },
        );
        merged[idx] = {
          ...prev,
          selectionSet: combined.selectionSet ?? prev.selectionSet,
        };
        return;
      }
    }
    merged.push(sel);
  };
  for (const sel of existing.selectionSet.selections) {
    push(sel);
  }
  for (const sel of incoming.selectionSet.selections) {
    push(sel);
  }
  return {
    ...existing,
    selectionSet: selectionSetOf(merged),
    directives: existing.directives?.length ? existing.directives : incoming.directives,
  };
}

/**
 * Collapse same alias/name/args FieldNodes from overlapping fragments into one
 * (e.g. `bookings { id }` + `bookings { customer }` → single merged selection).
 * Island execute overwrites by response key, so unmerged duplicates lose leaves.
 */
function mergeFieldNodesByResponseKey(fieldNodes: readonly FieldNode[]): FieldNode[] {
  if (fieldNodes.length < 2) {
    return fieldNodes.length ? [...fieldNodes] : [];
  }
  const byKey = new Map<string, FieldNode>();
  const order: string[] = [];
  for (const fn of fieldNodes) {
    // Keep skip/include gate identity in the key so
    // `badge @include(if: $a)` and `badge @include(if: $b)` stay distinct
    // until Island coalesce can OR their runIf (response-key-only merge would
    // keep only the second gate and skip when $a && !$b).
    const key = `${fieldNodeKey(fn)}:${directivesIdentity(fn.directives)}`;
    const prev = byKey.get(key);
    if (prev) {
      byKey.set(key, mergeFieldNodes(prev, fn));
    } else {
      byKey.set(key, fn);
      order.push(key);
    }
  }
  return order.map(k => byKey.get(k)!);
}

/**
 * Concrete types that may appear under `parentTypeName` on this subgraph.
 * Mirrors Hive QP FetchGraph: interface parents only list subgraph implementers;
 * union parents list subgraph members (even if they don't implement a sibling
 * interface locally - e.g. Product -> Oven on A for `... on Node { id }`).
 */
function concretesOnSubschema(
  subschema: Subschema,
  parentTypeName: string,
  gatewaySchema: GraphQLSchema,
): GraphQLObjectType[] {
  const subType =
    subschema.transformedSchema.getType(parentTypeName) ?? subschema.schema.getType(parentTypeName);
  if (isUnionType(subType)) {
    return subType.getTypes().filter(isObjectType);
  }
  if (isInterfaceType(subType)) {
    return subschema.transformedSchema.getPossibleTypes(subType).filter(isObjectType);
  }
  // Parent absent here (e.g. interface-object): fall back to gateway possibles
  // that physically exist on the subgraph.
  const gw = gatewaySchema.getType(parentTypeName);
  if (isAbstractType(gw)) {
    return gatewaySchema
      .getPossibleTypes(gw)
      .filter(
        c =>
          isObjectType(c) &&
          (subschema.transformedSchema.getType(c.name) != null ||
            subschema.schema.getType(c.name) != null),
      );
  }
  return [];
}

/**
 * Can `... on typeCondition` be spread under `parentTypeName` on this subgraph?
 */
function canSpreadOnSubschema(
  subschema: Subschema,
  parentTypeName: string,
  typeCondition: string,
): boolean {
  if (typeCondition === parentTypeName) {
    return subschema.transformedSchema.getType(parentTypeName) != null;
  }
  const parent =
    subschema.transformedSchema.getType(parentTypeName) ?? subschema.schema.getType(parentTypeName);
  const cond =
    subschema.transformedSchema.getType(typeCondition) ?? subschema.schema.getType(typeCondition);
  if (!parent || !cond) {
    return false;
  }
  if (isObjectType(cond)) {
    if (isUnionType(parent)) {
      return parent.getTypes().some(t => t.name === typeCondition);
    }
    if (isInterfaceType(parent)) {
      return subschema.transformedSchema
        .getPossibleTypes(parent)
        .some(t => t.name === typeCondition);
    }
    return parentTypeName === typeCondition;
  }
  // Interface condition under union/interface: valid if the type exists; field
  // expansion rewrites to concretes.
  return isInterfaceType(cond) || isUnionType(cond);
}

/**
 * Hive-QP-style rewrite: expand interface/union fragments into concrete
 * `... on Type` selections that are valid on this subgraph. Impossible spreads
 * (e.g. `... on Oven` under Node on A) become unavailable for later hops.
 */
function expandAbstractSelectionsForSubschema(
  subschema: Subschema,
  parentTypeName: string,
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
  planCtx: PlanCtx,
  stitchingInfo: StitchingInfo,
  gatewaySchema: GraphQLSchema,
  providedFieldNames?: ReadonlySet<string>,
  providesOrigin?: ProvidesOrigin,
  pathCandidates?: readonly Subschema[],
): { available: SelectionNode[]; unavailable: SelectionNode[] } {
  const available: SelectionNode[] = [];
  const unavailable: SelectionNode[] = [];
  const candidates: readonly Subschema[] =
    pathCandidates && pathCandidates.length ? pathCandidates : [subschema];
  const multiCandidate = candidates.length > 1;

  const providedForConcrete = (concreteName: string): Set<string> | undefined => {
    const originSS = providesOrigin?.providedSelectionSet;
    if (!originSS) {
      return providedFieldNames as Set<string> | undefined;
    }
    const typed = fieldNamesFromProvidesSelectionSet(originSS, concreteName, gatewaySchema);
    if (!typed.size && !providedFieldNames?.size) {
      return providedFieldNames as Set<string> | undefined;
    }
    return new Set([...(providedFieldNames ?? []), ...typed]);
  };

  const parentTypeForExclusive =
    subschema.transformedSchema.getType(parentTypeName) ??
    subschema.schema.getType(parentTypeName) ??
    gatewaySchema.getType(parentTypeName);
  const parentIsUnionForExclusive = isUnionType(parentTypeForExclusive);

  const pushConcreteFields = (
    concreteName: string,
    fieldSelections: readonly SelectionNode[],
    /** Preserve occurrence `@skip`/`@include` when expanding abstract parents. */
    gateDirectives?: readonly DirectiveNode[],
  ) => {
    // Multi-candidate shareable path: exclusive union members stay typename-only.
    // Interface parents are out of scope for this exclusion (partial-union only).
    if (
      multiCandidate &&
      parentIsUnionForExclusive &&
      !memberPresentOnAllCandidates(parentTypeName, concreteName, candidates) &&
      typePresentOnSubschema(subschema, concreteName)
    ) {
      const dirs = gateDirectives?.length ? [...gateDirectives] : undefined;
      available.push({
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: {
          kind: Kind.NAMED_TYPE,
          name: { kind: Kind.NAME, value: concreteName },
        },
        directives: dirs,
        selectionSet: selectionSetOf([TYPENAME_FIELD]),
      });
      return;
    }
    if (
      multiCandidate &&
      parentIsUnionForExclusive &&
      !memberPresentOnAllCandidates(parentTypeName, concreteName, candidates)
    ) {
      return;
    }
    const nested = partitionSelectionsForSubschema(
      subschema,
      concreteName,
      selectionSetOf(fieldSelections),
      fragments,
      planCtx,
      providedForConcrete(concreteName),
      stitchingInfo,
      gatewaySchema,
      providesOrigin,
      candidates,
    );
    const dirs = gateDirectives?.length ? [...gateDirectives] : undefined;
    if (nested.available.length) {
      available.push({
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: {
          kind: Kind.NAMED_TYPE,
          name: { kind: Kind.NAME, value: concreteName },
        },
        directives: dirs,
        selectionSet: selectionSetOf(nested.available),
      });
    }
    if (nested.unavailable.length) {
      unavailable.push({
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: {
          kind: Kind.NAMED_TYPE,
          name: { kind: Kind.NAME, value: concreteName },
        },
        directives: dirs,
        selectionSet: selectionSetOf(nested.unavailable),
      });
    }
  };

  /**
   * Re-apply fragment directives after flattening onto a concrete.
   * Keep ALL directives (include/skip and fragment-only) on a gated inline
   * fragment wrap — do not stamp include/skip onto fields. Independently
   * gated occurrences (`@include($a)` vs `@include($b)`) must stay separate
   * through concrete partitioning so GraphQL can OR them; stamping then
   * merging by response key either drops a gate or strips both.
   */
  const withFragmentGates = (
    nested: readonly SelectionNode[],
    gateDirectives: readonly DirectiveNode[] | undefined,
    concreteName: string,
  ): SelectionNode[] => {
    if (!gateDirectives?.length) {
      return [...nested];
    }
    return [
      {
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: {
          kind: Kind.NAMED_TYPE,
          name: { kind: Kind.NAME, value: concreteName },
        },
        directives: [...gateDirectives],
        selectionSet: selectionSetOf(nested),
      },
    ];
  };

  /** Flatten nested interface/union fragments onto a concrete (Toaster ← WithWarranty). */
  const flattenOntoConcrete = (
    concreteName: string,
    selections: readonly SelectionNode[],
  ): SelectionNode[] => {
    const out: SelectionNode[] = [];
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        out.push(sel);
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        const cond = sel.typeCondition?.name.value;
        const gates = sel.directives;
        if (!cond || cond === concreteName) {
          out.push(
            ...withFragmentGates(
              flattenOntoConcrete(concreteName, sel.selectionSet.selections),
              gates,
              concreteName,
            ),
          );
          continue;
        }
        const gwCond = gatewaySchema.getType(cond);
        const concrete = gatewaySchema.getType(concreteName);
        if (
          isInterfaceType(gwCond) &&
          isObjectType(concrete) &&
          concrete.getInterfaces().some(i => i.name === cond)
        ) {
          // Only keep if this concrete implements cond on the subgraph OR the
          // selected fields exist on the concrete locally (union+sibling iface).
          // Gateway-only interfaces are absent from the subgraph — do not call
          // getPossibleTypes(undefined) (throws and aborts the whole plan).
          const subConcrete = subschema.transformedSchema.getType(concreteName);
          const subCond = subschema.transformedSchema.getType(cond);
          if (
            isObjectType(subConcrete) &&
            ((isInterfaceType(subCond) &&
              subschema.transformedSchema
                .getPossibleTypes(subCond)
                .some(t => t.name === concreteName)) ||
              sel.selectionSet.selections.some(
                s =>
                  s.kind === Kind.FIELD &&
                  (s.name.value === '__typename' ||
                    fieldAvailableOnSubschema(subschema, concreteName, s.name.value)),
              ))
          ) {
            out.push(
              ...withFragmentGates(
                flattenOntoConcrete(concreteName, sel.selectionSet.selections),
                gates,
                concreteName,
              ),
            );
          }
        } else if (
          isUnionType(gwCond) &&
          isObjectType(concrete) &&
          gwCond.getTypes().some(t => t.name === concreteName)
        ) {
          // Nested union condition (e.g. Other under Tagged): keep when the
          // concrete is a gateway member of that union.
          out.push(
            ...withFragmentGates(
              flattenOntoConcrete(concreteName, sel.selectionSet.selections),
              gates,
              concreteName,
            ),
          );
        } else if (cond === parentTypeName) {
          out.push(
            ...withFragmentGates(
              flattenOntoConcrete(concreteName, sel.selectionSet.selections),
              gates,
              concreteName,
            ),
          );
        }
      } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments[sel.name.value];
        if (!fragment) {
          continue;
        }
        // Reuse inline-fragment condition handling so a spread on OnlyA does
        // not leak onto Common when flattening under a shared interface.
        // Only @skip/@include move onto the synthetic inline (spread-only
        // directives are illegal on INLINE_FRAGMENT).
        const gates = skipIncludeDirectives(fragment.directives, sel.directives);
        out.push(
          ...flattenOntoConcrete(concreteName, [
            {
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: fragment.typeCondition,
              directives: gates,
              selectionSet: fragment.selectionSet,
            },
          ]),
        );
      }
    }
    return out;
  };

  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        available.push(sel);
        continue;
      }
      // Hive QP: abstract fields are planned per concrete when ownership
      // differs across implementers (@override). When the field exists on the
      // abstract itself and every local concrete can fetch it, keep the plain
      // field — avoids unneeded `... on Movie_Type { title }` wraps.
      const concretes = concretesOnSubschema(subschema, parentTypeName, gatewaySchema);
      if (concretes.length) {
        const overrideAllows = (typeName: string): boolean => {
          if (planCtx.context == null || sel.name.value === '__typename') {
            return true;
          }
          const overrideHandler = subschema.merge?.[typeName]?.fields?.[sel.name.value]?.override;
          if (overrideHandler == null) {
            return true;
          }
          const info = {
            schema: gatewaySchema,
            parentType: gatewaySchema.getType(typeName),
            fieldName: sel.name.value,
            fieldNodes: [],
            fragments: EMPTY_FRAGMENTS,
            variableValues: {},
            path: { key: sel.name.value, typename: typeName, prev: undefined },
          } as any;
          return handleOverrideByDelegation(info, planCtx.context, overrideHandler);
        };
        const onAbstract =
          fieldFetchableOnSubschema(
            stitchingInfo,
            subschema,
            parentTypeName,
            sel.name.value,
            // Abstract parent: include concrete-arm provides (`... on Book`).
            providedForConcrete(parentTypeName) ?? providedFieldNames,
          ) && overrideAllows(parentTypeName);
        const concreteFetchable = concretes.map(
          concrete =>
            fieldFetchableOnSubschema(
              stitchingInfo,
              subschema,
              concrete.name,
              sel.name.value,
              providedForConcrete(concrete.name),
            ) && overrideAllows(concrete.name),
        );
        // Type-conditioned @provides only (`... on Book { publisher }`): do not
        // keep a plain abstract field — that drops concrete-arm nested leaves
        // (Media.publisher.name) and schedules an owner hop. Expand per concrete.
        const originSS = providesOrigin?.providedSelectionSet;
        const providedOnlyViaConcreteArms =
          originSS != null &&
          fieldNamesFromProvidesSelectionSet(originSS, parentTypeName, gatewaySchema).has(
            sel.name.value,
          ) &&
          !fieldNamesFromProvidesSelectionSet(originSS).has(sel.name.value);
        if (onAbstract && concreteFetchable.every(Boolean) && !providedOnlyViaConcreteArms) {
          available.push(sel);
          continue;
        }
        let anyLocal = false;
        for (let i = 0; i < concretes.length; i++) {
          const concrete = concretes[i]!;
          if (concreteFetchable[i]) {
            pushConcreteFields(concrete.name, [sel]);
            anyLocal = true;
          } else {
            unavailable.push({
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: {
                kind: Kind.NAMED_TYPE,
                name: { kind: Kind.NAME, value: concrete.name },
              },
              selectionSet: selectionSetOf([sel]),
            });
          }
        }
        if (!anyLocal) {
          // No local concrete can satisfy it - keep a typeless marker so
          // follow-up planning still sees the client field.
          unavailable.push(sel);
        }
        continue;
      }
      // Interface-object (no local concretes): fetch on the interface itself.
      if (
        fieldFetchableOnSubschema(
          stitchingInfo,
          subschema,
          parentTypeName,
          sel.name.value,
          providedFieldNames,
        )
      ) {
        available.push(sel);
      } else {
        unavailable.push(sel);
      }
      continue;
    }

    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const cond = sel.typeCondition?.name.value ?? parentTypeName;
      const gwCond = gatewaySchema.getType(cond);

      if (isObjectType(gwCond)) {
        if (canSpreadOnSubschema(subschema, parentTypeName, cond)) {
          pushConcreteFields(cond, sel.selectionSet.selections, sel.directives);
        } else if (
          // @interfaceObject: concrete absent / not spreadable, but the
          // interface parent is here - keep interface-owned fields on this hop.
          isInterfaceType(
            subschema.transformedSchema.getType(parentTypeName) ??
              subschema.schema.getType(parentTypeName),
          )
        ) {
          const nested = partitionSelectionsForSubschema(
            subschema,
            parentTypeName,
            sel.selectionSet,
            fragments,
            planCtx,
            providedFieldNames,
            stitchingInfo,
            gatewaySchema,
            providesOrigin,
            candidates,
          );
          for (const a of nested.available) {
            available.push(a);
          }
          if (nested.unavailable.length) {
            unavailable.push({
              ...sel,
              selectionSet: selectionSetOf(nested.unavailable),
            });
          } else if (nested.available.length) {
            // Typename probe so later hops can discriminate Admin vs User.
            unavailable.push({
              ...sel,
              selectionSet: selectionSetOf([TYPENAME_FIELD]),
            });
          }
        } else {
          unavailable.push(sel);
        }
        continue;
      }

      if (isInterfaceType(gwCond) || isUnionType(gwCond) || cond === parentTypeName) {
        // Expand to subgraph concretes under the parent (Hive FetchGraph style).
        const concretes = concretesOnSubschema(subschema, parentTypeName, gatewaySchema);
        // For a narrower interface condition (WithWarranty under Node), intersect
        // with gateway implementers that also exist in the concrete list.
        let targets = concretes;
        if (isInterfaceType(gwCond) && cond !== parentTypeName) {
          const impl = new Set(gatewaySchema.getPossibleTypes(gwCond).map(t => t.name));
          const parentSub =
            subschema.transformedSchema.getType(parentTypeName) ??
            subschema.schema.getType(parentTypeName);
          if (isUnionType(parentSub)) {
            // Under a union: concrete-expand gateway implementers that are union
            // members but do NOT implement the iface locally (Oven), then keep
            // `... on Node` for local implementers (Toaster). Order matches
            // classic prepareGatewayDocument (Oven before Node).
            const subCond = subschema.transformedSchema.getType(cond);
            const localImplNames = isInterfaceType(subCond)
              ? new Set(subschema.transformedSchema.getPossibleTypes(subCond).map(t => t.name))
              : new Set<string>();
            targets = concretes.filter(c => impl.has(c.name) && !localImplNames.has(c.name));
            for (const concrete of targets) {
              const flattened = flattenOntoConcrete(concrete.name, sel.selectionSet.selections);
              if (flattened.length) {
                pushConcreteFields(concrete.name, flattened, sel.directives);
              }
            }
            if (isInterfaceType(subCond)) {
              // Multi-candidate under a union: expand local implementers onto
              // concrete union members so exclusive arms stay typename-only.
              if (multiCandidate) {
                for (const concrete of subschema.transformedSchema.getPossibleTypes(subCond)) {
                  if (!parentSub.getTypes().some(t => t.name === concrete.name)) {
                    continue;
                  }
                  const flattened = flattenOntoConcrete(concrete.name, sel.selectionSet.selections);
                  if (flattened.length) {
                    pushConcreteFields(concrete.name, flattened, sel.directives);
                  }
                }
              } else {
                const nested = partitionSelectionsForSubschema(
                  subschema,
                  cond,
                  sel.selectionSet,
                  fragments,
                  planCtx,
                  providedFieldNames,
                  stitchingInfo,
                  gatewaySchema,
                  providesOrigin,
                  candidates,
                );
                if (nested.available.length) {
                  available.push({
                    ...sel,
                    selectionSet: selectionSetOf(nested.available),
                  });
                }
                for (const u of nested.unavailable) {
                  unavailable.push(u);
                }
              }
            } else if (!targets.length) {
              unavailable.push(sel);
            }
            continue;
          } else {
            // Under an interface parent, only local implementers are spreadable.
            const subCond = subschema.transformedSchema.getType(cond);
            if (isInterfaceType(subCond)) {
              const local = new Set(
                subschema.transformedSchema.getPossibleTypes(subCond).map(t => t.name),
              );
              targets = concretes.filter(c => local.has(c.name));
            } else {
              targets = concretes.filter(c => impl.has(c.name));
            }
          }
        }
        if (!targets.length) {
          unavailable.push(sel);
          continue;
        }
        for (const concrete of targets) {
          const flattened = flattenOntoConcrete(concrete.name, sel.selectionSet.selections);
          if (flattened.length) {
            pushConcreteFields(concrete.name, flattened, sel.directives);
          }
        }
        continue;
      }

      unavailable.push(sel);
      continue;
    }

    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments[sel.name.value];
      if (!fragment) {
        unavailable.push(sel);
        continue;
      }
      // Keep the parent abstract in scope (union/interface) so named spreads
      // expand like equivalent inline fragments under that parent.
      // Only @skip/@include — FRAGMENT_SPREAD-only directives must not land on
      // INLINE_FRAGMENT (subgraph location validation).
      const syntheticInline: InlineFragmentNode = {
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: fragment.typeCondition,
        directives: skipIncludeDirectives(fragment.directives, sel.directives),
        selectionSet: fragment.selectionSet,
      };
      const expanded = expandAbstractSelectionsForSubschema(
        subschema,
        parentTypeName,
        selectionSetOf([syntheticInline]),
        fragments,
        planCtx,
        stitchingInfo,
        gatewaySchema,
        providedFieldNames,
        providesOrigin,
        candidates,
      );
      for (const a of expanded.available) {
        available.push(a);
      }
      for (const u of expanded.unavailable) {
        unavailable.push(u);
      }
    }
  }

  return { available, unavailable };
}

/**
 * True when the field exists on the subschema AND any @requires deps are either
 * already provided or also available on the same hop. Fields like
 * `username @requires(fields: "name")` stay out of the root Fetch when `name`
 * is external - they become a later entity stage after the dep is fetched.
 */
function fieldFetchableOnSubschema(
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  typeName: string,
  fieldName: string,
  providedFieldNames?: ReadonlySet<string>,
): boolean {
  if (!fieldAvailableOnSubschema(subschema, typeName, fieldName, providedFieldNames)) {
    return false;
  }
  if (fieldName === '__typename') {
    return true;
  }
  // Only enforce @requires bridges (merge.fields / computed). fieldNodesByField
  // also carries cross-key links (Book.upc -> id, Product.id -> upc) that must
  // NOT block reading a locally-owned key - Hive QP still fetches Book.upc
  // from A without id.
  const mergeField = subschema.merge?.[typeName]?.fields?.[fieldName];
  // Federation `@fromContext` always needs a later entity hop after the
  // ancestor context value exists (even in the same subgraph).
  if (mergeField?.contextArguments?.length) {
    return false;
  }
  if (!mergeField?.selectionSet && !mergeField?.computed) {
    return true;
  }
  const deps = stitchingInfo.fieldNodesByField?.[typeName]?.[fieldName];
  if (!deps?.length) {
    return true;
  }
  for (const dep of deps) {
    if (dep.name.value === fieldName) {
      continue;
    }
    if (providedFieldNames?.has(dep.name.value)) {
      continue;
    }
    if (!fieldAvailableOnSubschema(subschema, typeName, dep.name.value, providedFieldNames)) {
      return false;
    }
  }
  return true;
}

/** Origin of @provides on a parent field - used to expand type-conditioned provides. */
type ProvidesOrigin = {
  parentTypeName: string;
  parentFieldName: string;
  /**
   * Current `@provides` selection set at this nesting level. Root origins look
   * this up from stitchingInfo; nested origins carry the subtree under the
   * parent provided field so deeper externals stay covered.
   */
  providedSelectionSet?: SelectionSetNode;
};

/**
 * Field names covered by a `@provides` selection set.
 *
 * - `forTypeName` omitted: only unconditional fields (e.g. `categories { id }`).
 * - `forTypeName` set: also fields under `... on forTypeName` (e.g. media
 *   provides `... on Book { title }` -> title when partitioning Book).
 * - When `forTypeName` is abstract and `schema` is set: also fields under
 *   concrete possible-type arms (`Media` matches `... on Book` / `Magazine`).
 */
function fieldNamesFromProvidesSelectionSet(
  provided: SelectionSetNode,
  forTypeName?: string,
  schema?: GraphQLSchema,
): Set<string> {
  const parentType =
    forTypeName != null && schema != null ? schema.getType(forTypeName) : undefined;
  const typeMatches = (activeType: string | null): boolean => {
    if (forTypeName == null) {
      return activeType == null;
    }
    if (activeType == null || activeType === forTypeName) {
      return true;
    }
    if (parentType == null || !isAbstractType(parentType) || schema == null) {
      return false;
    }
    const concrete = schema.getType(activeType);
    return isObjectType(concrete)
      ? schema.getPossibleTypes(parentType).some(pt => pt === concrete)
      : false;
  };
  const names = new Set<string>();
  const visit = (selections: readonly SelectionNode[], activeType: string | null) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        if (typeMatches(activeType)) {
          names.add(sel.name.value);
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        visit(sel.selectionSet.selections, sel.typeCondition?.name.value ?? activeType);
      }
    }
  };
  visit(provided.selections, null);
  return names;
}

/**
 * Field names covered by `@provides` on a parent field for a given subschema.
 */
function getProvidedFieldNames(
  stitchingInfo: StitchingInfo,
  parentTypeName: string,
  parentFieldName: string,
  subschema: Subschema,
  forTypeName?: string,
  schema?: GraphQLSchema,
): Set<string> {
  const provided =
    stitchingInfo.mergedTypes[parentTypeName]?.providedSelectionsByField?.get(subschema)?.[
      parentFieldName
    ];
  if (!provided) {
    return new Set();
  }
  return fieldNamesFromProvidesSelectionSet(provided, forTypeName, schema);
}

/**
 * Nested `@provides` coverage under `fieldName` in an origin's selection set
 * (e.g. Query.products provides `categories { id name subCategories { … } }`
 * → under `categories` the provided names are id/name/subCategories).
 *
 * When `forTypeName` is abstract (interface/union), also accept concrete
 * fragment arms that are possible types (`Media` matches `... on Book` /
 * `... on Magazine`) so direct `Media.publisher` still sees provided leaves.
 */
function getNestedProvidesSelectionSet(
  origin: ProvidesOrigin | undefined,
  fieldName: string,
  /** When set, only take subtrees from unconditional / matching type fragments. */
  forTypeName?: string,
  schema?: GraphQLSchema,
): SelectionSetNode | undefined {
  const provided = origin?.providedSelectionSet;
  if (!provided) {
    return undefined;
  }
  const parentType =
    forTypeName != null && schema != null ? schema.getType(forTypeName) : undefined;
  const typeMatches = (activeType: string | null): boolean => {
    if (forTypeName == null) {
      return activeType == null;
    }
    if (activeType == null || activeType === forTypeName) {
      return true;
    }
    if (parentType == null || !isAbstractType(parentType) || schema == null) {
      return false;
    }
    const concrete = schema.getType(activeType);
    return isObjectType(concrete)
      ? schema.getPossibleTypes(parentType).some(pt => pt === concrete)
      : false;
  };
  const foundSelections: SelectionNode[] = [];
  const visit = (selections: readonly SelectionNode[], activeType: string | null) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD && sel.name.value === fieldName && sel.selectionSet) {
        if (typeMatches(activeType)) {
          foundSelections.push(...sel.selectionSet.selections);
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
        visit(sel.selectionSet.selections, sel.typeCondition?.name.value ?? activeType);
      }
    }
  };
  visit(provided.selections, null);
  if (!foundSelections.length) {
    return undefined;
  }
  return selectionSetOf(foundSelections);
}

/**
 * Entity-keyed merge info (has @key / entryPoints). Value types that are only
 * `@shareable` across subgraphs must not re-expand path candidates — that would
 * wrongly strip exclusives on simple `partial-union`.
 */
function isEntityMergedType(merged: StitchingInfo['mergedTypes'][string] | undefined): boolean {
  if (merged == null) {
    return false;
  }
  return (merged.selectionSets?.size ?? 0) > 0 || (merged.entryPointSelectionSets?.size ?? 0) > 0;
}

/**
 * Whether `source` can supply the entity key required to hop to `target`
 * (same test the delegation planner uses for proxiable targets).
 */
function sourceCanSupplyTargetEntityKey(
  merged: NonNullable<StitchingInfo['mergedTypes'][string]>,
  source: Subschema,
  target: Subschema,
): boolean {
  const entrySels = merged.entryPointSelectionSets?.get(target);
  if (entrySels != null && entrySels.length > 0) {
    return entrySels.some(ss =>
      sourceCanSupplyTargetSelectionSet(merged.typeName, source, target, ss),
    );
  }
  const selectionSet = merged.selectionSets.get(target);
  if (selectionSet == null) {
    return true;
  }
  return sourceCanSupplyTargetSelectionSet(merged.typeName, source, target, selectionSet);
}

/**
 * Whether `source` can supply the fields in `selectionSet` for a hop whose
 * typed arms are evaluated against the *target* entity type (lookup key), then
 * checked as plain fields on the source.
 */
function sourceCanSupplyTargetSelectionSet(
  typeName: string,
  source: Subschema,
  target: Subschema,
  selectionSet: SelectionSetNode,
): boolean {
  const sourceType = source.transformedSchema.getType(typeName) ?? source.schema.getType(typeName);
  const targetType = target.transformedSchema.getType(typeName) ?? target.schema.getType(typeName);
  if (
    sourceType == null ||
    targetType == null ||
    (!isObjectType(sourceType) && !isInterfaceType(sourceType) && !isUnionType(sourceType)) ||
    (!isObjectType(targetType) && !isInterfaceType(targetType) && !isUnionType(targetType))
  ) {
    return false;
  }
  return hopSelectionSetAvailable(sourceType, targetType, selectionSet);
}

function typeConditionAppliesToComposite(
  type: GraphQLObjectType | GraphQLInterfaceType | GraphQLUnionType,
  typeConditionName: string,
): boolean {
  if (type.name === typeConditionName) {
    return true;
  }
  if (isObjectType(type)) {
    return type.getInterfaces().some(i => i.name === typeConditionName);
  }
  if (isInterfaceType(type)) {
    return false;
  }
  if (isUnionType(type)) {
    return type.getTypes().some(t => t.name === typeConditionName);
  }
  return false;
}

function fieldMapForComposite(
  type: GraphQLObjectType | GraphQLInterfaceType | GraphQLUnionType,
): Record<string, { type: GraphQLOutputType }> {
  if (isUnionType(type)) {
    return Object.assign(Object.create(null), ...type.getTypes().map(member => member.getFields()));
  }
  return type.getFields();
}

/**
 * Target decides which typed key arms apply; source must supply those fields.
 */
function hopSelectionSetAvailable(
  sourceType: GraphQLObjectType | GraphQLInterfaceType | GraphQLUnionType,
  targetType: GraphQLObjectType | GraphQLInterfaceType | GraphQLUnionType,
  selectionSet: SelectionSetNode,
): boolean {
  const sourceFields = fieldMapForComposite(sourceType);
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const field = sourceFields[selection.name.value];
      if (field == null) {
        return false;
      }
      if (selection.selectionSet != null) {
        const sourceNested = getNamedType(field.type);
        if (
          !isObjectType(sourceNested) &&
          !isInterfaceType(sourceNested) &&
          !isUnionType(sourceNested)
        ) {
          return false;
        }
        // Target decides which nested type-condition arms apply; source must
        // supply the required fields on its own return type.
        const targetField = fieldMapForComposite(targetType)[selection.name.value];
        if (targetField == null) {
          return false;
        }
        const targetNested = getNamedType(targetField.type);
        if (
          !isObjectType(targetNested) &&
          !isInterfaceType(targetNested) &&
          !isUnionType(targetNested)
        ) {
          return false;
        }
        if (!hopSelectionSetAvailable(sourceNested, targetNested, selection.selectionSet)) {
          return false;
        }
      }
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      const condName = selection.typeCondition?.name.value;
      if (condName == null || typeConditionAppliesToComposite(targetType, condName)) {
        // Arm required by the target: source must supply its fields as if
        // unconditioned on the source entity type.
        if (!hopSelectionSetAvailable(sourceType, targetType, selection.selectionSet)) {
          return false;
        }
      }
    }
  }
  return true;
}

function subschemaDefinesTypeField(
  subschema: Subschema,
  typeName: string,
  fieldName: string,
): boolean {
  const t = subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
  if (isObjectType(t) || isInterfaceType(t)) {
    return t.getFields()[fieldName] != null;
  }
  return false;
}

/**
 * Refine shareable-path candidates while descending `parentType.fieldName`.
 *
 * - Non-entity parents: keep `prev` narrowed to schemas that define the field
 *   (protects simple partial-union; do not re-expand).
 * - `uniqueFields`: keep locally resolvable incoming candidates; collapse to
 *   the registered owner only when no local candidate supplies the field.
 * - `nonUniqueFields` under an entity: re-expand to every shareable owner
 *   reachable from `prev` via continue-here or `_entities` targets that the
 *   source can key (q0/q1 `Container.wrapper` / `Wrapper.actions` → {A,B}).
 */
function refinePathCandidates(
  stitchingInfo: StitchingInfo,
  parentTypeName: string,
  fieldName: string,
  prev: readonly Subschema[],
): Subschema[] {
  const merged = stitchingInfo.mergedTypes[parentTypeName];
  if (!isEntityMergedType(merged)) {
    if (!prev.length) {
      return [];
    }
    const withField = prev.filter(s => subschemaDefinesTypeField(s, parentTypeName, fieldName));
    return withField.length ? withField : [...prev];
  }
  const unique = merged.uniqueFields[fieldName];
  if (unique) {
    const local = prev.filter(s => subschemaDefinesTypeField(s, parentTypeName, fieldName));
    if (local.length) {
      return local;
    }
    return [unique];
  }
  const nonUnique = merged.nonUniqueFields[fieldName];
  if (!nonUnique?.length) {
    return prev.length ? [...prev] : [];
  }
  const next = new Set<Subschema>();
  for (const source of prev) {
    // Keep local resolvers even when they are absent from nonUniqueFields
    // (no merge config on that subgraph).
    if (
      nonUnique.includes(source) ||
      subschemaDefinesTypeField(source, parentTypeName, fieldName)
    ) {
      next.add(source);
    }
    for (const target of merged.targetSubschemas.get(source) ?? []) {
      if (nonUnique.includes(target) && sourceCanSupplyTargetEntityKey(merged, source, target)) {
        next.add(target);
      }
    }
  }
  if (next.size) {
    return [...next];
  }
  // No prior candidates (e.g. empty seed): fall back to all shareable owners.
  return [...nonUnique];
}

function typePresentOnSubschema(subschema: Subschema, typeName: string): boolean {
  return (
    subschema.transformedSchema.getType(typeName) != null ||
    subschema.schema.getType(typeName) != null
  );
}

/**
 * True when `memberName` is a possible type of abstract parent `parentTypeName`
 * on this subgraph (union member or interface implementer). Falls back to
 * type presence when the parent is not abstract here.
 */
function memberPresentUnderParentOnSubschema(
  subschema: Subschema,
  parentTypeName: string,
  memberName: string,
): boolean {
  const parent =
    subschema.transformedSchema.getType(parentTypeName) ?? subschema.schema.getType(parentTypeName);
  if (isUnionType(parent)) {
    return parent.getTypes().some(t => t.name === memberName);
  }
  if (isInterfaceType(parent)) {
    return subschema.transformedSchema.getPossibleTypes(parent).some(t => t.name === memberName);
  }
  return typePresentOnSubschema(subschema, memberName);
}

/**
 * True when every path candidate lists `memberName` under the named parent
 * abstract type (not merely that the type exists somewhere on the SDL).
 */
function memberPresentOnAllCandidates(
  parentTypeName: string,
  memberName: string,
  candidates: readonly Subschema[],
): boolean {
  return (
    candidates.length > 0 &&
    candidates.every(s => memberPresentUnderParentOnSubschema(s, parentTypeName, memberName))
  );
}

/**
 * Split a selection set into fields available on `subschema` vs the rest.
 * Used when building a root/entity Fetch for one subgraph.
 *
 * `pathCandidates` tracks subgraphs that can still resolve the current
 * entity-representable shareable path. When more than one candidate remains at
 * a union, exclusive member field selections are omitted (typename-only) so
 * clients see null for unsafe exclusive fields.
 */
function partitionSelectionsForSubschema(
  subschema: Subschema,
  typeName: string,
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
  planCtx: PlanCtx,
  providedFieldNames?: ReadonlySet<string>,
  stitchingInfo?: StitchingInfo,
  /** Gateway schema - needed to resolve nested return types for @provides fields absent from the subgraph SDL. */
  gatewaySchema?: GraphQLSchema,
  providesOrigin?: ProvidesOrigin,
  pathCandidates?: readonly Subschema[],
): { available: SelectionNode[]; unavailable: SelectionNode[] } {
  const available: SelectionNode[] = [];
  const unavailable: SelectionNode[] = [];
  const candidates: readonly Subschema[] =
    pathCandidates && pathCandidates.length ? pathCandidates : [subschema];
  const multiCandidate = candidates.length > 1;
  // Resolve the provides selection set for this origin (root lookup or nested subtree).
  const originSelectionSet =
    providesOrigin?.providedSelectionSet ??
    (stitchingInfo && providesOrigin
      ? stitchingInfo.mergedTypes[providesOrigin.parentTypeName]?.providedSelectionsByField?.get(
          subschema,
        )?.[providesOrigin.parentFieldName]
      : undefined);
  // Merge type-conditioned provides (e.g. `... on Book { title }`) for this typeName.
  let effectiveProvided = providedFieldNames;
  if (originSelectionSet) {
    const typed = fieldNamesFromProvidesSelectionSet(originSelectionSet, typeName, gatewaySchema);
    if (typed.size) {
      effectiveProvided = new Set([...(providedFieldNames ?? []), ...typed]);
    }
  }
  const fetchable = (fieldName: string) => {
    const ok = stitchingInfo
      ? fieldFetchableOnSubschema(stitchingInfo, subschema, typeName, fieldName, effectiveProvided)
      : fieldAvailableOnSubschema(subschema, typeName, fieldName, effectiveProvided);
    if (!ok) {
      return false;
    }
    // Progressive override: when this subschema's override handler says the
    // field is not active, treat it as unavailable (entity hop / other owner).
    if (planCtx.context != null && fieldName !== '__typename') {
      const overrideHandler = subschema.merge?.[typeName]?.fields?.[fieldName]?.override;
      if (overrideHandler != null) {
        const info = {
          schema: gatewaySchema,
          parentType: gatewaySchema?.getType(typeName),
          fieldName,
          fieldNodes: [],
          fragments: EMPTY_FRAGMENTS,
          variableValues: {},
          path: { key: fieldName, typename: typeName, prev: undefined },
        } as any;
        if (!handleOverrideByDelegation(info, planCtx.context, overrideHandler)) {
          return false;
        }
      }
    }
    return true;
  };

  const availableNames = new Map<string, number>();
  /** Fields injected as requiredSelectionSet / key deps (not client selections). */
  const depOriginFields = new WeakSet<FieldNode>();
  /**
   * After isolate merges every same-key owner's nested children, drop fields
   * this subschema cannot fetch (e.g. Profile.foreignChild) so the aliased
   * selection stays valid for the outbound root document.
   */
  const refineMergedDepForReturnType = (merged: FieldNode, returnTypeName: string): FieldNode => {
    if (!merged.selectionSet) {
      return merged;
    }
    const nested = partitionSelectionsForSubschema(
      subschema,
      returnTypeName,
      merged.selectionSet,
      fragments,
      planCtx,
      providedFieldNames,
      stitchingInfo,
      gatewaySchema,
      undefined,
      [subschema],
    );
    if (!nested.available.length) {
      return { ...merged, selectionSet: undefined };
    }
    return {
      ...merged,
      selectionSet: ensureTypename(selectionSetOf(nested.available)),
    };
  };
  const refineMergedDepField = (merged: FieldNode): FieldNode => {
    if (!merged.selectionSet) {
      return merged;
    }
    const rawParent = subschema.schema.getType(typeName);
    const rawField =
      rawParent && 'getFields' in rawParent
        ? (rawParent as GraphQLObjectType).getFields()[merged.name.value]
        : undefined;
    if (!rawField) {
      return merged;
    }
    const ret = getNamedType(rawField.type);
    if (!ret || (!isObjectType(ret) && !isAbstractType(ret))) {
      return merged;
    }
    return refineMergedDepForReturnType(merged, ret.name);
  };
  const pushAvailable = (sel: SelectionNode, asDep = false) => {
    if (sel.kind === Kind.FIELD) {
      const key = sel.alias?.value ?? sel.name.value;
      const idx = availableNames.get(key);
      if (idx != null) {
        const prev = available[idx];
        if (prev?.kind === Kind.FIELD) {
          // Same response key / different identity (e.g. required
          // profile(lang:"tr") inserted before client profile(lang:"en")):
          // isolate the earlier field under __mesh_rss_* and keep the new
          // selection as the client-facing key. Merging by response key alone
          // would retain the dependency's args.
          if (stitchingInfo && fieldNodeKey(prev) !== fieldNodeKey(sel)) {
            const occupied = collectOccupiedResponseKeys(available, availableNames);
            const isolated = isolateResolveToDepAgainstSelection(
              stitchingInfo,
              planCtx,
              typeName,
              prev,
              occupied,
              refineMergedDepField,
            );
            available[idx] = sel;
            if (asDep) {
              depOriginFields.add(sel);
            }
            const aliasKey = isolated.alias?.value ?? isolated.name.value;
            availableNames.set(aliasKey, available.length);
            available.push(isolated);
            depOriginFields.add(isolated);
            return;
          }
          // Independently gated leaves (`@include($a)` vs `@include($b)`):
          // wrap each so they coexist as gated scopes (OR). Merging into one
          // field would strip gates and execute when both are false.
          // Drop the plain key from availableNames so a later wrap can land,
          // but collectOccupiedResponseKeys still sees the nested fields so a
          // requiredSelectionSet dep with different args isolates under
          // __mesh_rss_* instead of reclaiming `profile`.
          const prevGates = (prev.directives ?? []).filter(isSkipOrIncludeDirective);
          const selGates = (sel.directives ?? []).filter(isSkipOrIncludeDirective);
          if (
            directivesIdentity(prevGates) !== directivesIdentity(selGates) &&
            (prevGates.length > 0 || selGates.length > 0)
          ) {
            availableNames.delete(key);
            available[idx] = wrapFieldWithSkipIncludeGates(prev, typeName);
            available.push(wrapFieldWithSkipIncludeGates(sel, typeName));
            return;
          }
          // Dep inserted first (author before action): a later client selection
          // that only has exclusive typename stubs must not merge into the dep
          // and retain OnlyA.tag on the client-facing key — isolate the dep.
          if (
            stitchingInfo &&
            !asDep &&
            depOriginFields.has(prev) &&
            expandsTypenameOnlyArms(sel, prev)
          ) {
            const occupied = collectOccupiedResponseKeys(available, availableNames);
            const isolated = isolateResolveToDepAgainstSelection(
              stitchingInfo,
              planCtx,
              typeName,
              prev,
              occupied,
              refineMergedDepField,
            );
            available[idx] = sel;
            const aliasKey = isolated.alias?.value ?? isolated.name.value;
            availableNames.set(aliasKey, available.length);
            available.push(isolated);
            depOriginFields.add(isolated);
            return;
          }
          const merged = mergeFieldNodes(prev, sel);
          available[idx] = merged;
          if (asDep || depOriginFields.has(prev)) {
            depOriginFields.add(merged);
          }
        }
        return;
      }
      // Plain key absent from availableNames, but gated wraps may still claim
      // it (after independently gated leaves were rewritten). Isolate deps with
      // different args; keep a later occurrence with the same field identity
      // but a different gate (`$a`/`$b` wraps must not drop `$c`).
      const wrapOcc = findGatedWrapOccupyingResponseKey(available, key);
      const wrapField = wrapOcc?.field ?? findFieldOccupyingResponseKey(available, key);
      if (wrapField) {
        if (stitchingInfo && fieldNodeKey(wrapField) !== fieldNodeKey(sel)) {
          const occupied = collectOccupiedResponseKeys(available, availableNames);
          const isolated = isolateResolveToDepAgainstSelection(
            stitchingInfo,
            planCtx,
            typeName,
            sel,
            occupied,
            refineMergedDepField,
          );
          const aliasKey = isolated.alias?.value ?? isolated.name.value;
          availableNames.set(aliasKey, available.length);
          available.push(isolated);
          if (asDep) {
            depOriginFields.add(isolated);
          }
          return;
        }
        if (fieldNodeKey(wrapField) === fieldNodeKey(sel)) {
          // Same gate already wrapped: merge children (`{ id }` + `{ lang }`),
          // but not into a narrower type condition than this partition.
          if (mergeFieldIntoMatchingGatedWrap(available, sel, typeName)) {
            return;
          }
          const selGates = (sel.directives ?? []).filter(isSkipOrIncludeDirective);
          if (selGates.length) {
            available.push(wrapFieldWithSkipIncludeGates(sel, typeName));
            return;
          }
          // Ungated occurrence after gated wraps: keep it (and its child
          // selections) so both-false still fetches — OR with an always-on arm.
          availableNames.set(key, available.length);
          available.push(sel);
          if (asDep) {
            depOriginFields.add(sel);
          }
          return;
        }
      }
      availableNames.set(key, available.length);
    }
    available.push(sel);
    if (asDep && sel.kind === Kind.FIELD) {
      depOriginFields.add(sel);
    }
  };

  const visit = (selections: readonly SelectionNode[]) => {
    for (const selection of selections) {
      if (selection.kind === Kind.FIELD) {
        if (!fetchable(selection.name.value)) {
          // Interface/union field missing on the abstract type but present on a
          // concrete (ProductOffering.name on storefronts lives only on
          // ProductDeal). Expand onto that concrete instead of dropping the
          // field and leaving a non-null resolver with null.
          // Only when the field is absent from the abstract type itself.
          // !fetchable can also mean an existing abstract field failed an
          // override or dependency check, and expanding would put a rejected
          // provider back onto a concrete arm.
          const subParent =
            subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
          const abstractHasField =
            subParent != null &&
            'getFields' in subParent &&
            (subParent as GraphQLObjectType).getFields()[selection.name.value] != null;
          const concreteOwnsField =
            gatewaySchema != null &&
            concretesOnSubschema(subschema, typeName, gatewaySchema).some(concrete =>
              fieldAvailableOnSubschema(subschema, concrete.name, selection.name.value),
            );
          if (
            stitchingInfo &&
            gatewaySchema &&
            !abstractHasField &&
            concreteOwnsField &&
            selection.name.value !== '__typename' &&
            (isInterfaceType(subParent) || isUnionType(subParent))
          ) {
            const expanded = expandAbstractSelectionsForSubschema(
              subschema,
              typeName,
              selectionSetOf([selection]),
              fragments,
              planCtx,
              stitchingInfo,
              gatewaySchema,
              effectiveProvided,
              providesOrigin,
            );
            for (const picked of expanded.available) {
              available.push(picked);
            }
            for (const missed of expanded.unavailable) {
              unavailable.push(missed);
            }
            // Do not push the bare abstract field as unavailable: concretes
            // already carry available / unavailable arms. Still fall through
            // to inject interface-level key deps so unavailable arms can hop.
          } else {
            unavailable.push(selection);
          }
          // Gateway-local / foreign field: still pull key deps that *are*
          // fetchable here (Book.author -> authorId) so nested Islands can run.
          // Require the dep on the *raw* subgraph schema so cross-key links
          // that only exist on the gateway view (Product.pid on PRODUCTS)
          // are not injected into outbound queries.
          const deps = planFieldNodesByField(stitchingInfo!, planCtx)?.[typeName]?.[
            selection.name.value
          ];
          if (deps?.length) {
            const rawParent = subschema.schema.getType(typeName);
            const rawFields =
              rawParent && 'getFields' in rawParent
                ? (rawParent as GraphQLObjectType).getFields()
                : undefined;
            for (const dep of deps) {
              if (
                dep.name.value === '__typename' ||
                !fetchable(dep.name.value) ||
                rawFields?.[dep.name.value] == null
              ) {
                continue;
              }
              // Dep FieldNodes can carry nested selections from other
              // subgraphs (ProductList.first -> products{id,pid}). Only keep
              // nested fields this subschema can actually query.
              if (!dep.selectionSet) {
                const responseKey = dep.alias?.value ?? dep.name.value;
                const idx = availableNames.get(responseKey);
                const prev = idx != null ? available[idx] : undefined;
                const occupying =
                  prev?.kind === Kind.FIELD && !prev.selectionSet
                    ? prev
                    : findFieldOccupyingResponseKey(available, responseKey);
                if (
                  stitchingInfo &&
                  occupying != null &&
                  !occupying.selectionSet &&
                  fieldNodeKey(occupying) !== fieldNodeKey(dep)
                ) {
                  const occupied = collectOccupiedResponseKeys(available, availableNames);
                  pushAvailable(
                    isolateResolveToDepAgainstSelection(
                      stitchingInfo,
                      planCtx,
                      typeName,
                      dep,
                      occupied,
                      refineMergedDepField,
                    ),
                    true,
                  );
                } else {
                  pushAvailable(dep, true);
                }
                continue;
              }
              const depField = rawFields[dep.name.value];
              if (!depField) {
                continue;
              }
              const depReturn = getNamedType(depField.type);
              if (!depReturn || (!isObjectType(depReturn) && !isAbstractType(depReturn))) {
                pushAvailable({ ...dep, selectionSet: undefined }, true);
                continue;
              }
              // Required dependency selections stay on this subschema alone —
              // do not refinePathCandidates / multi-candidate prune (would
              // strip exclusive OnlyA.tag to __typename while author still
              // needs the real field).
              const nestedDep = partitionSelectionsForSubschema(
                subschema,
                depReturn.name,
                dep.selectionSet,
                fragments,
                planCtx,
                providedFieldNames,
                stitchingInfo,
                gatewaySchema,
                {
                  parentTypeName: typeName,
                  parentFieldName: dep.name.value,
                },
                [subschema],
              );
              if (nestedDep.available.length) {
                const toPush: FieldNode = {
                  ...dep,
                  selectionSet: ensureTypename(selectionSetOf(nestedDep.available)),
                };
                // Isolate under __mesh_rss_* when args differ, or when merging
                // would expand a client exclusive typename stub (OnlyA { __typename }
                // + dep OnlyA { tag }). Same-identity nests that only add ordinary
                // children (account { num }) still merge so {root.account.num} stays.
                const responseKey = toPush.alias?.value ?? toPush.name.value;
                const idx = availableNames.get(responseKey);
                const prev = idx != null ? available[idx] : undefined;
                const occupying =
                  prev?.kind === Kind.FIELD
                    ? prev
                    : findFieldOccupyingResponseKey(available, responseKey);
                if (
                  stitchingInfo &&
                  occupying != null &&
                  (fieldNodeKey(occupying) !== fieldNodeKey(toPush) ||
                    expandsTypenameOnlyArms(occupying, toPush))
                ) {
                  const occupied = collectOccupiedResponseKeys(available, availableNames);
                  const returnTypeName = depReturn.name;
                  pushAvailable(
                    isolateResolveToDepAgainstSelection(
                      stitchingInfo,
                      planCtx,
                      typeName,
                      toPush,
                      occupied,
                      merged => refineMergedDepForReturnType(merged, returnTypeName),
                    ),
                    true,
                  );
                } else {
                  pushAvailable(toPush, true);
                }
              }
            }
          }
          continue;
        }
        if (!selection.selectionSet) {
          pushAvailable(selection);
          continue;
        }
        // Recurse into nested selections so union/interface fragments for
        // types absent from this subgraph are stripped (Movie on graph A).
        // Prefer the subgraph field type when present (Viewer.book -> Book on A
        // so `... on Song` is rejected); fall back to the gateway schema for
        // @provides fields absent from the subgraph SDL (Product.categories).
        const subParent =
          subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
        const gatewayParent = gatewaySchema?.getType(typeName);
        const subField =
          subParent && 'getFields' in subParent
            ? (subParent as GraphQLObjectType).getFields()[selection.name.value]
            : undefined;
        const gatewayField =
          gatewayParent && 'getFields' in gatewayParent
            ? (gatewayParent as GraphQLObjectType).getFields()[selection.name.value]
            : undefined;
        const nestedReturn = subField
          ? getNamedType(subField.type)
          : gatewayField
            ? getNamedType(gatewayField.type)
            : undefined;
        const nestedTypeName = nestedReturn?.name ?? typeName;
        // Nested @provides coverage: prefer a provides entry registered on this
        // field, else walk into the parent origin's selection under this field
        // (Query.products provides `categories { subCategories {…} }` → Category
        // sees subCategories as provided without an owner hop).
        const directNestedProvided =
          stitchingInfo != null
            ? getProvidedFieldNames(stitchingInfo, typeName, selection.name.value, subschema)
            : undefined;
        // forTypeName scopes which enclosing fragment's subtree to read
        // (`... on Book { publisher { name } }` → Book), not the nested
        // field's return type (Publisher) — that would skip the Book arm.
        const nestedProvidesSs = getNestedProvidesSelectionSet(
          originSelectionSet
            ? {
                parentTypeName: providesOrigin?.parentTypeName ?? typeName,
                parentFieldName: providesOrigin?.parentFieldName ?? selection.name.value,
                providedSelectionSet: originSelectionSet,
              }
            : providesOrigin,
          selection.name.value,
          typeName,
          gatewaySchema,
        );
        const fromNestedOrigin = nestedProvidesSs
          ? fieldNamesFromProvidesSelectionSet(nestedProvidesSs, undefined, gatewaySchema)
          : undefined;
        const nestedProvided = new Set<string>([
          ...(directNestedProvided ?? []),
          ...(fromNestedOrigin ?? []),
        ]);
        const nestedOrigin: ProvidesOrigin | undefined = nestedProvidesSs
          ? {
              parentTypeName: typeName,
              parentFieldName: selection.name.value,
              providedSelectionSet: nestedProvidesSs,
            }
          : stitchingInfo
            ? {
                parentTypeName: typeName,
                parentFieldName: selection.name.value,
              }
            : undefined;
        const nestedCandidates =
          stitchingInfo != null
            ? refinePathCandidates(stitchingInfo, typeName, selection.name.value, candidates)
            : candidates;
        const nested = partitionSelectionsForSubschema(
          subschema,
          nestedTypeName,
          selection.selectionSet,
          fragments,
          planCtx,
          nestedProvided.size ? nestedProvided : undefined,
          stitchingInfo,
          gatewaySchema,
          nestedOrigin,
          nestedCandidates,
        );
        if (nested.available.length) {
          // Nested entities need __typename so later Flatten/entity Fetches
          // can match parents (Hive: book{__typename upc}).
          const nestedSs =
            nestedReturn && (isObjectType(nestedReturn) || isAbstractType(nestedReturn))
              ? ensureTypename(selectionSetOf(nested.available))
              : selectionSetOf(nested.available);
          pushAvailable({
            ...selection,
            selectionSet: nestedSs,
          });
        } else if (nested.unavailable.length) {
          // Field exists here but no nested selection applies (e.g. aMedia
          // with only `... on Movie` on graph A) - keep a stub so the key
          // still appears as {} in the response.
          pushAvailable({
            ...selection,
            selectionSet: selectionSetOf([TYPENAME_FIELD]),
          });
        } else if (
          nestedCandidates.length > 1 &&
          nestedReturn &&
          (isObjectType(nestedReturn) || isAbstractType(nestedReturn))
        ) {
          // Exclusive-only fragments under a multi-candidate shareable path
          // left nothing to fetch or hop; keep a typename stub so the field
          // is not projected away as null.
          pushAvailable({
            ...selection,
            selectionSet: selectionSetOf([TYPENAME_FIELD]),
          });
        }
        // Always surface unavailable nested selections for later entity hops —
        // even when *all* nested selections are foreign (Major stubs with only
        // `... on MajorSuccess` / `... on MajorError`). Requiring
        // `nested.available.length` dropped those hops and left `major: {}`.
        if (nested.unavailable.length) {
          unavailable.push({
            ...selection,
            selectionSet: selectionSetOf(nested.unavailable),
          });
        }
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        const typeCondition = selection.typeCondition?.name.value ?? typeName;
        // Must check the type exists on this subgraph - __typename is always
        // "available" and must not be used as a proxy for type presence.
        const condType =
          subschema.transformedSchema.getType(typeCondition) ??
          subschema.schema.getType(typeCondition);
        const parentType =
          subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
        const gwCond = gatewaySchema?.getType(typeCondition);
        // Gateway-only interface under a subgraph union (Vehicle + `... on Node`
        // when Node is added via stitch typeDefs): expand onto union members
        // that implement the interface on the gateway (Hive QP parity).
        if (
          condType == null &&
          isUnionType(parentType) &&
          isInterfaceType(gwCond) &&
          gatewaySchema != null
        ) {
          const impl = new Set(gatewaySchema.getPossibleTypes(gwCond).map(t => t.name));
          for (const concrete of parentType.getTypes()) {
            if (!isObjectType(concrete) || !impl.has(concrete.name)) {
              continue;
            }
            // Multi-candidate shareable path: exclusive members stay typename-only
            // even when reached via a gateway-only interface condition.
            if (
              multiCandidate &&
              !memberPresentOnAllCandidates(typeName, concrete.name, candidates)
            ) {
              if (typePresentOnSubschema(subschema, concrete.name)) {
                available.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  directives: selection.directives,
                  selectionSet: selectionSetOf([TYPENAME_FIELD]),
                });
              }
              continue;
            }
            const nested = partitionSelectionsForSubschema(
              subschema,
              concrete.name,
              selection.selectionSet,
              fragments,
              planCtx,
              providedFieldNames,
              stitchingInfo,
              gatewaySchema,
              providesOrigin,
              candidates,
            );
            if (nested.available.length) {
              available.push({
                kind: Kind.INLINE_FRAGMENT,
                typeCondition: {
                  kind: Kind.NAMED_TYPE,
                  name: { kind: Kind.NAME, value: concrete.name },
                },
                directives: selection.directives,
                selectionSet: selectionSetOf(nested.available),
              });
            }
            if (nested.unavailable.length) {
              unavailable.push({
                kind: Kind.INLINE_FRAGMENT,
                typeCondition: {
                  kind: Kind.NAMED_TYPE,
                  name: { kind: Kind.NAME, value: concrete.name },
                },
                directives: selection.directives,
                selectionSet: selectionSetOf(nested.unavailable),
              });
            }
          }
          continue;
        }
        let typeOnSubschema = typeCondition === typeName || condType != null;
        // Object parents cannot host fragments on a different object type
        // (book: Book cannot take `... on Song`).
        if (typeOnSubschema && isObjectType(parentType) && typeCondition !== typeName) {
          if (isObjectType(condType) && condType.name !== parentType.name) {
            typeOnSubschema = false;
          } else if (
            isInterfaceType(condType) &&
            !parentType.getInterfaces().some(i => i.name === condType.name)
          ) {
            typeOnSubschema = false;
          } else if (
            isUnionType(condType) &&
            !condType.getTypes().some(t => t.name === parentType.name)
          ) {
            typeOnSubschema = false;
          }
        }
        const gwParent = gatewaySchema?.getType(typeName);
        const parentIsUnion = isUnionType(parentType) || isUnionType(gwParent);
        const ifaceCond = isInterfaceType(condType)
          ? condType
          : isInterfaceType(gwCond)
            ? gwCond
            : null;
        // Multi-candidate shareable path: expand interface conditions onto
        // concrete union members so exclusion is per-member, not per-interface
        // (e.g. Named under Action must still select Common.label).
        if (multiCandidate && parentIsUnion && ifaceCond != null && typeCondition !== typeName) {
          const unionParent = isUnionType(parentType)
            ? parentType
            : isUnionType(gwParent)
              ? gwParent
              : null;
          if (unionParent != null) {
            const implNames = new Set<string>();
            const gwIface =
              gatewaySchema != null ? gatewaySchema.getType(ifaceCond.name) : undefined;
            if (gatewaySchema != null && isInterfaceType(gwIface)) {
              for (const t of gatewaySchema.getPossibleTypes(gwIface)) {
                implNames.add(t.name);
              }
            } else if (isInterfaceType(condType)) {
              for (const t of subschema.transformedSchema.getPossibleTypes(condType)) {
                implNames.add(t.name);
              }
            }
            for (const concrete of unionParent.getTypes()) {
              if (!isObjectType(concrete) || !implNames.has(concrete.name)) {
                continue;
              }
              const exclusive = !memberPresentOnAllCandidates(typeName, concrete.name, candidates);
              const onThis =
                typePresentOnSubschema(subschema, concrete.name) ||
                (isUnionType(parentType) &&
                  parentType.getTypes().some(t => t.name === concrete.name));
              if (exclusive) {
                if (onThis) {
                  available.push({
                    kind: Kind.INLINE_FRAGMENT,
                    typeCondition: {
                      kind: Kind.NAMED_TYPE,
                      name: { kind: Kind.NAME, value: concrete.name },
                    },
                    directives: selection.directives,
                    selectionSet: selectionSetOf([TYPENAME_FIELD]),
                  });
                }
                continue;
              }
              const nested = partitionSelectionsForSubschema(
                subschema,
                concrete.name,
                selection.selectionSet,
                fragments,
                planCtx,
                providedFieldNames,
                stitchingInfo,
                gatewaySchema,
                providesOrigin,
                candidates,
              );
              if (nested.available.length) {
                available.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  directives: selection.directives,
                  selectionSet: selectionSetOf(nested.available),
                });
              }
              if (nested.unavailable.length) {
                unavailable.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  directives: selection.directives,
                  selectionSet: selectionSetOf(nested.unavailable),
                });
              }
            }
            continue;
          }
        }
        // Prefer the gateway union: subgraphs may define partial member lists
        // (A: Other=OnlyA, B: Other=Common) while the gateway merges both.
        const unionCond = isUnionType(gwCond) ? gwCond : isUnionType(condType) ? condType : null;
        // Multi-candidate shareable path: expand nested union conditions onto
        // object members shared with the parent union so nested intersection
        // selections (e.g. Other → Common.tag) are not dropped wholesale.
        if (multiCandidate && parentIsUnion && unionCond != null && typeCondition !== typeName) {
          const unionParent = isUnionType(parentType)
            ? parentType
            : isUnionType(gwParent)
              ? gwParent
              : null;
          if (unionParent != null) {
            const condMembers = new Set(unionCond.getTypes().map(t => t.name));
            for (const concrete of unionParent.getTypes()) {
              if (!isObjectType(concrete) || !condMembers.has(concrete.name)) {
                continue;
              }
              const exclusive = !memberPresentOnAllCandidates(typeName, concrete.name, candidates);
              const onThis = memberPresentUnderParentOnSubschema(
                subschema,
                typeName,
                concrete.name,
              );
              if (exclusive) {
                if (onThis) {
                  available.push({
                    kind: Kind.INLINE_FRAGMENT,
                    typeCondition: {
                      kind: Kind.NAMED_TYPE,
                      name: { kind: Kind.NAME, value: concrete.name },
                    },
                    directives: selection.directives,
                    selectionSet: selectionSetOf([TYPENAME_FIELD]),
                  });
                }
                continue;
              }
              const nested = partitionSelectionsForSubschema(
                subschema,
                concrete.name,
                selection.selectionSet,
                fragments,
                planCtx,
                providedFieldNames,
                stitchingInfo,
                gatewaySchema,
                providesOrigin,
                candidates,
              );
              if (nested.available.length) {
                available.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  directives: selection.directives,
                  selectionSet: selectionSetOf(nested.available),
                });
              }
              if (nested.unavailable.length) {
                unavailable.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  directives: selection.directives,
                  selectionSet: selectionSetOf(nested.unavailable),
                });
              }
            }
            continue;
          }
        }
        // Multi-candidate shareable path: exclusive union members are not
        // guaranteed safe - keep __typename only.
        const exclusiveUnionMember =
          multiCandidate &&
          parentIsUnion &&
          typeCondition !== typeName &&
          ifaceCond == null &&
          unionCond == null &&
          !memberPresentOnAllCandidates(typeName, typeCondition, candidates);
        if (typeOnSubschema) {
          if (exclusiveUnionMember) {
            if (memberPresentUnderParentOnSubschema(subschema, typeName, typeCondition)) {
              available.push({
                ...selection,
                selectionSet: selectionSetOf([TYPENAME_FIELD]),
              });
            }
            continue;
          }
          const nested = partitionSelectionsForSubschema(
            subschema,
            typeCondition,
            selection.selectionSet,
            fragments,
            planCtx,
            // Keep parent provides origin so `... on Book { title }` applies.
            providedFieldNames,
            stitchingInfo,
            gatewaySchema,
            providesOrigin,
            candidates,
          );
          if (nested.available.length) {
            available.push({
              ...selection,
              selectionSet: selectionSetOf(nested.available),
            });
          }
          if (nested.unavailable.length) {
            unavailable.push({
              ...selection,
              selectionSet: selectionSetOf(nested.unavailable),
            });
          }
        } else if (exclusiveUnionMember) {
          // Other candidates may own this member; do not schedule remnant hops.
          continue;
        } else {
          unavailable.push(selection);
        }
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments[selection.name.value];
        if (!fragment) {
          unavailable.push(selection);
          continue;
        }
        const typeCondition = fragment.typeCondition.name.value;
        const condType =
          subschema.transformedSchema.getType(typeCondition) ??
          subschema.schema.getType(typeCondition);
        const parentType =
          subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
        const gwCond = gatewaySchema?.getType(typeCondition);
        // Same gateway-only interface expansion as inline fragments above.
        if (
          condType == null &&
          isUnionType(parentType) &&
          isInterfaceType(gwCond) &&
          gatewaySchema != null
        ) {
          const impl = new Set(gatewaySchema.getPossibleTypes(gwCond).map(t => t.name));
          const spreadDirsGw = skipIncludeDirectives(fragment.directives, selection.directives);
          for (const concrete of parentType.getTypes()) {
            if (!isObjectType(concrete) || !impl.has(concrete.name)) {
              continue;
            }
            // Multi-candidate shareable path: exclusive members stay typename-only
            // even when reached via a gateway-only interface spread.
            if (
              multiCandidate &&
              !memberPresentOnAllCandidates(typeName, concrete.name, candidates)
            ) {
              if (typePresentOnSubschema(subschema, concrete.name)) {
                available.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  directives: spreadDirsGw,
                  selectionSet: selectionSetOf([TYPENAME_FIELD]),
                });
              }
              continue;
            }
            const nested = partitionSelectionsForSubschema(
              subschema,
              concrete.name,
              fragment.selectionSet,
              fragments,
              planCtx,
              providedFieldNames,
              stitchingInfo,
              gatewaySchema,
              providesOrigin,
              candidates,
            );
            if (nested.available.length) {
              available.push({
                kind: Kind.INLINE_FRAGMENT,
                typeCondition: {
                  kind: Kind.NAMED_TYPE,
                  name: { kind: Kind.NAME, value: concrete.name },
                },
                directives: spreadDirsGw,
                selectionSet: selectionSetOf(nested.available),
              });
            }
            if (nested.unavailable.length) {
              unavailable.push({
                kind: Kind.INLINE_FRAGMENT,
                typeCondition: {
                  kind: Kind.NAMED_TYPE,
                  name: { kind: Kind.NAME, value: concrete.name },
                },
                directives: spreadDirsGw,
                selectionSet: selectionSetOf(nested.unavailable),
              });
            }
          }
          continue;
        }
        const gwParentSpread = gatewaySchema?.getType(typeName);
        const parentIsUnionSpread = isUnionType(parentType) || isUnionType(gwParentSpread);
        const ifaceCondSpread = isInterfaceType(condType)
          ? condType
          : isInterfaceType(gwCond)
            ? gwCond
            : null;
        // Only @skip/@include on rewritten inline fragments (spread-only
        // directives are not valid INLINE_FRAGMENT locations).
        const spreadDirs = skipIncludeDirectives(fragment.directives, selection.directives);
        // Multi-candidate shareable path: expand interface spreads onto
        // concrete union members so exclusion is per-member.
        if (
          multiCandidate &&
          parentIsUnionSpread &&
          ifaceCondSpread != null &&
          typeCondition !== typeName
        ) {
          const unionParent = isUnionType(parentType)
            ? parentType
            : isUnionType(gwParentSpread)
              ? gwParentSpread
              : null;
          if (unionParent != null) {
            const implNames = new Set<string>();
            const gwIface =
              gatewaySchema != null ? gatewaySchema.getType(ifaceCondSpread.name) : undefined;
            if (gatewaySchema != null && isInterfaceType(gwIface)) {
              for (const t of gatewaySchema.getPossibleTypes(gwIface)) {
                implNames.add(t.name);
              }
            } else if (isInterfaceType(condType)) {
              for (const t of subschema.transformedSchema.getPossibleTypes(condType)) {
                implNames.add(t.name);
              }
            }
            for (const concrete of unionParent.getTypes()) {
              if (!isObjectType(concrete) || !implNames.has(concrete.name)) {
                continue;
              }
              const exclusive = !memberPresentOnAllCandidates(typeName, concrete.name, candidates);
              const onThis =
                typePresentOnSubschema(subschema, concrete.name) ||
                (isUnionType(parentType) &&
                  parentType.getTypes().some(t => t.name === concrete.name));
              if (exclusive) {
                if (onThis) {
                  available.push({
                    kind: Kind.INLINE_FRAGMENT,
                    typeCondition: {
                      kind: Kind.NAMED_TYPE,
                      name: { kind: Kind.NAME, value: concrete.name },
                    },
                    directives: spreadDirs,
                    selectionSet: selectionSetOf([TYPENAME_FIELD]),
                  });
                }
                continue;
              }
              const nested = partitionSelectionsForSubschema(
                subschema,
                concrete.name,
                fragment.selectionSet,
                fragments,
                planCtx,
                providedFieldNames,
                stitchingInfo,
                gatewaySchema,
                providesOrigin,
                candidates,
              );
              if (nested.available.length) {
                available.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  directives: spreadDirs,
                  selectionSet: selectionSetOf(nested.available),
                });
              }
              if (nested.unavailable.length) {
                unavailable.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  directives: spreadDirs,
                  selectionSet: selectionSetOf(nested.unavailable),
                });
              }
            }
            continue;
          }
        }
        // Prefer the gateway union for condition membership (partial subgraph unions).
        const unionCondSpread = isUnionType(gwCond)
          ? gwCond
          : isUnionType(condType)
            ? condType
            : null;
        // Multi-candidate shareable path: expand nested union spreads onto
        // object members shared with the parent union.
        if (
          multiCandidate &&
          parentIsUnionSpread &&
          unionCondSpread != null &&
          typeCondition !== typeName
        ) {
          const unionParent = isUnionType(parentType)
            ? parentType
            : isUnionType(gwParentSpread)
              ? gwParentSpread
              : null;
          if (unionParent != null) {
            const condMembers = new Set(unionCondSpread.getTypes().map(t => t.name));
            for (const concrete of unionParent.getTypes()) {
              if (!isObjectType(concrete) || !condMembers.has(concrete.name)) {
                continue;
              }
              const exclusive = !memberPresentOnAllCandidates(typeName, concrete.name, candidates);
              const onThis = memberPresentUnderParentOnSubschema(
                subschema,
                typeName,
                concrete.name,
              );
              if (exclusive) {
                if (onThis) {
                  available.push({
                    kind: Kind.INLINE_FRAGMENT,
                    typeCondition: {
                      kind: Kind.NAMED_TYPE,
                      name: { kind: Kind.NAME, value: concrete.name },
                    },
                    directives: spreadDirs,
                    selectionSet: selectionSetOf([TYPENAME_FIELD]),
                  });
                }
                continue;
              }
              const nested = partitionSelectionsForSubschema(
                subschema,
                concrete.name,
                fragment.selectionSet,
                fragments,
                planCtx,
                providedFieldNames,
                stitchingInfo,
                gatewaySchema,
                providesOrigin,
                candidates,
              );
              if (nested.available.length) {
                available.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  directives: spreadDirs,
                  selectionSet: selectionSetOf(nested.available),
                });
              }
              if (nested.unavailable.length) {
                unavailable.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  directives: spreadDirs,
                  selectionSet: selectionSetOf(nested.unavailable),
                });
              }
            }
            continue;
          }
        }
        const exclusiveUnionMemberSpread =
          multiCandidate &&
          parentIsUnionSpread &&
          typeCondition !== typeName &&
          ifaceCondSpread == null &&
          unionCondSpread == null &&
          !memberPresentOnAllCandidates(typeName, typeCondition, candidates);
        if (
          exclusiveUnionMemberSpread &&
          memberPresentUnderParentOnSubschema(subschema, typeName, typeCondition)
        ) {
          available.push({
            kind: Kind.INLINE_FRAGMENT,
            typeCondition: fragment.typeCondition,
            directives: spreadDirs,
            selectionSet: selectionSetOf([TYPENAME_FIELD]),
          });
          continue;
        }
        if (exclusiveUnionMemberSpread) {
          continue;
        }
        const nested = partitionSelectionsForSubschema(
          subschema,
          typeCondition,
          fragment.selectionSet,
          fragments,
          planCtx,
          providedFieldNames,
          stitchingInfo,
          gatewaySchema,
          providesOrigin,
          candidates,
        );
        if (nested.available.length) {
          available.push({
            kind: Kind.INLINE_FRAGMENT,
            typeCondition: fragment.typeCondition,
            directives: spreadDirs,
            selectionSet: selectionSetOf(nested.available),
          });
        }
        if (nested.unavailable.length) {
          unavailable.push({
            kind: Kind.INLINE_FRAGMENT,
            typeCondition: fragment.typeCondition,
            directives: spreadDirs,
            selectionSet: selectionSetOf(nested.unavailable),
          });
        }
      }
    }
  };

  visit(selectionSet.selections);
  return { available, unavailable };
}

/**
 * Nested field names already present under `fieldName` in `available`
 * (optionally scoped to a concrete inline fragment). Used to strip
 * @provides-covered leaves from unavailable remnants so owner hops fetch
 * keys only.
 */
/**
 * Restrict `available` to unconditional fields plus arms for `concreteName`.
 * Sibling concretes (Book vs Magazine) must not contribute coverage when
 * stripping a remnant for the other arm.
 */
function availableSelectionsForConcrete(
  available: readonly SelectionNode[],
  concreteName: string | undefined,
): SelectionNode[] {
  if (concreteName == null) {
    return [...available];
  }
  const out: SelectionNode[] = [];
  for (const a of available) {
    if (a.kind === Kind.FIELD) {
      out.push(a);
      continue;
    }
    if (a.kind !== Kind.INLINE_FRAGMENT) {
      continue;
    }
    const on = a.typeCondition?.name.value;
    if (on == null) {
      out.push(a);
    } else if (on === concreteName) {
      out.push(...a.selectionSet.selections);
    }
  }
  return out;
}

/** Collect nested selections under `fieldName` across available siblings. */
function selectionsUnderFieldName(
  available: readonly SelectionNode[],
  fieldName: string,
): SelectionNode[] {
  const out: SelectionNode[] = [];
  for (const a of available) {
    if (a.kind === Kind.FIELD && a.name.value === fieldName && a.selectionSet) {
      out.push(...a.selectionSet.selections);
    } else if (a.kind === Kind.INLINE_FRAGMENT) {
      for (const f of a.selectionSet.selections) {
        if (f.kind === Kind.FIELD && f.name.value === fieldName && f.selectionSet) {
          out.push(...f.selectionSet.selections);
        }
      }
    }
  }
  return out;
}

/**
 * Strip remnant fields already covered by available / @provides, recursively.
 * A composite name present in available (`edges { node { source { upc } } }`)
 * must not drop a remnant with deeper uncovered leaves
 * (`edges { node { source { author { name } } } }`).
 */
function stripCoveredRemnantField(
  field: FieldNode,
  availableAtLevel: readonly SelectionNode[],
  providedLeaves: ReadonlySet<string>,
  providedSelectionSet: SelectionSetNode | undefined,
  forTypeName: string | undefined,
  schema: GraphQLSchema | undefined,
): FieldNode | null {
  if (field.name.value === '__typename') {
    return field;
  }
  if (!field.selectionSet) {
    if (providedLeaves.has(field.name.value)) {
      return null;
    }
    // Leaf covered when available has the same field name at this level
    // (with or without a selection set).
    for (const a of availableAtLevel) {
      if (a.kind === Kind.FIELD && a.name.value === field.name.value) {
        return null;
      }
      if (a.kind === Kind.INLINE_FRAGMENT) {
        for (const f of a.selectionSet.selections) {
          if (f.kind === Kind.FIELD && f.name.value === field.name.value) {
            return null;
          }
        }
      }
    }
    return field;
  }
  const availableUnder = selectionsUnderFieldName(availableAtLevel, field.name.value);
  const childProvidesSs = getNestedProvidesSelectionSet(
    providedSelectionSet
      ? {
          parentTypeName: forTypeName ?? '',
          parentFieldName: field.name.value,
          providedSelectionSet,
        }
      : undefined,
    field.name.value,
    forTypeName,
    schema,
  );
  const childProvided = childProvidesSs
    ? fieldNamesFromProvidesSelectionSet(childProvidesSs, forTypeName, schema)
    : new Set<string>();
  const remaining: SelectionNode[] = [];
  for (const nested of field.selectionSet.selections) {
    if (nested.kind === Kind.INLINE_FRAGMENT || nested.kind === Kind.FRAGMENT_SPREAD) {
      remaining.push(nested);
      continue;
    }
    if (nested.kind !== Kind.FIELD) {
      continue;
    }
    const stripped = stripCoveredRemnantField(
      nested,
      availableUnder,
      childProvided,
      childProvidesSs,
      forTypeName,
      schema,
    );
    if (stripped) {
      remaining.push(stripped);
    }
  }
  if (!remaining.some(n => n.kind !== Kind.FIELD || n.name.value !== '__typename')) {
    return null;
  }
  return { ...field, selectionSet: selectionSetOf(remaining) };
}

/** Identity for `@skip`/`@include` — directive name + `if` arg (var or literal). */
function skipIncludeGateKey(d: DirectiveNode): string {
  const arg = d.arguments?.find(a => a.name.value === 'if');
  if (arg?.value.kind === Kind.VARIABLE) {
    return `${d.name.value}:$${arg.value.name.value}`;
  }
  if (arg?.value.kind === Kind.BOOLEAN) {
    return `${d.name.value}:${arg.value.value}`;
  }
  return d.name.value;
}

/**
 * Copy parent `@skip`/`@include` onto expanded fields so fragment-spread
 * conditions survive flatten (`...Name @include(if: $a)` → `name @include(if: $a)`).
 * Needed for absorb/selectionIdentity — bare `name` would wrongly collapse `$a`/`$b`.
 *
 * Fragment + field gates both apply (AND). Same directive name with different
 * variables (e.g. `... @include(if:$outer) { badge @include(if:$inner) }`) must
 * both survive — GraphQL forbids repeating `@include` on one node, so callers
 * that emit subgraph documents must nest extras via
 * {@link fieldToSelectionNestingSkipInclude}.
 */
export function stampSkipIncludeOntoFields(
  fields: FieldNode[],
  directives: readonly DirectiveNode[] | undefined,
): FieldNode[] {
  const gates = (directives ?? []).filter(
    d => d.name.value === 'skip' || d.name.value === 'include',
  );
  if (!gates.length) {
    return fields;
  }
  return fields.map(f => {
    const existing = f.directives ?? [];
    const existingKeys = new Set(
      existing
        .filter(d => d.name.value === 'skip' || d.name.value === 'include')
        .map(skipIncludeGateKey),
    );
    const extra = gates.filter(g => !existingKeys.has(skipIncludeGateKey(g)));
    if (!extra.length) {
      return f;
    }
    return { ...f, directives: [...existing, ...extra] };
  });
}

/** Build `@include`/`@skip` AST from a single runIf AND-group. */
function directivesFromRunIfClauses(clauses: readonly StitchRunIfClause[]): DirectiveNode[] {
  return clauses.map(c => ({
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: c.equals ? 'include' : 'skip' },
    arguments: [
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'if' },
        value: { kind: Kind.VARIABLE, name: { kind: Kind.NAME, value: c.variable } },
      },
    ],
  }));
}

/**
 * Wrap selections in nested inline fragments (one gate per location) so an
 * occurrence's `@include`/`@skip` stays on its subfields after Island/root merge.
 */
function wrapSelectionsWithGateDirectives(
  selections: readonly SelectionNode[],
  dirs: readonly DirectiveNode[],
): SelectionSetNode {
  let set = selectionSetOf(selections);
  for (let i = dirs.length - 1; i >= 0; i--) {
    set = {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.INLINE_FRAGMENT,
          directives: [dirs[i]!],
          selectionSet: set,
        },
      ],
    };
  }
  return set;
}

/**
 * Re-attach a single-AND-group Island `runIf` onto nested selections as gated
 * inline fragments before coalesce merge (keeps OR on the Island for the
 * shared resolver call).
 */
function fieldNodeWithOccurrenceRunIfGates(
  island: Extract<StitchPlanNode, { kind: 'Island' }>,
): FieldNode {
  const fn = island.fieldNode;
  const runIf = island.runIf;
  if (!fn.selectionSet || !runIf?.length || runIf.length !== 1) {
    return fn;
  }
  const dirs = directivesFromRunIfClauses(runIf[0]!);
  if (!dirs.length) {
    return fn;
  }
  return {
    ...fn,
    selectionSet: wrapSelectionsWithGateDirectives(fn.selectionSet.selections, dirs),
  };
}

/**
 * Root occurrence: strip own skip/include from the field, stamp them onto
 * nested selections so `update { a }` under `$a` and `update { b }` under `$b`
 * keep gated subfields after merge.
 */
function rootOccurrenceForMerge(occ: FieldNode): FieldNode {
  const cleaned = stripOwnSkipIncludeDirectives(occ);
  const gate = skipIncludeGateFromDirectives(occ.directives);
  if ('omit' in gate || !gate.clauses.length || !cleaned.selectionSet) {
    return cleaned;
  }
  const dirs = directivesFromRunIfClauses(gate.clauses);
  if (!dirs.length) {
    return cleaned;
  }
  return {
    ...cleaned,
    selectionSet: wrapSelectionsWithGateDirectives(cleaned.selectionSet.selections, dirs),
  };
}

/**
 * OR of skip/include gates across `originals` that contribute fields in
 * `selectionSet`. Ungated field → always run (`undefined`). Used so foreign
 * entity Fetches after restamp (multi-gate leave ungated) still skip when
 * every gate is false.
 */
function runIfForRestampedForeignFetch(
  selectionSet: SelectionSetNode,
  originals: readonly FieldNode[],
): StitchRunIf | undefined {
  const byKey = new Map<string, FieldNode[]>();
  for (const f of originals) {
    const k = f.alias?.value ?? f.name.value;
    const list = byKey.get(k);
    if (list) {
      list.push(f);
    } else {
      byKey.set(k, [f]);
    }
  }
  let fetchDnf: StitchRunIf | undefined;
  let sawGated = false;
  for (const sel of selectionSet.selections) {
    if (sel.kind !== Kind.FIELD || sel.name.value === '__typename') {
      continue;
    }
    const k = sel.alias?.value ?? sel.name.value;
    const origs = byKey.get(k);
    if (!origs?.length) {
      // Selection without gated originals — must always fetch.
      return undefined;
    }
    let fieldDnf: StitchRunIf | undefined;
    let any = false;
    for (const o of origs) {
      const gate = skipIncludeGateFromDirectives(o.directives);
      if ('omit' in gate) {
        continue;
      }
      if (!gate.clauses.length) {
        return undefined;
      }
      const group: StitchRunIf = [gate.clauses];
      fieldDnf = !any ? group : orRunIf(fieldDnf, group);
      any = true;
    }
    if (!any) {
      continue;
    }
    fetchDnf = !sawGated ? fieldDnf : orRunIf(fetchDnf, fieldDnf);
    sawGated = true;
  }
  return sawGated ? fetchDnf : undefined;
}

/**
 * GraphQL forbids repeating `@skip`/`@include` on one location. When planning
 * stamped multiple same-name gates onto a field, rewrite into nested inline
 * fragments (outer AND) before placing the field in a subgraph selection set.
 */
function fieldToSelectionNestingSkipInclude(field: FieldNode): SelectionNode {
  const dirs = field.directives ?? [];
  const otherDirs = dirs.filter(d => d.name.value !== 'skip' && d.name.value !== 'include');
  const includes = dirs.filter(d => d.name.value === 'include');
  const skips = dirs.filter(d => d.name.value === 'skip');
  if (includes.length <= 1 && skips.length <= 1) {
    return field;
  }
  // Innermost field keeps its own first include/skip; parents (appended by
  // stampSkipIncludeOntoFields) wrap as outer inline-fragment scopes.
  const onField: DirectiveNode[] = [...otherDirs];
  if (includes.length) {
    onField.push(includes[0]!);
  }
  if (skips.length) {
    onField.push(skips[0]!);
  }
  let sel: SelectionNode = {
    ...field,
    directives: onField.length ? onField : undefined,
  };
  for (const g of [...includes.slice(1), ...skips.slice(1)]) {
    sel = {
      kind: Kind.INLINE_FRAGMENT,
      directives: [g],
      selectionSet: {
        kind: Kind.SELECTION_SET,
        selections: [sel],
      },
    };
  }
  return sel;
}

/** Re-apply original field `@skip`/`@include` onto a DPB/collectSubFields result. */
function restampSkipIncludeFromOriginals(
  selectionSet: SelectionSetNode,
  originals: FieldNode[],
): SelectionSetNode {
  // Multiple originals per response key (badge @include($a) + badge @include($b)):
  // GraphQL AND of directives on one field cannot express OR across occurrences.
  // Leave the field ungated here — hop/Island runIf carries the OR.
  const byKey = new Map<string, FieldNode[]>();
  for (const f of originals) {
    const k = f.alias?.value ?? f.name.value;
    const list = byKey.get(k);
    if (list) {
      list.push(f);
    } else {
      byKey.set(k, [f]);
    }
  }
  let changed = false;
  const selections = selectionSet.selections.map(sel => {
    if (sel.kind !== Kind.FIELD) {
      return sel;
    }
    const origs = byKey.get(sel.alias?.value ?? sel.name.value);
    if (!origs?.length) {
      return sel;
    }
    const gateIds = new Set(
      origs.map(o =>
        directivesIdentity(
          (o.directives ?? []).filter(d => d.name.value === 'skip' || d.name.value === 'include'),
        ),
      ),
    );
    if (gateIds.size > 1) {
      return sel;
    }
    const orig = origs[0]!;
    const gates = (orig.directives ?? []).filter(
      d => d.name.value === 'skip' || d.name.value === 'include',
    );
    if (!gates.length) {
      return sel;
    }
    const existingKeys = new Set(
      (sel.directives ?? [])
        .filter(d => d.name.value === 'skip' || d.name.value === 'include')
        .map(skipIncludeGateKey),
    );
    const extra = gates.filter(g => !existingKeys.has(skipIncludeGateKey(g)));
    if (!extra.length) {
      return sel;
    }
    changed = true;
    return { ...sel, directives: [...(sel.directives ?? []), ...extra] };
  });
  return changed ? { ...selectionSet, selections } : selectionSet;
}

function flattenToFieldNodes(
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
): FieldNode[] {
  const fieldNodes: FieldNode[] = [];
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      fieldNodes.push(selection);
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      fieldNodes.push(
        ...stampSkipIncludeOntoFields(
          flattenToFieldNodes(selection.selectionSet.selections, fragments),
          selection.directives,
        ),
      );
    } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments[selection.name.value];
      if (fragment) {
        fieldNodes.push(
          ...stampSkipIncludeOntoFields(
            flattenToFieldNodes(fragment.selectionSet.selections, fragments),
            [...(fragment.directives ?? []), ...(selection.directives ?? [])],
          ),
        );
      }
    }
  }
  return fieldNodes;
}

/**
 * Expand merge-key / @requires bridge fields the same way
 * `prepareGatewayDocument` does via `fieldNodesByField` - e.g. requesting
 * `nickname` also pulls `email` so the next entity hop has its key.
 */
/** Argument/value identity without AST `loc` (parser locations must not split keys). */
function valueNodeIdentity(value: ValueNode): unknown {
  switch (value.kind) {
    case Kind.VARIABLE:
      return { var: value.name.value };
    case Kind.INT:
    case Kind.FLOAT:
    case Kind.STRING:
    case Kind.BOOLEAN:
    case Kind.ENUM:
      return value.value;
    case Kind.NULL:
      return null;
    case Kind.LIST:
      // List element order is significant — do not sort.
      return value.values.map(valueNodeIdentity);
    case Kind.OBJECT:
      // Input object field order is insignificant — sort by name.
      return Object.fromEntries(
        [...value.fields]
          .sort((a, b) => (a.name.value < b.name.value ? -1 : a.name.value > b.name.value ? 1 : 0))
          .map(f => [f.name.value, valueNodeIdentity(f.value)]),
      );
  }
}

function compareArgName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Stable identity for a field node including alias + arguments (requires keys). */
export function fieldNodeKey(field: FieldNode): string {
  const alias = field.alias?.value;
  const name = field.name.value;
  const args = field.arguments?.length
    ? JSON.stringify(
        [...field.arguments]
          .sort((a, b) => compareArgName(a.name.value, b.name.value))
          .map(a => [a.name.value, valueNodeIdentity(a.value)]),
      )
    : '';
  return `${alias ?? ''}:${name}:${args}`;
}

function expandFieldDependencies(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  planCtx: PlanCtx,
  typeName: string,
  fieldNodes: FieldNode[],
  fragments: Record<string, FragmentDefinitionNode> = EMPTY_FRAGMENTS,
): FieldNode[] {
  ensureResolveToKeyFieldDeps(
    schema,
    stitchingInfo,
    planCtx,
    typeName,
    fieldNodes,
    new Set(),
    fragments,
  );
  const fieldNodesByField = planFieldNodesByField(stitchingInfo, planCtx)?.[typeName];
  if (!fieldNodesByField) {
    return fieldNodes;
  }

  const result: FieldNode[] = [...fieldNodes];
  const seen = new Set(fieldNodes.map(fieldNodeKey));
  const queue = [...fieldNodes];
  const responseKeys = new Set(fieldNodes.map(f => f.alias?.value ?? f.name.value));

  while (queue.length) {
    const field = queue.shift()!;
    const deps = fieldNodesByField[field.name.value];
    if (!deps?.length) {
      continue;
    }
    for (const dep of deps) {
      let toAdd = dep;
      const responseKey = toAdd.alias?.value ?? toAdd.name.value;
      const conflict = result.find(
        f =>
          (f.alias?.value ?? f.name.value) === responseKey &&
          fieldNodeKey(f) !== fieldNodeKey(toAdd),
      );
      // Isolate whenever response keys collide with different field identity —
      // including composite required selections whose args differ from the
      // client field (profile(lang:"tr") vs profile(lang:"en")).
      if (conflict) {
        toAdd = isolateResolveToDepAgainstSelection(
          stitchingInfo,
          planCtx,
          typeName,
          toAdd,
          responseKeys,
        );
      }
      const key = fieldNodeKey(toAdd);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      responseKeys.add(toAdd.alias?.value ?? toAdd.name.value);
      result.push(toAdd);
      queue.push(toAdd);
    }
  }

  return result;
}

function selectionSetFromFieldNodes(fieldNodes: readonly FieldNode[]): SelectionSetNode {
  return selectionSetOf(fieldNodes);
}

/**
 * Merge-key selections (usually `{ id }`) required on the parent before an
 * entity Fetch can build representations.
 */
function mergeKeySelectionsForType(
  mergedTypeInfo: NonNullable<StitchingInfo['mergedTypes'][string]>,
  owner: Subschema,
  typeName: string,
  alreadyCovered: ReadonlySet<string>,
): SelectionNode[] {
  const keys: SelectionNode[] = [];
  const seen = new Set<string>();
  const addFrom = (selectionSet: SelectionSetNode | undefined) => {
    if (!selectionSet) {
      return;
    }
    for (const sel of selectionSet.selections) {
      if (sel.kind !== Kind.FIELD) {
        continue;
      }
      const name = sel.name.value;
      if (
        name === '__typename' ||
        alreadyCovered.has(name) ||
        seen.has(name) ||
        !fieldAvailableOnSubschema(owner, typeName, name)
      ) {
        continue;
      }
      seen.add(name);
      keys.push(sel);
    }
  };
  for (const selectionSet of mergedTypeInfo.selectionSets.values()) {
    addFrom(selectionSet);
  }
  if (mergedTypeInfo.entryPointSelectionSets) {
    for (const sels of mergedTypeInfo.entryPointSelectionSets.values()) {
      for (const selectionSet of sels) {
        addFrom(selectionSet);
      }
    }
  }
  // Federation entities always key on `id` when present on the interface object.
  if (
    !alreadyCovered.has('id') &&
    !seen.has('id') &&
    fieldAvailableOnSubschema(owner, typeName, 'id')
  ) {
    keys.push({
      kind: Kind.FIELD,
      name: { kind: Kind.NAME, value: 'id' },
    });
  }
  return keys;
}

/** True when every field in `selection` is present on `subschema` under type. */
function selectionFullyLocalOnSubschema(
  subschema: Subschema,
  typeName: string,
  selection: SelectionNode,
  fragments: Record<string, FragmentDefinitionNode>,
): boolean {
  if (selection.kind === Kind.FIELD) {
    if (selection.name.value === '__typename') {
      return true;
    }
    if (!fieldAvailableOnSubschema(subschema, typeName, selection.name.value)) {
      return false;
    }
    if (!selection.selectionSet) {
      return true;
    }
    const type =
      subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
    if (!type || !('getFields' in type)) {
      return false;
    }
    const field = (type as GraphQLObjectType).getFields()[selection.name.value];
    if (!field) {
      return false;
    }
    const nestedTypeName = getNamedType(field.type).name;
    return selection.selectionSet.selections.every(sel =>
      selectionFullyLocalOnSubschema(subschema, nestedTypeName, sel, fragments),
    );
  }
  if (selection.kind === Kind.INLINE_FRAGMENT) {
    const cond = selection.typeCondition?.name.value ?? typeName;
    if (
      subschema.transformedSchema.getType(cond) == null &&
      subschema.schema.getType(cond) == null
    ) {
      return false;
    }
    return selection.selectionSet.selections.every(sel =>
      selectionFullyLocalOnSubschema(subschema, cond, sel, fragments),
    );
  }
  if (selection.kind === Kind.FRAGMENT_SPREAD) {
    const fragment = fragments[selection.name.value];
    if (!fragment) {
      return false;
    }
    return selectionFullyLocalOnSubschema(
      subschema,
      fragment.typeCondition.name.value,
      {
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: fragment.typeCondition,
        selectionSet: fragment.selectionSet,
      },
      fragments,
    );
  }
  return false;
}

/**
 * When a nested field is only reachable by re-fetching the parent entity on
 * another subgraph (parent-entity-call), emit that entity Fetch directly.
 */
function planParentEntityNestedHop(
  stitchingInfo: StitchingInfo,
  entityTypeName: string,
  sourceSubschema: Subschema,
  fieldNode: FieldNode,
  flattenPath: Array<string | number>,
  fragments: Record<string, FragmentDefinitionNode>,
): StitchPlanNode | null {
  if (!stitchingInfo.mergedTypes[entityTypeName]) {
    return null;
  }
  for (const target of stitchingInfo.subschemaMap.values()) {
    if (target === sourceSubschema) {
      continue;
    }
    if (
      target.transformedSchema.getType(entityTypeName) == null &&
      target.schema.getType(entityTypeName) == null
    ) {
      continue;
    }
    // Require the full nested path (category.details.products) to be local -
    // typename stubs from partition must not count as a match (B vs C).
    if (!selectionFullyLocalOnSubschema(target, entityTypeName, fieldNode, fragments)) {
      continue;
    }
    return {
      kind: 'Fetch',
      subschema: target,
      entityTypeName,
      selectionSet: ensureTypename(selectionSetOf([fieldNode])),
      flattenPaths: [flattenPath],
    };
  }
  return null;
}

/**
 * Keep only selections fetchable on `subschema`, recursively stripping nested
 * fields the subgraph does not own (e.g. ProductList key `products { id pid }`
 * on PRODUCTS -> `products { id }` - pid lives on LINK).
 */
function filterSelectionTreeForSubschema(
  subschema: Subschema,
  typeName: string,
  selection: SelectionNode,
  stitchingInfo: StitchingInfo,
  gatewaySchema: GraphQLSchema,
  providedFieldNames?: ReadonlySet<string>,
): SelectionNode | null {
  if (selection.kind === Kind.FIELD) {
    if (selection.name.value === '__typename') {
      return selection;
    }
    if (
      !fieldFetchableOnSubschema(
        stitchingInfo,
        subschema,
        typeName,
        selection.name.value,
        providedFieldNames,
      )
    ) {
      return null;
    }
    if (!selection.selectionSet) {
      return selection;
    }
    const parent =
      subschema.transformedSchema.getType(typeName) ??
      subschema.schema.getType(typeName) ??
      gatewaySchema.getType(typeName);
    const field =
      parent && 'getFields' in parent
        ? (parent as GraphQLObjectType).getFields()[selection.name.value]
        : undefined;
    if (!field) {
      return null;
    }
    const nestedTypeName = getNamedType(field.type).name;
    const nested: SelectionNode[] = [];
    for (const sel of selection.selectionSet.selections) {
      const kept = filterSelectionTreeForSubschema(
        subschema,
        nestedTypeName,
        sel,
        stitchingInfo,
        gatewaySchema,
        undefined,
      );
      if (kept) {
        nested.push(kept);
      }
    }
    if (!nested.length) {
      return null;
    }
    return {
      ...selection,
      selectionSet: selectionSetOf(nested),
    };
  }
  if (selection.kind === Kind.INLINE_FRAGMENT) {
    const cond = selection.typeCondition?.name.value ?? typeName;
    if (
      subschema.transformedSchema.getType(cond) == null &&
      subschema.schema.getType(cond) == null
    ) {
      return null;
    }
    const nested: SelectionNode[] = [];
    for (const sel of selection.selectionSet.selections) {
      const kept = filterSelectionTreeForSubschema(
        subschema,
        cond,
        sel,
        stitchingInfo,
        gatewaySchema,
        providedFieldNames,
      );
      if (kept) {
        nested.push(kept);
      }
    }
    if (!nested.length) {
      return null;
    }
    return {
      ...selection,
      selectionSet: selectionSetOf(nested),
    };
  }
  return null;
}

/** Strip bridge selections to fields the Fetch's subschema can actually query. */
function filterBridgesForRootFetch(
  node: StitchPlanNode,
  bridges: readonly SelectionNode[],
  stitchingInfo: StitchingInfo,
  gatewaySchema: GraphQLSchema,
  parentTypeName: string,
): SelectionNode[] {
  if (node.kind !== 'Fetch' || !node.rootField) {
    return [];
  }
  const kept: SelectionNode[] = [];
  for (const bridge of bridges) {
    const filtered = filterSelectionTreeForSubschema(
      node.subschema,
      parentTypeName,
      bridge,
      stitchingInfo,
      gatewaySchema,
    );
    if (filtered) {
      kept.push(filtered);
    }
  }
  return kept;
}

/** Add selections (e.g. requires bridges) into every root Fetch of a plan node. */
function injectSelectionsIntoRootFetches(
  node: StitchPlanNode,
  extra: readonly SelectionNode[],
  /**
   * When set, each Fetch only receives the subset of `extra` valid on its
   * subschema (nested key fields like Product.pid on PRODUCTS are dropped).
   */
  filterCtx?: {
    stitchingInfo: StitchingInfo;
    gatewaySchema: GraphQLSchema;
    parentTypeName: string;
  },
): StitchPlanNode {
  if (node.kind === 'Fetch' && node.rootField) {
    const toInject = filterCtx
      ? filterBridgesForRootFetch(
          node,
          extra,
          filterCtx.stitchingInfo,
          filterCtx.gatewaySchema,
          filterCtx.parentTypeName,
        )
      : extra;
    if (!toInject.length) {
      return node;
    }
    const existing = [...(node.rootField.selectionSet?.selections ?? [])];
    const indexByKey = new Map<string, number>();
    for (let i = 0; i < existing.length; i++) {
      const s = existing[i]!;
      if (s.kind === Kind.FIELD) {
        indexByKey.set(s.alias?.value ?? s.name.value, i);
      }
    }
    let changed = false;
    for (const extraSel of toInject) {
      if (extraSel.kind !== Kind.FIELD) {
        existing.push(extraSel);
        changed = true;
        continue;
      }
      const key = extraSel.alias?.value ?? extraSel.name.value;
      const idx = indexByKey.get(key);
      if (idx != null) {
        const prev = existing[idx] as FieldNode;
        const merged = mergeFieldNodes(prev, extraSel);
        if (merged !== prev) {
          existing[idx] = merged;
          changed = true;
        }
      } else {
        indexByKey.set(key, existing.length);
        existing.push(extraSel);
        changed = true;
      }
    }
    if (!changed) {
      return node;
    }
    const selectionSet = selectionSetOf(existing);
    return {
      ...node,
      selectionSet,
      rootField: { ...node.rootField, selectionSet },
    };
  }
  if (node.kind === 'Parallel' || node.kind === 'Sequence') {
    return {
      ...node,
      nodes: node.nodes.map(n => injectSelectionsIntoRootFetches(n, extra, filterCtx)),
    };
  }
  return node;
}

/**
 * Collect client field nodes that apply to a concrete implementer of an
 * interface/union: shared fields on the abstract type + fields from matching
 * inline fragments / spreads.
 */
function collectFieldsForConcreteType(
  abstractType: GraphQLInterfaceType | GraphQLUnionType,
  concrete: GraphQLObjectType,
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
  schema: GraphQLSchema,
): FieldNode[] {
  const fields: FieldNode[] = [];
  const concreteFields = concrete.getFields();

  const visit = (
    selections: readonly SelectionNode[],
    underConcreteFragment: boolean,
    parentGates: readonly DirectiveNode[] | undefined,
  ) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        const stamped = stampSkipIncludeOntoFields([sel], parentGates)[0]!;
        if (sel.name.value === '__typename') {
          fields.push(stamped);
          continue;
        }
        // Shared interface fields, or fields selected under a matching fragment
        if (
          underConcreteFragment ||
          (isInterfaceType(abstractType) && abstractType.getFields()[sel.name.value] != null)
        ) {
          if (concreteFields[sel.name.value] != null || sel.name.value === '__typename') {
            fields.push(stamped);
          }
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        const cond = sel.typeCondition?.name.value;
        const gates = [...(parentGates ?? []), ...(sel.directives ?? [])];
        if (!cond || cond === concrete.name || cond === abstractType.name) {
          visit(
            sel.selectionSet.selections,
            cond === concrete.name || underConcreteFragment,
            gates,
          );
        } else {
          // Fragment on a sibling interface the concrete also implements
          const t = schema.getType(cond);
          if (isInterfaceType(t) && concrete.getInterfaces().some(i => i.name === cond)) {
            visit(sel.selectionSet.selections, true, gates);
          }
        }
      } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments[sel.name.value];
        if (!fragment) {
          continue;
        }
        const cond = fragment.typeCondition.name.value;
        const gates = [
          ...(parentGates ?? []),
          ...(fragment.directives ?? []),
          ...(sel.directives ?? []),
        ];
        if (cond === concrete.name || cond === abstractType.name) {
          visit(
            fragment.selectionSet.selections,
            cond === concrete.name || underConcreteFragment,
            gates,
          );
        } else {
          // `...NodeFragment` on Node under a Vehicle union: apply when the
          // concrete implements that interface (same as inline `... on Node`).
          const t = schema.getType(cond);
          if (isInterfaceType(t) && concrete.getInterfaces().some(i => i.name === cond)) {
            visit(fragment.selectionSet.selections, true, gates);
          }
        }
      }
    }
  };

  visit(selectionSet.selections, false, undefined);
  return fields;
}

function findSubschemaByName(
  stitchingInfo: StitchingInfo,
  sourceName: string,
): Subschema | undefined {
  for (const sub of stitchingInfo.subschemaMap.values()) {
    if (sub.name === sourceName) {
      return sub;
    }
  }
  return undefined;
}

function isGatewayListField(type: GraphQLOutputType | undefined): boolean {
  if (type == null) {
    return false;
  }
  return isListType(getNullableType(type));
}

function planContinueAfterLocalField(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  field: { type: any },
  fieldNode: FieldNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  childPath: PathSegment[],
  planCtx: PlanCtx,
  incompleteReasons: string[],
  /**
   * Preferred assumed source for merge follow-ups. `@resolveTo` Fetch hops
   * must continue against the targeted subschema (skipTypeMerging: true);
   * Islands keep the first merged target when omitted.
   */
  preferredSource?: Subschema,
  guardScope?: LocalHopGuardScope,
): StitchPlanNode | undefined {
  if (!fieldNode.selectionSet) {
    return undefined;
  }
  const returnType = getNamedType(field.type);
  const nestedFields = flattenToFieldNodes(fieldNode.selectionSet.selections, fragments);
  if (
    (isObjectType(returnType) || isAbstractType(returnType)) &&
    stitchingInfo.mergedTypes[returnType.name]
  ) {
    const merged = stitchingInfo.mergedTypes[returnType.name]!;
    const someSource =
      (preferredSource && merged.targetSubschemas.has(preferredSource)
        ? preferredSource
        : undefined) ?? (merged.targetSubschemas.keys().next().value as Subschema | undefined);
    if (someSource) {
      // Entity hops from flattened fields; nested locals are planned from the
      // original selections below so `... on ProductEvent` guards survive.
      const mergedContinue = planMergedTypeFollowUps(
        schema,
        stitchingInfo,
        returnType.name,
        someSource,
        nestedFields,
        fragments,
        planCtx.planVars,
        childPath,
        planCtx,
        incompleteReasons,
        undefined,
        { omitLocalFields: true },
      );
      const localGuardScope = guardScope ?? { declaredTypeName: returnType.name };
      const guardedLocals = planLocalFieldIslandsFromSelections(
        schema,
        stitchingInfo,
        returnType.name,
        fieldNode.selectionSet.selections,
        fragments,
        variableValues,
        childPath,
        planCtx,
        incompleteReasons,
        { recurseIntoMergedTypes: true },
        localGuardScope,
      );
      const stampedEntity = mergedContinue
        ? stampAncestorTypeGuardsOnLocalHops(mergedContinue, guardScope?.ancestorGuards)
        : undefined;
      const stampedLocals = guardedLocals.length
        ? guardedLocals.map(n => stampAncestorTypeGuardsOnLocalHops(n, guardScope?.ancestorGuards))
        : [];
      if (stampedEntity != null || stampedLocals.length) {
        const combined = mergeOverlappingLocalFieldHops(schema, [
          ...(stampedEntity == null
            ? []
            : stampedEntity.kind === 'Sequence' || stampedEntity.kind === 'Parallel'
              ? stampedEntity.nodes
              : [stampedEntity]),
          ...stampedLocals,
        ]);
        if (combined.length === 1) {
          return combined[0];
        }
        if (combined.length > 1) {
          return { kind: 'Sequence', nodes: combined };
        }
      }
      // Only short-circuit when a continuation was produced. `null` means
      // merge follow-ups had nothing to emit — fall through so abstract
      // returns (Node + `... on Book { gatewayOnly }`) still plan concrete
      // local Islands via the selection-preserving walk below.
    }
  }
  // Non-merged return (Foo.bar -> Bar): still plan nested local Islands
  // (Bar.foo). Skip when merge continue already covered nested locals.
  // Use selection-preserving walk so abstract returns (Node) still find
  // concrete gateway-local fields under type conditions.
  if (isObjectType(returnType) || isInterfaceType(returnType)) {
    const nestedIslands = planLocalFieldIslandsFromSelections(
      schema,
      stitchingInfo,
      returnType.name,
      fieldNode.selectionSet.selections,
      fragments,
      variableValues,
      childPath,
      planCtx,
      incompleteReasons,
      undefined,
      guardScope,
    );
    if (nestedIslands.length === 1) {
      return nestedIslands[0];
    }
    if (nestedIslands.length > 1) {
      return { kind: 'Sequence', nodes: nestedIslands };
    }
  }
  return undefined;
}

/**
 * Isolate `@resolveTo(requiredSelectionSet:)` dependencies that conflict with
 * client-selected fields on the same subscription parent type (for example
 * client `profile(lang: "en")` vs dependency `profile(lang: "tr") { id }`),
 * so event hydration requests an aliased `__mesh_rss_*` field and
 * `planLocalFieldIsland` remaps `{root.profile.*}` onto that alias.
 */
function isolateSubscriptionResolveToDeps(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  planCtx: PlanCtx,
  typeName: string,
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
): void {
  const type = schema.getType(typeName);
  if (!type || (!isObjectType(type) && !isAbstractType(type))) {
    return;
  }
  const fieldsByType = new Map<string, FieldNode[]>();
  const collect = (targetType: string, sels: readonly SelectionNode[]) => {
    for (const sel of sels) {
      if (sel.kind === Kind.FIELD) {
        let list = fieldsByType.get(targetType);
        if (!list) {
          list = [];
          fieldsByType.set(targetType, list);
        }
        list.push(sel);
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        collect(sel.typeCondition?.name.value ?? targetType, sel.selectionSet.selections);
      } else {
        const frag = fragments[sel.name.value];
        if (frag) {
          collect(frag.typeCondition.name.value, frag.selectionSet.selections);
        }
      }
    }
  };
  collect(typeName, selections);

  for (const [targetTypeName, ownFields] of fieldsByType) {
    const targetType = schema.getType(targetTypeName);
    if (!targetType || (!isObjectType(targetType) && !isInterfaceType(targetType))) {
      continue;
    }
    const clientFields: FieldNode[] = [...ownFields];
    for (const [otherName, otherFields] of fieldsByType) {
      if (otherName === targetTypeName) {
        continue;
      }
      const otherType = schema.getType(otherName);
      if (otherType && isAbstractType(otherType) && schema.isSubType(otherType, targetType)) {
        clientFields.push(...otherFields);
      }
    }
    const responseKeys = new Set(clientFields.map(f => f.alias?.value ?? f.name.value));
    const depsByField = planFieldNodesByField(stitchingInfo, planCtx)?.[targetTypeName];
    if (depsByField) {
      for (const clientField of ownFields) {
        if (!isLocalField(stitchingInfo.localFields, targetTypeName, clientField.name.value)) {
          continue;
        }
        const deps = depsByField[clientField.name.value];
        if (!deps?.length) {
          continue;
        }
        for (const dep of [...deps]) {
          const depKey = dep.alias?.value ?? dep.name.value;
          const conflict = clientFields.find(
            f =>
              (f.alias?.value ?? f.name.value) === depKey && fieldNodeKey(f) !== fieldNodeKey(dep),
          );
          if (conflict) {
            const isolated = isolateResolveToDepAgainstSelection(
              stitchingInfo,
              planCtx,
              targetTypeName,
              dep,
              responseKeys,
            );
            responseKeys.add(isolated.alias?.value ?? isolated.name.value);
          }
        }
      }
    }
    const schemaFields = targetType.getFields();
    // Group repeated selections at the same response key (e.g. `details {
    // profile(lang: "en") { bio } }` and `details { trSummary }`) so nested
    // conflict isolation sees every client selection on that child together.
    const nestedByResponseKey = new Map<
      string,
      { typeName: string; selections: SelectionNode[] }
    >();
    for (const clientField of ownFields) {
      if (!clientField.selectionSet) {
        continue;
      }
      const schemaField = schemaFields[clientField.name.value];
      if (!schemaField) {
        continue;
      }
      const rk = clientField.alias?.value ?? clientField.name.value;
      const existing = nestedByResponseKey.get(rk);
      if (existing) {
        existing.selections.push(...clientField.selectionSet.selections);
      } else {
        nestedByResponseKey.set(rk, {
          typeName: getNamedType(schemaField.type).name,
          selections: [...clientField.selectionSet.selections],
        });
      }
    }
    for (const entry of nestedByResponseKey.values()) {
      isolateSubscriptionResolveToDeps(
        schema,
        stitchingInfo,
        planCtx,
        entry.typeName,
        entry.selections,
        fragments,
      );
    }
  }
}

/**
 * Continue after a Subscription event payload. Missing entity fields on the
 * event payload (and nested merged objects) are hydrated at runtime by
 * `hydrateEventPayload` so event leaves win; this continuation holds nested
 * gateway-local hops (`@resolveTo` / `Island`) and their own follow-ups.
 */
function planContinueAfterSubscription(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  field: { type: any },
  fieldNode: FieldNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  childPath: PathSegment[],
  planCtx: PlanCtx,
  incompleteReasons: string[],
): StitchPlanNode | undefined {
  if (!fieldNode.selectionSet) {
    return undefined;
  }
  const returnType = getNamedType(field.type);
  if (isObjectType(returnType) || isAbstractType(returnType)) {
    const nestedIslands = planLocalFieldIslandsFromSelections(
      schema,
      stitchingInfo,
      returnType.name,
      fieldNode.selectionSet.selections,
      fragments,
      variableValues,
      childPath,
      planCtx,
      incompleteReasons,
      { recurseIntoMergedTypes: true },
    );
    if (nestedIslands.length === 1) {
      return nestedIslands[0];
    }
    if (nestedIslands.length > 1) {
      return { kind: 'Parallel', nodes: nestedIslands };
    }
  }
  return undefined;
}

/**
 * Gateway-local field (additionalResolvers / @resolveTo).
 * Prefer a first-class Fetch hop when `@resolveTo` names a subgraph field;
 * `__typename` (encapsulate) stays an Island. Nested locals hang on `continue`.
 */
function planLocalFieldIsland(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  parentTypeName: string,
  fieldNode: FieldNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  flattenPath: PathSegment[],
  planCtx: PlanCtx,
  incompleteReasons: string[],
  guardScope?: LocalHopGuardScope,
): StitchPlanNode {
  const parentType = schema.getType(parentTypeName);
  const field =
    parentType && (isObjectType(parentType) || isInterfaceType(parentType))
      ? parentType.getFields()[fieldNode.name.value]
      : undefined;
  const responseKey = fieldNode.alias?.value ?? fieldNode.name.value;
  const childPath = [...flattenPath, responseKey];
  const hopTypeGuards = resolveHopTypeGuards(schema, parentTypeName, guardScope);
  const childGuardScope = field
    ? descendGuardScope(
        schema,
        guardScope,
        parentTypeName,
        flattenPath.length,
        getNamedType(field.type).name,
      )
    : undefined;

  // Field @skip/@include → hop runIf (AND with any parent fragment stampRunIf).
  // Strip own gates from the stored fieldNode — runIf owns gating (avoids
  // repeating non-repeatable directives when parents were also stamped on).
  const gate = skipIncludeGateFromDirectives(fieldNode.directives);
  if ('omit' in gate) {
    return { kind: 'Parallel', nodes: [] };
  }

  // Root locals (empty flattenPath) must omit flattenPaths so execute uses the
  // root-Island path (original root resolve, mutation abort, scalar leaves).
  // Nested locals keep flattenPaths: [parentPath].
  const islandFlattenPaths = flattenPath.length ? [flattenPath] : undefined;

  const resolveToLocationLabel = `field ${parentTypeName}.${fieldNode.name.value}`;
  const parentForResolveTo =
    parentType && (isObjectType(parentType) || isInterfaceType(parentType))
      ? parentType
      : undefined;
  const resolveToAliasMsgs = resolveToAliasErrorsForTypeField(
    parentForResolveTo,
    fieldNode.name.value,
    resolveToLocationLabel,
  );
  if (resolveToAliasMsgs.length) {
    incompleteReasons.push(...resolveToAliasMsgs);
  }
  // Concrete implementing types often declare the field without repeating
  // `@resolveTo`; fall back to the same field on implemented interfaces.
  const resolveTo = readResolveToConfigForTypeField(
    parentForResolveTo,
    fieldNode.name.value,
    resolveToLocationLabel,
  );
  if (resolveTo && resolveTo.sourceFieldName === '__typename') {
    const continuePlan = field
      ? planContinueAfterLocalField(
          schema,
          stitchingInfo,
          field,
          fieldNode,
          fragments,
          variableValues,
          childPath,
          planCtx,
          incompleteReasons,
          undefined,
          childGuardScope,
        )
      : undefined;
    const island: StitchPlanNode = {
      kind: 'Island',
      parentTypeName,
      ...hopTypeGuards,
      fieldNode: stripOwnSkipIncludeDirectives(fieldNode),
      flattenPaths: islandFlattenPaths,
      // Encapsulate namespace: write sourceTypeName without additionalResolvers.
      resolveToTypename: resolveTo.sourceTypeName,
      continue: continuePlan,
    };
    return gate.clauses.length ? stampRunIf(island, gate.clauses) : island;
  }

  // First-class `@resolveTo`:
  // - Batch (`keysArg` + `keyField`): BatchFetch + resolveToBatch (one packed
  //   keys call). Nested / dotted additionalArgs+sourceArgs flatten to templates.
  //   Parent-scoped `{root…}` extra args stay BatchFetch; execute groups
  //   parents by identical evaluated args so locales do not leak across parents.
  // - Per-parent string templates: Fetch + resolveToWrite via interpolator
  //   (including bare `{root}`, `{info.*}`, brackets, JSON-pointer, nested
  //   object args, `sourceSelectionSet`, and `resultType`).
  if (resolveTo) {
    const subschema = findSubschemaByName(stitchingInfo, resolveTo.sourceName);
    // Prefer transformedSchema: rename transforms expose public names
    // (`writers`) that delegateToSchema remaps to transport (`authors`).
    // Raw schema is only for encapsulate/prefix fallbacks that strip to the
    // original transport field.
    const transformedSchema = subschema?.transformedSchema;
    const rawSchema = subschema?.schema;
    const transformedQuery = transformedSchema?.getQueryType();
    const transformedMutation = transformedSchema?.getMutationType();
    const transformedRoot =
      transformedQuery && resolveTo.sourceTypeName === transformedQuery.name
        ? transformedQuery
        : transformedMutation && resolveTo.sourceTypeName === transformedMutation.name
          ? transformedMutation
          : transformedSchema?.getType(resolveTo.sourceTypeName);
    const queryType = rawSchema?.getQueryType();
    const mutationType = rawSchema?.getMutationType();
    const rawRoot =
      queryType && resolveTo.sourceTypeName === queryType.name
        ? queryType
        : mutationType && resolveTo.sourceTypeName === mutationType.name
          ? mutationType
          : rawSchema?.getType(resolveTo.sourceTypeName);
    let remoteFieldName: string | undefined;
    // Schema that owns remoteFieldName — must match for resolveToBatchSourceSelection
    // abstract wrappers (transformed `writers` vs raw `authors`).
    let remoteFieldSchema: GraphQLSchema | undefined = rawSchema;
    if (
      transformedRoot &&
      transformedSchema &&
      (isObjectType(transformedRoot) || isInterfaceType(transformedRoot)) &&
      transformedRoot.getFields()[resolveTo.sourceFieldName] != null
    ) {
      // Public/transformed name — execute uses delegateToSchema when transforms exist.
      remoteFieldName = resolveTo.sourceFieldName;
      remoteFieldSchema = transformedSchema;
    } else {
      // Prefer the field as it exists on the transport subgraph. Encapsulate
      // stamps `_encapsulated_<name>_<field>` on the gateway (subgraph or group
      // name); the remote still exposes the original field name. Prefix
      // transforms may also leave `Githubsearch` on the public config.
      remoteFieldName = remoteFieldNameForResolveTo(
        rawRoot,
        resolveTo.sourceFieldName,
        resolveTo.sourceName,
        fieldNode.name.value,
      );
    }
    const remoteHasField = remoteFieldName != null;
    if (!subschema || !remoteHasField) {
      incompleteReasons.push(
        !subschema
          ? `@resolveTo source "${resolveTo.sourceName}" not found for ${parentTypeName}.${fieldNode.name.value}`
          : `@resolveTo source field "${resolveTo.sourceFieldName}" not found on ${resolveTo.sourceName}.${resolveTo.sourceTypeName} for ${parentTypeName}.${fieldNode.name.value}`,
      );
    }
    // Operation from the subschema's actual root type (custom names / encapsulate).
    const sourceOperation =
      (transformedMutation && resolveTo.sourceTypeName === transformedMutation.name) ||
      (mutationType && resolveTo.sourceTypeName === mutationType.name)
        ? OperationTypeNode.MUTATION
        : OperationTypeNode.QUERY;

    const configErrors =
      subschema && remoteHasField
        ? validateResolveToConfig(resolveTo, `field ${parentTypeName}.${fieldNode.name.value}`)
        : [];

    const {
      sourceArgsJsonSelection,
      additionalArgsJsonSelection,
      sourceArgsTranslatedFromObject,
      additionalArgsTranslatedFromObject,
      sourceArgsJsonBatch,
      isResolveToBatch,
    } = compileResolveToJsonArgs(resolveTo);

    if (subschema && remoteHasField && !configErrors.length && isResolveToBatch) {
      // Inject valueKeyField into the client subtree first, then wrap under
      // `result` (`{ items { name id } }`, not `{ items { name } id }`), unless
      // `sourceSelectionSet` supplies the full remote selection. Prefer the
      // abstract-result wrapper when schemas are available.
      // JSON resultSelection must go through resolveToSourceSelection so remote
      // source fields (e.g. `name: displayName`) are fetched on BatchFetch hops.
      const sourceSelection =
        resolveTo.sourceSelectionSet || resolveTo.resultSelection
          ? resolveToSourceSelection(
              fieldNode.selectionSet,
              resolveTo.resultSelection ? { ...resolveTo, result: undefined } : resolveTo,
            )
          : resolveToBatchSourceSelection(
              fieldNode.selectionSet,
              resolveTo.result,
              resolveTo.valueKeyField,
              {
                schema,
                sourceSchema: remoteFieldSchema ?? subschema.schema,
                sourceTypeName: resolveTo.sourceTypeName,
                sourceFieldName: remoteFieldName,
                targetTypeName: parentTypeName,
                targetFieldName: fieldNode.name.value,
                resultType: resolveTo.resultType,
              },
            );
      const keysArgTop = resolveTo.keysArg
        ? parseResolveToArgPath(resolveTo.keysArg)![0]!
        : undefined;
      // Flatten then merge so nested leaves under a shared top-level key compose
      // (shallow `{...sourceArgs,...additionalArgs}` would drop sourceArgs leaves).
      const rssRemaps = resolveToRssRemapsForField(planCtx, parentTypeName, fieldNode.name.value);
      const remappedSourceArgsJson = remapJsonSelectionParentRefs(
        sourceArgsJsonSelection,
        rssRemaps,
      );
      const remappedAdditionalArgsJson = remapJsonSelectionParentRefs(
        additionalArgsJsonSelection,
        rssRemaps,
      );
      const objectArgTemplates = remapRootPathsInResolveToTemplates(
        mergeFlattenedResolveToArgTemplates(
          sourceArgsTranslatedFromObject
            ? undefined
            : typeof resolveTo.sourceArgs === 'object'
              ? resolveTo.sourceArgs
              : undefined,
          additionalArgsTranslatedFromObject
            ? undefined
            : typeof resolveTo.additionalArgs === 'object'
              ? resolveTo.additionalArgs
              : undefined,
        ),
        rssRemaps,
      );
      const mergedArgTemplates =
        sourceArgsJsonBatch || additionalArgsJsonSelection || sourceArgsJsonSelection
          ? Object.keys(objectArgTemplates).length
            ? objectArgTemplates
            : undefined
          : objectArgTemplates;
      // Remap keyField head when requiredSelectionSet isolation aliased it
      // (profile.id → __mesh_rss_profile.id after client arg conflict).
      let keyField =
        resolveTo.keyField ??
        (sourceArgsJsonBatch ? joinKeyFieldFromBatchSourceArgs(remappedSourceArgsJson) : undefined);
      if (keyField && SIMPLE_RESOLVE_TO_PARENT_PATH.test(keyField)) {
        const parts = keyField.split('.');
        const head = parts[0]!;
        if (rssRemaps[head]) {
          parts[0] = rssRemaps[head]!;
          keyField = parts.join('.');
        }
      }
      const argNames = new Set<string>();
      if (keysArgTop && !sourceArgsJsonBatch) {
        argNames.add(keysArgTop);
      }
      if (mergedArgTemplates) {
        for (const name of Object.keys(mergedArgTemplates)) {
          argNames.add(parseResolveToArgPath(name)?.[0] ?? name.split('.', 1)[0]!);
        }
      }
      if (sourceArgsJsonBatch && remappedSourceArgsJson) {
        for (const name of subgraphArgNamesFromJsonSelection(remappedSourceArgsJson)) {
          argNames.add(name);
        }
      }
      if (remappedAdditionalArgsJson) {
        for (const name of subgraphArgNamesFromJsonSelection(remappedAdditionalArgsJson)) {
          argNames.add(name);
        }
      }
      const argNodes: ArgumentNode[] = [...argNames].map(argName => ({
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: argName },
        value: { kind: Kind.STRING, value: '' },
      }));
      const sourceFieldNode: FieldNode = {
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: remoteFieldName },
        arguments: argNodes.length ? argNodes : undefined,
        selectionSet: sourceSelection.selections.length ? sourceSelection : undefined,
      };
      // Continue against the @resolveTo source — not the first merged target.
      const continuePlan = field
        ? planContinueAfterLocalField(
            schema,
            stitchingInfo,
            field,
            fieldNode,
            fragments,
            variableValues,
            childPath,
            planCtx,
            incompleteReasons,
            subschema,
            childGuardScope,
          )
        : undefined;
      const batch: StitchPlanNode = {
        kind: 'BatchFetch',
        subschema,
        ...hopTypeGuards,
        aliases: [
          {
            alias: responseKey,
            entityTypeName: parentTypeName,
            selectionSet: sourceSelection,
            flattenPaths: [flattenPath],
          },
        ],
        resolveToBatch: {
          responseKey,
          keyField,
          keysArg: sourceArgsJsonBatch ? undefined : resolveTo.keysArg,
          valueKeyField: resolveTo.valueKeyField,
          listReturnType: isGatewayListField(field?.type),
          resultPath: resolveTo.resultSelection ? undefined : resolveTo.result,
          resultSelection: resolveTo.resultSelection,
          rootField: sourceFieldNode,
          operation: sourceOperation,
          additionalArgTemplates:
            mergedArgTemplates && Object.keys(mergedArgTemplates).length
              ? mergedArgTemplates
              : undefined,
          additionalArgsJsonSelection: remappedAdditionalArgsJson,
          sourceArgsJsonSelection: remappedSourceArgsJson,
          clientFieldNode: fieldNode,
          parentTypeName,
          sourceTypeName: resolveTo.sourceTypeName,
          gatewayReturnTypeName: field ? getNamedType(field.type).name : undefined,
          sourceSelectionSet: resolveTo.sourceSelectionSet,
          resultType: resolveTo.resultType,
        },
        continue: continuePlan,
      };
      return gate.clauses.length ? stampRunIf(batch, gate.clauses) : batch;
    }

    if (subschema && remoteHasField && !configErrors.length && !isResolveToBatch) {
      const rssRemaps = resolveToRssRemapsForField(planCtx, parentTypeName, fieldNode.name.value);
      const sourceArgsJsonFetch = sourceArgsJsonSelection && !sourceArgsJsonBatch;
      const remappedSourceArgsJson = remapJsonSelectionParentRefs(
        sourceArgsJsonFetch ? sourceArgsJsonSelection : undefined,
        rssRemaps,
      );
      const flatTemplates =
        sourceArgsJsonFetch || sourceArgsTranslatedFromObject
          ? undefined
          : remapRootPathsInResolveToTemplates(
              flattenSourceArgTemplates(
                typeof resolveTo.sourceArgs === 'object' ? resolveTo.sourceArgs : undefined,
              ),
              rssRemaps,
            );
      const argNodes: ArgumentNode[] = [];
      const seenArgNames = new Set<string>();
      const registerArgName = (argName: string) => {
        if (seenArgNames.has(argName)) {
          return;
        }
        seenArgNames.add(argName);
        argNodes.push({
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: argName },
          value: { kind: Kind.STRING, value: '' },
        });
      };
      if (flatTemplates) {
        for (const argPath of Object.keys(flatTemplates)) {
          registerArgName(parseResolveToArgPath(argPath)?.[0] ?? argPath.split('.', 1)[0]!);
        }
      }
      if (sourceArgsJsonFetch && remappedSourceArgsJson) {
        for (const argName of subgraphArgNamesFromJsonSelection(remappedSourceArgsJson)) {
          registerArgName(argName);
        }
      }
      const sourceSelection = resolveToSourceSelection(
        fieldNode.selectionSet,
        resolveTo.resultSelection ? { ...resolveTo, result: undefined } : resolveTo,
      );
      const sourceFieldNode: FieldNode = {
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: remoteFieldName },
        arguments: argNodes.length ? argNodes : undefined,
        selectionSet: sourceSelection.selections.length ? sourceSelection : undefined,
      };
      // Continue against the @resolveTo source — not the first merged target.
      const continuePlan = field
        ? planContinueAfterLocalField(
            schema,
            stitchingInfo,
            field,
            fieldNode,
            fragments,
            variableValues,
            childPath,
            planCtx,
            incompleteReasons,
            subschema,
            childGuardScope,
          )
        : undefined;
      // Remapped flat templates drive execute interpolation; argsFromParent
      // still derives join paths from the remapped `{root.*}` strings.
      const remappedSourceArgs: Record<string, ResolveToArgValue> | undefined =
        flatTemplates && Object.keys(flatTemplates).length ? flatTemplates : undefined;
      const fetch: StitchPlanNode = {
        kind: 'Fetch',
        subschema,
        rootField: sourceFieldNode,
        selectionSet: sourceSelection,
        flattenPaths: [flattenPath],
        parentTypeName,
        ...hopTypeGuards,
        resolveToWrite: {
          responseKey,
          argsFromParent: remappedSourceArgs
            ? argsFromParentTemplates(remappedSourceArgs, schema, parentTypeName)
            : argsFromParentFromJsonSelection(remappedSourceArgsJson),
          argsFromFieldArgs: sourceArgsTranslatedFromObject
            ? undefined
            : argsFromFieldArgTemplates(
                typeof resolveTo.sourceArgs === 'object' ? resolveTo.sourceArgs : undefined,
              ),
          sourceArgTemplates: remappedSourceArgs,
          sourceArgsJsonSelection: remappedSourceArgsJson,
          clientFieldNode: fieldNode,
          resultPath: resolveTo.resultSelection ? undefined : resolveTo.result,
          resultSelection: resolveTo.resultSelection,
          sourceSelectionSet: resolveTo.sourceSelectionSet,
          resultType: resolveTo.resultType,
          valueKeyField: resolveTo.valueKeyField,
          operation: sourceOperation,
        },
        continue: continuePlan,
      };
      return gate.clauses.length ? stampRunIf(fetch, gate.clauses) : fetch;
    }
    // resolveTo was present with a resolvable remote field but failed shape
    // validation (partial batch args, unsupported interpolation root, invalid
    // arg path). Surface the specific diagnostics instead of falling back to a
    // resolverless Island.
    if (subschema && remoteHasField) {
      if (configErrors.length) {
        incompleteReasons.push(...configErrors);
      } else {
        incompleteReasons.push(
          `@resolveTo for ${parentTypeName}.${fieldNode.name.value} could not be planned as a Fetch/BatchFetch hop`,
        );
      }
    }
  }

  const continuePlan = field
    ? planContinueAfterLocalField(
        schema,
        stitchingInfo,
        field,
        fieldNode,
        fragments,
        variableValues,
        childPath,
        planCtx,
        incompleteReasons,
        undefined,
        childGuardScope,
      )
    : undefined;
  const island: StitchPlanNode = {
    kind: 'Island',
    parentTypeName,
    ...hopTypeGuards,
    fieldNode: stripOwnSkipIncludeDirectives(fieldNode),
    flattenPaths: islandFlattenPaths,
    continue: continuePlan,
  };
  return gate.clauses.length ? stampRunIf(island, gate.clauses) : island;
}

/**
 * Cross-schema nested Query/Mutation fields (nestedRootTypes): entity merge has
 * no entry points for root types, so planMergedTypeFollowUps returns null.
 * Emit Islands that re-delegate each uncovered root field via the wrap proxy
 * (possiblyNestedProxyingResolver) onto the parent object at `flattenPath`.
 */
function planNestedRootTypeIslands(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  parentTypeName: string,
  fieldNodes: readonly FieldNode[],
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  flattenPath: PathSegment[],
  planCtx: PlanCtx,
  incompleteReasons: string[],
): StitchPlanNode[] {
  const parentType = schema.getType(parentTypeName);
  if (!isObjectType(parentType)) {
    return [];
  }
  const queryType = schema.getQueryType();
  const mutationType = schema.getMutationType();
  if (parentType !== queryType && parentType !== mutationType) {
    return [];
  }
  const islands: StitchPlanNode[] = [];
  for (const fieldNode of mergeFieldNodesByResponseKey(fieldNodes)) {
    if (fieldNode.name.value === '__typename') {
      continue;
    }
    if (!parentType.getFields()[fieldNode.name.value]) {
      continue;
    }
    let continuePlan: StitchPlanNode | undefined;
    if (fieldNode.selectionSet) {
      const field = parentType.getFields()[fieldNode.name.value]!;
      const returnType = getNamedType(field.type);
      const responseKey = fieldNode.alias?.value ?? fieldNode.name.value;
      const childPath = [...flattenPath, responseKey];
      const nestedFields = flattenToFieldNodes(fieldNode.selectionSet.selections, fragments);
      if (isObjectType(returnType) && (returnType === queryType || returnType === mutationType)) {
        // Nested root again (schema2Query { schema1Boolean }): recurse so
        // cross-schema leaves under the nested root also get Islands.
        const nested = planNestedRootTypeIslands(
          schema,
          stitchingInfo,
          returnType.name,
          nestedFields,
          fragments,
          variableValues,
          childPath,
          planCtx,
          incompleteReasons,
        );
        if (nested.length === 1) {
          continuePlan = nested[0];
        } else if (nested.length > 1) {
          continuePlan = { kind: 'Sequence', nodes: nested };
        }
      } else if (
        (isObjectType(returnType) || isAbstractType(returnType)) &&
        stitchingInfo.mergedTypes[returnType.name]
      ) {
        const merged = stitchingInfo.mergedTypes[returnType.name]!;
        const someSource = merged.targetSubschemas.keys().next().value as Subschema | undefined;
        if (someSource) {
          continuePlan =
            planMergedTypeFollowUps(
              schema,
              stitchingInfo,
              returnType.name,
              someSource,
              nestedFields,
              fragments,
              planCtx.planVars,
              childPath,
              planCtx,
              incompleteReasons,
            ) ?? undefined;
        }
      }
      if (!continuePlan && (isObjectType(returnType) || isInterfaceType(returnType))) {
        const localIslands = planLocalFieldIslandsFromSelections(
          schema,
          stitchingInfo,
          returnType.name,
          fieldNode.selectionSet.selections,
          fragments,
          variableValues,
          childPath,
          planCtx,
          incompleteReasons,
        );
        if (localIslands.length === 1) {
          continuePlan = localIslands[0];
        } else if (localIslands.length > 1) {
          continuePlan = { kind: 'Sequence', nodes: localIslands };
        }
      }
    }
    islands.push({
      kind: 'Island',
      parentTypeName,
      fieldNode,
      flattenPaths: [flattenPath],
      continue: continuePlan,
    });
  }
  return islands;
}

/**
 * Like `planLocalFieldIslands`, but walks original selections so inline /
 * named fragment type conditions are preserved. Needed when a local Island
 * returns an abstract type (e.g. Query.node → Node) and gateway-local link
 * fields live on concrete implementors (`Properties_Property.bookings`).
 * `flattenToFieldNodes` drops those conditions and planning against the
 * interface/union never sees the concrete locals.
 */
/**
 * `@skip`/`@include` clauses from fragment/field directives → Island `runIf`.
 */
function skipIncludeGateFromDirectives(
  directives: readonly DirectiveNode[] | undefined,
): { omit: true } | { clauses: StitchRunIfClause[] } {
  if (isUnconditionallyOmittedByDirectives(directives)) {
    return { omit: true };
  }
  const clauses: StitchRunIfClause[] = [];
  for (const dir of directives ?? []) {
    if (dir.name.value !== 'skip' && dir.name.value !== 'include') {
      continue;
    }
    const arg = dir.arguments?.find(a => a.name.value === 'if');
    if (arg?.value.kind !== Kind.VARIABLE) {
      continue;
    }
    clauses.push({
      variable: arg.value.name.value,
      equals: dir.name.value === 'include',
    });
  }
  return { clauses };
}

function isUnconditionallyOmittedByDirectives(
  directives: readonly DirectiveNode[] | undefined,
): boolean {
  for (const dir of directives ?? []) {
    const arg = dir.arguments?.find(a => a.name.value === 'if');
    if (!arg || arg.value.kind !== Kind.BOOLEAN) {
      continue;
    }
    if (dir.name.value === 'skip' && arg.value.value === true) {
      return true;
    }
    if (dir.name.value === 'include' && arg.value.value === false) {
      return true;
    }
  }
  return false;
}

/**
 * Contract key for overlapping local hops (no parent type). Compatible
 * Island / resolveToWrite Fetches that can share a runtime parent are merged
 * so execute does not overwrite and drop subfields (`Node.author` +
 * `Book.author`). Incompatible parent types under the same contract stay
 * separate (see `parentTypeNamesCanShareRuntimeParent`).
 *
 * Includes `sourceArgTemplates` so different literal/context templates do not
 * collapse via `mergeLocalFieldHops` (coalesceFetchKey runs later and cannot
 * recover a discarded template map).
 *
 * @internal Exported for resolveToWrite merge-identity regressions.
 */
export function localFieldHopContractKey(node: StitchPlanNode): string | null {
  if (node.kind === 'Island') {
    return `Island:${node.fieldNode.alias?.value ?? node.fieldNode.name.value}:${islandFlattenPaths(
      node,
    )
      .map(p => p.join('\0'))
      .join('/')}${typeGuardsKey(node.parentTypeGuard, node.ancestorTypeGuards)}`;
  }
  if (node.kind === 'Fetch' && node.resolveToWrite) {
    const rtw = node.resolveToWrite;
    // Include delegated root field so Book.author→bookAuthor and
    // Node.author→nodeAuthor never share a contract key (merge would keep
    // only the first source field and mis-route Magazine via widened Node).
    const rootFieldName = node.rootField?.alias?.value ?? node.rootField?.name.value ?? '';
    return `FetchRtw:${rtw.responseKey}:${(node.flattenPaths ?? [])
      .map(p => p.join('\0'))
      .join(
        '/',
      )}:${node.subschema.name ?? ''}:${rootFieldName}:${rtw.resultPath ?? ''}:${rtw.operation ?? ''}:${JSON.stringify(
      rtw.argsFromParent ?? null,
    )}:${JSON.stringify(rtw.argsFromFieldArgs ?? null)}:${JSON.stringify(
      rtw.sourceArgTemplates ?? null,
    )}:${rtw.sourceArgsJsonSelection ?? ''}:${rtw.resultSelection ?? ''}${typeGuardsKey(
      node.parentTypeGuard,
      node.ancestorTypeGuards,
    )}`;
  }
  if (node.kind === 'BatchFetch' && node.resolveToBatch) {
    const rtb = node.resolveToBatch;
    const flatten = node.aliases.flatMap(a => a.flattenPaths);
    return `BatchRtb:${rtb.parentTypeName ?? ''}.${rtb.responseKey}:${flatten
      .map(p => p.join('\0'))
      .join('/')}:${node.subschema.name ?? ''}:${rtb.keyField}:${rtb.keysArg}:${
      rtb.valueKeyField ?? ''
    }:${rtb.resultPath ?? ''}:${rtb.operation ?? ''}:${JSON.stringify(
      rtb.additionalArgTemplates ?? null,
    )}:${rtb.sourceArgsJsonSelection ?? ''}:${rtb.additionalArgsJsonSelection ?? ''}:${
      rtb.resultSelection ?? ''
    }${typeGuardsKey(node.parentTypeGuard, node.ancestorTypeGuards)}`;
  }
  return null;
}

function localFieldHopParentTypeName(node: StitchPlanNode): string | undefined {
  if (node.kind === 'Island' || node.kind === 'Fetch') {
    return node.parentTypeName;
  }
  return undefined;
}

/** True when `a` and `b` can describe the same concrete runtime parent object. */
function parentTypeNamesCanShareRuntimeParent(
  schema: GraphQLSchema,
  a: string | undefined,
  b: string | undefined,
): boolean {
  if (!a || !b || a === b) {
    return true;
  }
  const ta = schema.getType(a);
  const tb = schema.getType(b);
  if (!ta || !tb) {
    return false;
  }
  // Object implements interface / is a union member of the abstract.
  if (isObjectType(ta) && isAbstractType(tb)) {
    return schema.isSubType(tb, ta);
  }
  if (isAbstractType(ta) && isObjectType(tb)) {
    return schema.isSubType(ta, tb);
  }
  // Partially overlapping interfaces (Alpha∩Beta = Shared) must stay separate:
  // merging into one hop that keeps only the first interface's
  // parentTypeName would skip parents that only implement the dropped interface.
  // Union↔union / union↔interface: keep separate (no full subtype coverage).
  if (isInterfaceType(ta) && isInterfaceType(tb)) {
    return schema.isSubType(ta, tb) || schema.isSubType(tb, ta);
  }
  return false;
}

/**
 * Prefer the more general parent type when merging overlapping hops so
 * concrete parents still match (e.g. keep `Node` over `Book`).
 */
function preferParentTypeName(
  schema: GraphQLSchema,
  a: string | undefined,
  b: string | undefined,
): string | undefined {
  if (!a) {
    return b;
  }
  if (!b || a === b) {
    return a;
  }
  const ta = schema.getType(a);
  const tb = schema.getType(b);
  if (ta && tb && isAbstractType(ta) && isObjectType(tb) && schema.isSubType(ta, tb)) {
    return a;
  }
  if (ta && tb && isAbstractType(tb) && isObjectType(ta) && schema.isSubType(tb, ta)) {
    return b;
  }
  // Interface↔interface: keep the covering (wider) interface regardless of
  // input order so Narrow-first merges do not drop Base-only parents.
  if (ta && tb && isInterfaceType(ta) && isInterfaceType(tb)) {
    if (schema.isSubType(ta, tb)) {
      return a;
    }
    if (schema.isSubType(tb, ta)) {
      return b;
    }
  }
  return a;
}

function clientFieldWithOccurrenceRunIfGates(
  fetch: Extract<StitchPlanNode, { kind: 'Fetch' }>,
): FieldNode {
  const fn = fetch.resolveToWrite!.clientFieldNode;
  const runIf = fetch.runIf;
  if (!fn.selectionSet || !runIf?.length || runIf.length !== 1) {
    return fn;
  }
  const dirs = directivesFromRunIfClauses(runIf[0]!);
  if (!dirs.length) {
    return fn;
  }
  return {
    ...fn,
    selectionSet: wrapSelectionsWithGateDirectives(fn.selectionSet.selections, dirs),
  };
}

function batchClientWithOccurrenceRunIfGates(
  batch: Extract<StitchPlanNode, { kind: 'BatchFetch' }>,
): FieldNode {
  const fn = batch.resolveToBatch!.clientFieldNode;
  const runIf = batch.runIf;
  if (!fn.selectionSet || !runIf?.length || runIf.length !== 1) {
    return fn;
  }
  const dirs = directivesFromRunIfClauses(runIf[0]!);
  if (!dirs.length) {
    return fn;
  }
  return {
    ...fn,
    selectionSet: wrapSelectionsWithGateDirectives(fn.selectionSet.selections, dirs),
  };
}

/**
 * Union `id` / `completesIds` / external `dependsOn` from overlapping local
 * hops. Continuations that waited on either original id must still resolve
 * after post-flatten coalesce.
 */
function mergeLocalFieldHopScheduleMeta<
  T extends { id?: string; completesIds?: string[]; dependsOn?: string[] },
>(
  hop: T,
  sources: ReadonlyArray<{ id?: string; completesIds?: string[]; dependsOn?: string[] }>,
): T {
  const completesIds = [...new Set(sources.flatMap(hopCompletesIdList))];
  const dependsOn = new Set<string>();
  for (const h of sources) {
    for (const d of h.dependsOn ?? []) {
      dependsOn.add(d);
    }
  }
  for (const id of completesIds) {
    dependsOn.delete(id);
  }
  const hadSchedule = sources.some(
    s => !!s.id || !!s.completesIds?.length || !!s.dependsOn?.length,
  );
  return {
    ...hop,
    id: hop.id ?? completesIds[0],
    completesIds: completesIds.length ? completesIds : hop.completesIds,
    dependsOn: hadSchedule ? [...dependsOn] : hop.dependsOn,
  };
}

/**
 * True when coalescing `a`+`b` would create a dependsOn cycle using the
 * *original* schedules (before mergeLocalFieldHopScheduleMeta strips self
 * completesIds). Includes transitive waits through hops outside the pair.
 */
function localFieldHopMergeWouldCreateDependsOnCycle(
  a: { id?: string; completesIds?: string[]; dependsOn?: string[] },
  b: { id?: string; completesIds?: string[]; dependsOn?: string[] },
  hopByCompletesId?: Map<string, { dependsOn?: string[] }>,
): boolean {
  const aIds = hopCompletesIdList(a);
  const bIds = hopCompletesIdList(b);
  const groupIds = new Set([...aIds, ...bIds]);
  if (!groupIds.size) {
    return false;
  }
  const aDeps = a.dependsOn ?? [];
  const bDeps = b.dependsOn ?? [];
  // Direct: either hop waits on the other's completion id.
  for (const d of aDeps) {
    if (bIds.includes(d)) {
      return true;
    }
  }
  for (const d of bDeps) {
    if (aIds.includes(d)) {
      return true;
    }
  }
  if (!hopByCompletesId?.size) {
    return false;
  }
  // Transitive: outside wait → … → group member (A→X→B when merging A+B).
  const outsideDeps = new Set<string>();
  for (const d of aDeps) {
    if (!groupIds.has(d)) {
      outsideDeps.add(d);
    }
  }
  for (const d of bDeps) {
    if (!groupIds.has(d)) {
      outsideDeps.add(d);
    }
  }
  if (!outsideDeps.size) {
    return false;
  }
  const seen = new Set<string>();
  const stack = [...outsideDeps];
  while (stack.length) {
    const id = stack.pop()!;
    if (groupIds.has(id)) {
      return true;
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const hop = hopByCompletesId.get(id);
    if (!hop) {
      continue;
    }
    for (const d of hop.dependsOn ?? []) {
      stack.push(d);
    }
  }
  return false;
}

/**
 * @internal Exported for post-flatten coalesce schedule-meta regressions.
 */
export function mergeLocalFieldHopsForTest(
  schema: GraphQLSchema,
  existing: StitchPlanNode,
  incoming: StitchPlanNode,
  siblingHops?: ReadonlyArray<StitchPlanNode>,
): StitchPlanNode {
  const hopByCompletesId = siblingHops?.length ? indexHopsByCompletesId(siblingHops) : undefined;
  return mergeLocalFieldHops(schema, existing, incoming, hopByCompletesId);
}

function indexHopsByCompletesId(
  hops: ReadonlyArray<StitchPlanNode>,
): Map<string, { dependsOn?: string[] }> {
  const map = new Map<string, { dependsOn?: string[] }>();
  const visit = (n: StitchPlanNode) => {
    if (n.kind === 'Fetch' || n.kind === 'BatchFetch' || n.kind === 'Island') {
      for (const id of hopCompletesIdList(n)) {
        map.set(id, n);
      }
      if (n.continue) {
        visit(n.continue);
      }
    } else if (n.kind === 'Parallel' || n.kind === 'Sequence') {
      for (const c of n.nodes) {
        visit(c);
      }
    } else if (n.kind === 'Condition') {
      if (n.ifClause) {
        visit(n.ifClause);
      }
      if (n.elseClause) {
        visit(n.elseClause);
      }
    }
  };
  for (const h of hops) {
    visit(h);
  }
  return map;
}

function mergeLocalFieldHops(
  schema: GraphQLSchema,
  existing: StitchPlanNode,
  incoming: StitchPlanNode,
  hopByCompletesId?: Map<string, { dependsOn?: string[] }>,
): StitchPlanNode {
  if (existing.kind === 'Island' && incoming.kind === 'Island') {
    const mergedContinue =
      existing.continue && incoming.continue
        ? ({
            kind: 'Parallel' as const,
            nodes: [existing.continue, incoming.continue],
          } satisfies StitchPlanNode)
        : (existing.continue ?? incoming.continue);
    return mergeLocalFieldHopScheduleMeta(
      {
        ...existing,
        parentTypeName:
          preferParentTypeName(schema, existing.parentTypeName, incoming.parentTypeName) ??
          existing.parentTypeName,
        fieldNode: mergeFieldNodes(
          fieldNodeWithOccurrenceRunIfGates(existing),
          fieldNodeWithOccurrenceRunIfGates(incoming),
        ),
        runIf: orRunIf(existing.runIf, incoming.runIf),
        continue: mergedContinue,
      },
      [existing, incoming],
    );
  }
  if (
    existing.kind === 'Fetch' &&
    incoming.kind === 'Fetch' &&
    existing.resolveToWrite &&
    incoming.resolveToWrite
  ) {
    const mergedClient = mergeFieldNodes(
      clientFieldWithOccurrenceRunIfGates(existing),
      clientFieldWithOccurrenceRunIfGates(incoming),
    );
    const rtw = existing.resolveToWrite;
    // Rebuild with classic options so sourceSelectionSet / resultType /
    // valueKeyField survive overlapping LocalField merges.
    const sourceSelection = resolveToSourceSelection(mergedClient.selectionSet, {
      result: rtw.resultSelection ? undefined : rtw.resultPath,
      resultSelection: rtw.resultSelection,
      sourceSelectionSet: rtw.sourceSelectionSet,
      resultType: rtw.resultType,
      valueKeyField: rtw.valueKeyField,
    });
    const mergedContinue =
      existing.continue && incoming.continue
        ? ({
            kind: 'Parallel' as const,
            nodes: [existing.continue, incoming.continue],
          } satisfies StitchPlanNode)
        : (existing.continue ?? incoming.continue);
    return mergeLocalFieldHopScheduleMeta(
      {
        ...existing,
        parentTypeName:
          preferParentTypeName(schema, existing.parentTypeName, incoming.parentTypeName) ??
          existing.parentTypeName,
        rootField: {
          ...existing.rootField!,
          selectionSet: sourceSelection.selections.length ? sourceSelection : undefined,
        },
        selectionSet: sourceSelection,
        resolveToWrite: {
          ...rtw,
          clientFieldNode: mergedClient,
        },
        runIf: orRunIf(existing.runIf, incoming.runIf),
        continue: mergedContinue,
      },
      [existing, incoming],
    );
  }
  if (
    existing.kind === 'BatchFetch' &&
    incoming.kind === 'BatchFetch' &&
    existing.resolveToBatch &&
    incoming.resolveToBatch
  ) {
    // Check original schedules before mergeLocalFieldHopScheduleMeta strips
    // self completesIds from dependsOn (which would hide A↔B and A→X→B cycles).
    if (localFieldHopMergeWouldCreateDependsOnCycle(existing, incoming, hopByCompletesId)) {
      return existing;
    }
    const mergedClient = mergeFieldNodes(
      batchClientWithOccurrenceRunIfGates(existing),
      batchClientWithOccurrenceRunIfGates(incoming),
    );
    const rtb = existing.resolveToBatch;
    const sourceSelection =
      rtb.sourceSelectionSet || rtb.resultSelection
        ? resolveToSourceSelection(mergedClient.selectionSet, {
            result: rtb.resultSelection ? undefined : rtb.resultPath,
            resultSelection: rtb.resultSelection,
            sourceSelectionSet: rtb.sourceSelectionSet,
            resultType: rtb.resultType,
            valueKeyField: rtb.valueKeyField,
          })
        : resolveToBatchSourceSelection(
            mergedClient.selectionSet,
            rtb.resultPath,
            rtb.valueKeyField,
            {
              schema,
              sourceSchema: resolveToHopSourceSchema(
                existing.subschema,
                rtb.sourceTypeName,
                rtb.rootField.name.value,
              ),
              sourceTypeName: rtb.sourceTypeName,
              sourceFieldName: rtb.rootField.name.value,
              targetTypeName: rtb.parentTypeName,
              targetFieldName: rtb.clientFieldNode?.name.value ?? rtb.responseKey,
              // Only the configured resultType - never infer gatewayReturnTypeName
              // (scalar Book.tag → tags:[String] must not become `... on String`).
              resultType: rtb.resultType,
            },
          );
    const mergedContinue =
      existing.continue && incoming.continue
        ? ({
            kind: 'Parallel' as const,
            nodes: [existing.continue, incoming.continue],
          } satisfies StitchPlanNode)
        : (existing.continue ?? incoming.continue);
    const rootField: FieldNode = {
      ...rtb.rootField,
      selectionSet: sourceSelection.selections.length ? sourceSelection : undefined,
    };
    const merged = mergeLocalFieldHopScheduleMeta(
      {
        ...existing,
        aliases: existing.aliases.map((alias, i) =>
          i === 0
            ? {
                ...alias,
                selectionSet: sourceSelection,
              }
            : alias,
        ),
        resolveToBatch: {
          ...rtb,
          rootField,
          clientFieldNode: mergedClient,
        },
        runIf: orRunIf(existing.runIf, incoming.runIf),
        continue: mergedContinue,
      },
      [existing, incoming],
    );
    return merged;
  }
  return existing;
}

/** Recursively coalesce Parallel siblings that share a local-field contract. */
function coalesceOverlappingParallelHops(
  schema: GraphQLSchema,
  node: StitchPlanNode,
  opts?: { preserveMutationSlots?: boolean },
): StitchPlanNode {
  if (node.kind === 'Parallel') {
    return {
      kind: 'Parallel',
      nodes: mergeOverlappingLocalFieldHops(
        schema,
        node.nodes.map(child => coalesceOverlappingParallelHops(schema, child, opts)),
        opts,
      ),
    };
  }
  if (node.kind === 'Sequence') {
    return {
      kind: 'Sequence',
      nodes: node.nodes.map(child => coalesceOverlappingParallelHops(schema, child, opts)),
    };
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause
        ? coalesceOverlappingParallelHops(schema, node.ifClause, opts)
        : undefined,
      elseClause: node.elseClause
        ? coalesceOverlappingParallelHops(schema, node.elseClause, opts)
        : undefined,
    };
  }
  if (
    (node.kind === 'Fetch' ||
      node.kind === 'BatchFetch' ||
      node.kind === 'Island' ||
      node.kind === 'Subscription') &&
    node.continue
  ) {
    return {
      ...node,
      continue: coalesceOverlappingParallelHops(schema, node.continue, opts),
    };
  }
  return node;
}

function hopHasAssignedScheduleIds(node: StitchPlanNode): boolean {
  return !!(('completesIds' in node && node.completesIds?.length) || ('id' in node && node.id));
}

function mergeOverlappingLocalFieldHops(
  schema: GraphQLSchema,
  nodes: StitchPlanNode[],
  opts?: { preserveMutationSlots?: boolean },
): StitchPlanNode[] {
  if (nodes.length < 2) {
    return nodes;
  }
  // Full sibling graph for transitive BatchFetch coalesce cycle checks.
  const hopByCompletesId = indexHopsByCompletesId(nodes);
  const out: StitchPlanNode[] = [];
  const indicesByKey = new Map<string, number[]>();
  for (const node of nodes) {
    const key = localFieldHopContractKey(node);
    if (!key) {
      out.push(node);
      continue;
    }
    const idxs = indicesByKey.get(key) ?? [];
    let merged = false;
    for (const existingIdx of idxs) {
      const existing = out[existingIdx]!;
      // After dependsOn assignment, mutation slots must stay distinct — merging
      // gates can reorder relative to intervening fields (change/middle/change).
      if (
        opts?.preserveMutationSlots &&
        hopHasAssignedScheduleIds(existing) &&
        hopHasAssignedScheduleIds(node)
      ) {
        continue;
      }
      if (
        parentTypeNamesCanShareRuntimeParent(
          schema,
          localFieldHopParentTypeName(existing),
          localFieldHopParentTypeName(node),
        )
      ) {
        const next = mergeLocalFieldHops(schema, existing, node, hopByCompletesId);
        // Cycle-guarded BatchFetch merge can refuse; keep both slots.
        if (next === existing && hopHasAssignedScheduleIds(node)) {
          continue;
        }
        out[existingIdx] = next;
        // Keep index fresh so later merges see updated dependsOn/completesIds.
        if (next.kind === 'Fetch' || next.kind === 'BatchFetch' || next.kind === 'Island') {
          for (const id of hopCompletesIdList(next)) {
            hopByCompletesId.set(id, next);
          }
        }
        merged = true;
        break;
      }
    }
    if (!merged) {
      indicesByKey.set(key, [...idxs, out.length]);
      out.push(node);
    }
  }
  return out;
}

function planLocalFieldIslandsFromSelections(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  parentTypeName: string,
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  flattenPath: PathSegment[],
  planCtx: PlanCtx,
  incompleteReasons: string[],
  opts?: { recurseIntoMergedTypes?: boolean },
  guardScope?: LocalHopGuardScope,
): StitchPlanNode[] {
  const fieldNodes: FieldNode[] = [];
  const islands: StitchPlanNode[] = [];
  const effectiveScope: LocalHopGuardScope = guardScope ?? { declaredTypeName: parentTypeName };
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      fieldNodes.push(selection);
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      const gate = skipIncludeGateFromDirectives(selection.directives);
      if ('omit' in gate) {
        continue;
      }
      const typeCond = selection.typeCondition?.name.value;
      const cond = typeCond ?? parentTypeName;
      const nextScope = narrowGuardScope(schema, effectiveScope, parentTypeName, typeCond);
      if (nextScope == null) {
        continue;
      }
      let nested = planLocalFieldIslandsFromSelections(
        schema,
        stitchingInfo,
        cond,
        selection.selectionSet.selections,
        fragments,
        variableValues,
        flattenPath,
        planCtx,
        incompleteReasons,
        opts,
        nextScope,
      );
      if (gate.clauses.length) {
        nested = nested.map(n => stampRunIf(n, gate.clauses));
      }
      islands.push(...nested);
    } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const gate = skipIncludeGateFromDirectives(selection.directives);
      if ('omit' in gate) {
        continue;
      }
      const fragment = fragments[selection.name.value];
      if (fragment) {
        const typeCond = fragment.typeCondition.name.value;
        const nextScope = narrowGuardScope(schema, effectiveScope, parentTypeName, typeCond);
        if (nextScope == null) {
          continue;
        }
        let nested = planLocalFieldIslandsFromSelections(
          schema,
          stitchingInfo,
          typeCond,
          fragment.selectionSet.selections,
          fragments,
          variableValues,
          flattenPath,
          planCtx,
          incompleteReasons,
          opts,
          nextScope,
        );
        if (gate.clauses.length) {
          nested = nested.map(n => stampRunIf(n, gate.clauses));
        }
        islands.push(...nested);
      }
    }
  }
  if (fieldNodes.length) {
    islands.push(
      ...planLocalFieldIslands(
        schema,
        stitchingInfo,
        parentTypeName,
        fieldNodes,
        fragments,
        variableValues,
        flattenPath,
        planCtx,
        incompleteReasons,
        opts,
        effectiveScope,
      ),
    );
  }
  return unionAbstractResolveToSelectionsOntoConcrete(
    schema,
    mergeOverlappingLocalFieldHops(schema, islands),
  );
}

/**
 * Different-source abstract/concrete resolveToWrite hops stay separate (Book
 * keeps bookAuthor; Node keeps nodeAuthor). Execute suppresses the abstract
 * hop for concrete parents — so the concrete hop must already carry the union
 * of both selections (Node `author { id }` + Book `author { name }` → Book
 * requests both via bookAuthor). Same-source / same-selection stays a no-op.
 */
function unionAbstractResolveToSelectionsOntoConcrete(
  schema: GraphQLSchema,
  nodes: StitchPlanNode[],
): StitchPlanNode[] {
  type ResolveToFetch = Extract<StitchPlanNode, { kind: 'Fetch' }> & {
    resolveToWrite: NonNullable<Extract<StitchPlanNode, { kind: 'Fetch' }>['resolveToWrite']>;
  };
  const abstracts = nodes.filter((n): n is ResolveToFetch => {
    if (n.kind !== 'Fetch' || !n.resolveToWrite) {
      return false;
    }
    const parent = n.parentTypeName ? schema.getType(n.parentTypeName) : undefined;
    return !!parent && isAbstractType(parent);
  });
  if (!abstracts.length) {
    return nodes;
  }
  const out = nodes.slice();
  for (let ci = 0; ci < out.length; ci++) {
    const concrete = out[ci]!;
    const fetchConcrete =
      concrete.kind === 'Fetch' && concrete.resolveToWrite?.clientFieldNode ? concrete : null;
    const batchConcrete =
      concrete.kind === 'BatchFetch' && concrete.resolveToBatch?.clientFieldNode ? concrete : null;
    if (!fetchConcrete && !batchConcrete) {
      continue;
    }
    const concreteParent = fetchConcrete
      ? fetchConcrete.parentTypeName
      : batchConcrete!.resolveToBatch!.parentTypeName;
    const concreteResponseKey = fetchConcrete
      ? fetchConcrete.resolveToWrite!.responseKey
      : batchConcrete!.resolveToBatch!.responseKey;
    const concreteType = concreteParent ? schema.getType(concreteParent) : undefined;
    if (!concreteType || !isObjectType(concreteType)) {
      continue;
    }
    let absorbed: StitchPlanNode = concrete;
    for (const abstract of abstracts) {
      if (fetchConcrete && abstract === fetchConcrete) {
        continue;
      }
      if (abstract.resolveToWrite.responseKey !== concreteResponseKey) {
        continue;
      }
      const abstractParent = abstract.parentTypeName;
      const abstractType = abstractParent ? schema.getType(abstractParent) : undefined;
      if (!abstractType || !isAbstractType(abstractType)) {
        continue;
      }
      if (!schema.isSubType(abstractType, concreteType)) {
        continue;
      }
      if (!concreteMatchesParentTypeGuard(schema, concreteType, abstract.parentTypeGuard)) {
        continue;
      }
      // Absorb when concrete ancestor guards imply the abstract ones, or when
      // the guards partially overlap (neither implies the other but some
      // runtime parent can match both). Exclusive guards stay separate.
      {
        const concreteAncestorGuards =
          absorbed.kind === 'Fetch' || absorbed.kind === 'BatchFetch'
            ? absorbed.ancestorTypeGuards
            : undefined;
        const implies = ancestorTypeGuardsImpliedBy(
          schema,
          concreteAncestorGuards,
          abstract.ancestorTypeGuards,
        );
        const overlaps =
          !implies &&
          ancestorTypeGuardsCanOverlap(schema, concreteAncestorGuards, abstract.ancestorTypeGuards);
        if (!implies && !overlaps) {
          continue;
        }
      }
      // Same contract already merged; only absorb across different sources.
      const aKey = localFieldHopContractKey(abstract);
      const cKey = localFieldHopContractKey(absorbed);
      if (aKey != null && aKey === cKey) {
        continue;
      }
      if (!abstract.resolveToWrite.clientFieldNode) {
        continue;
      }
      if (absorbed.kind === 'Fetch' && absorbed.resolveToWrite) {
        const mergedClient = mergeFieldNodes(
          clientFieldWithOccurrenceRunIfGates(absorbed),
          clientFieldWithOccurrenceRunIfGates(abstract),
        );
        const resultPath = absorbed.resolveToWrite.resultPath;
        // Always rebuild via resolveToSourceSelection so resultType /
        // sourceSelectionSet / valueKeyField / resultSelection stay intact when
        // absorbing abstract siblings (wrapSelectionUnderResultPath alone drops
        // resultType and dotted/JSON result wrappers).
        const sourceSelection = resolveToSourceSelection(mergedClient.selectionSet, {
          result: absorbed.resolveToWrite.resultSelection ? undefined : resultPath,
          resultSelection: absorbed.resolveToWrite.resultSelection,
          sourceSelectionSet: absorbed.resolveToWrite.sourceSelectionSet,
          resultType: absorbed.resolveToWrite.resultType,
          valueKeyField: absorbed.resolveToWrite.valueKeyField,
        });
        absorbed = {
          ...absorbed,
          rootField: absorbed.rootField
            ? {
                ...absorbed.rootField,
                selectionSet: sourceSelection,
              }
            : absorbed.rootField,
          resolveToWrite: {
            ...absorbed.resolveToWrite,
            clientFieldNode: mergedClient,
          },
        };
        continue;
      }
      if (absorbed.kind === 'BatchFetch' && absorbed.resolveToBatch) {
        const rtb = absorbed.resolveToBatch;
        const mergedClient = mergeFieldNodes(
          batchClientWithOccurrenceRunIfGates(absorbed),
          clientFieldWithOccurrenceRunIfGates(abstract),
        );
        const sourceSelection =
          rtb.sourceSelectionSet || rtb.resultSelection
            ? resolveToSourceSelection(mergedClient.selectionSet, {
                result: rtb.resultSelection ? undefined : rtb.resultPath,
                resultSelection: rtb.resultSelection,
                sourceSelectionSet: rtb.sourceSelectionSet,
                resultType: rtb.resultType,
                valueKeyField: rtb.valueKeyField,
              })
            : resolveToBatchSourceSelection(
                mergedClient.selectionSet,
                rtb.resultPath,
                rtb.valueKeyField,
                {
                  schema,
                  sourceSchema: resolveToHopSourceSchema(
                    absorbed.subschema,
                    rtb.sourceTypeName,
                    rtb.rootField.name.value,
                  ),
                  sourceTypeName: rtb.sourceTypeName,
                  sourceFieldName: rtb.rootField.name.value,
                  targetTypeName: rtb.parentTypeName,
                  targetFieldName: rtb.clientFieldNode?.name.value ?? rtb.responseKey,
                  resultType: rtb.resultType,
                },
              );
        const rootField: FieldNode = {
          ...rtb.rootField,
          selectionSet: sourceSelection.selections.length ? sourceSelection : undefined,
        };
        absorbed = {
          ...absorbed,
          aliases: absorbed.aliases.map((alias, i) =>
            i === 0 ? { ...alias, selectionSet: sourceSelection } : alias,
          ),
          resolveToBatch: {
            ...rtb,
            clientFieldNode: mergedClient,
            rootField,
          },
        };
      }
    }
    if (absorbed !== concrete) {
      out[ci] = absorbed;
    }
  }
  return out;
}

/**
 * Emit Islands for gateway-local fields among `fieldNodes` on `parentTypeName`.
 * Used for nested `@resolveTo` / additionalResolvers under a Fetch path.
 */
function planLocalFieldIslands(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  parentTypeName: string,
  fieldNodes: readonly FieldNode[],
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  flattenPath: PathSegment[],
  planCtx: PlanCtx,
  incompleteReasons: string[],
  opts?: { recurseIntoMergedTypes?: boolean },
  guardScope?: LocalHopGuardScope,
): StitchPlanNode[] {
  const islands: StitchPlanNode[] = [];
  const parentType = schema.getType(parentTypeName);
  // Overlapping fragments yield multiple FieldNodes for the same response key;
  // merge before emitting Islands so delegateToSchema sees the full selection.
  for (const fieldNode of mergeFieldNodesByResponseKey(fieldNodes)) {
    if (fieldNode.name.value === '__typename') {
      continue;
    }
    if (isLocalField(stitchingInfo.localFields, parentTypeName, fieldNode.name.value)) {
      islands.push(
        planLocalFieldIsland(
          schema,
          stitchingInfo,
          parentTypeName,
          fieldNode,
          fragments,
          variableValues,
          flattenPath,
          planCtx,
          incompleteReasons,
          guardScope,
        ),
      );
      continue;
    }
    // Abstract parent + concrete-only local (field not on the interface): look
    // up which possible type owns the gateway-local field and plan against it.
    if (
      parentType &&
      isAbstractType(parentType) &&
      !isLocalField(stitchingInfo.localFields, parentTypeName, fieldNode.name.value)
    ) {
      const owner = schema
        .getPossibleTypes(parentType)
        .find(
          pt =>
            isLocalField(stitchingInfo.localFields, pt.name, fieldNode.name.value) &&
            concreteMatchesParentTypeGuard(schema, pt, guardScope?.enclosingTypes),
        );
      if (owner) {
        islands.push(
          planLocalFieldIsland(
            schema,
            stitchingInfo,
            owner.name,
            fieldNode,
            fragments,
            variableValues,
            flattenPath,
            planCtx,
            incompleteReasons,
            guardScope,
          ),
        );
        continue;
      }
    }
    // Non-local nested object/list (TargetQuery.targets -> TargetType): still
    // plan deeper gateway-local fields (TargetType.complexDataItem @resolveTo).
    // collectEntitiesAtPath expands list segments so flattenPaths stay index-free.
    if (!fieldNode.selectionSet) {
      continue;
    }
    const fieldGate = skipIncludeGateFromDirectives(fieldNode.directives);
    if ('omit' in fieldGate) {
      continue;
    }
    if (!isObjectType(parentType) && !isInterfaceType(parentType)) {
      continue;
    }
    const field = parentType.getFields()[fieldNode.name.value];
    if (!field) {
      continue;
    }
    const namedReturn = getNamedType(field.type);
    if (!isObjectType(namedReturn) && !isAbstractType(namedReturn)) {
      continue;
    }
    const responseKey = fieldNode.alias?.value ?? fieldNode.name.value;
    const childPath = [...flattenPath, responseKey];
    const childGuardScope = descendGuardScope(
      schema,
      guardScope,
      parentTypeName,
      flattenPath.length,
      namedReturn.name,
    );
    const applyFieldGate = (nodes: StitchPlanNode[]) =>
      fieldGate.clauses.length ? nodes.map(n => stampRunIf(n, fieldGate.clauses)) : nodes;
    // Preserve fragment type conditions (abstract returns) so concrete
    // gateway-local fields under `... on Concrete` are still planned.
    if (isAbstractType(namedReturn)) {
      islands.push(
        ...applyFieldGate(
          planLocalFieldIslandsFromSelections(
            schema,
            stitchingInfo,
            namedReturn.name,
            fieldNode.selectionSet.selections,
            fragments,
            variableValues,
            childPath,
            planCtx,
            incompleteReasons,
            opts,
            childGuardScope,
          ),
        ),
      );
      continue;
    }
    // Merged return types: for queries/mutations only emit Islands for
    // gateway-local fields on that type (entity hops stay with
    // planMergedTypeFollowUps / appendNestedForFields). Subscriptions hydrate
    // all merged depths on the event payload, so recurse through merged types.
    if (stitchingInfo.mergedTypes[namedReturn.name] && !opts?.recurseIntoMergedTypes) {
      const nestedFieldNodes = flattenToFieldNodes(fieldNode.selectionSet.selections, fragments);
      const nestedHops: StitchPlanNode[] = [];
      for (const nested of nestedFieldNodes) {
        if (nested.name.value === '__typename') {
          continue;
        }
        if (isLocalField(stitchingInfo.localFields, namedReturn.name, nested.name.value)) {
          nestedHops.push(
            planLocalFieldIsland(
              schema,
              stitchingInfo,
              namedReturn.name,
              nested,
              fragments,
              variableValues,
              childPath,
              planCtx,
              incompleteReasons,
              childGuardScope,
            ),
          );
        }
      }
      islands.push(...applyFieldGate(nestedHops));
      continue;
    }
    // Non-merged object (or subscription walking through merged types):
    // preserve fragment scopes so nested
    // `... @include(if:$outer) { field @include(if:$inner) }` keeps both gates.
    islands.push(
      ...applyFieldGate(
        planLocalFieldIslandsFromSelections(
          schema,
          stitchingInfo,
          namedReturn.name,
          fieldNode.selectionSet.selections,
          fragments,
          variableValues,
          childPath,
          planCtx,
          incompleteReasons,
          opts,
          childGuardScope,
        ),
      ),
    );
  }
  return islands;
}

function planMergedTypeFollowUps(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  typeName: string,
  sourceSubschema: Subschema,
  fieldNodes: FieldNode[],
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  flattenPath: Array<string | number>,
  planCtx: PlanCtx,
  incompleteReasons: string[],
  /** Extra selections (e.g. `... on User { age }` for @interfaceObject). */
  extraSelections: readonly SelectionNode[] = [],
  opts?: {
    /**
     * Skip nested gateway-local hops here when the caller plans them from
     * original selections (preserving fragment type conditions).
     */
    omitLocalFields?: boolean;
  },
): StitchPlanNode | null {
  const mergedTypeInfo = stitchingInfo.mergedTypes[typeName];
  if (!mergedTypeInfo?.delegationPlanBuilder) {
    return null;
  }
  // Collapse overlapping-fragment FieldNodes (bookings { id } + bookings
  // { customer }) before Islands / entity hops so selections are not lost when
  // optimizeStitchPlanNode would otherwise keep only the first Island.
  fieldNodes = mergeFieldNodesByResponseKey(fieldNodes);

  // delegationPlanBuilder / getFieldsNotInSubschema use collectSubFields, which
  // reads nested selections off parent field nodes. Wrap the merged-type fields
  // the same way defaultMergedResolver does at resolve time.
  // Strip @skip/@include before DPB/collectSubFields. planVars forces gates so
  // one boolean can keep a branch present — but the same variable on both
  // `@include` and `@skip` (abstract-types query-14: Book @include(if: $title)
  // wrapping title + inner Book @skip(if: $title) { sku }) cannot satisfy both;
  // last-write forcing would omit title. Strip gates for planning; restamp below.
  const planningParentField: FieldNode = {
    kind: Kind.FIELD,
    name: { kind: Kind.NAME, value: typeName },
    selectionSet: stripSkipIncludeDeep(selectionSetOf([...fieldNodes, ...extraSelections])),
  };

  // Progressive override: fieldConfig.override handlers need context + info.
  // Use planVars (forced @skip/@include present) — empty request vars would
  // drop or mis-evaluate `@include(if: $a)` during collectSubFields.
  const overrideInfo =
    planCtx.context != null
      ? ({
          schema,
          parentType: schema.getType(typeName),
          returnType: schema.getType(typeName),
          fieldName: typeName,
          fieldNodes: [planningParentField],
          fragments,
          variableValues: planCtx.planVars,
          path: { key: typeName, typename: typeName, prev: undefined },
        } as any)
      : undefined;
  const delegationMaps = mergedTypeInfo.delegationPlanBuilder(
    schema,
    sourceSubschema,
    planCtx.planVars,
    fragments,
    [planningParentField],
    planCtx.context,
    overrideInfo,
  );
  const stages: StitchPlanNode[] = [];
  for (const delegationMap of delegationMaps) {
    const parallel: StitchPlanNode[] = [];
    for (const [targetSubschema, selectionSet] of delegationMap) {
      // Shallow nested merged/computed selections: a computed `next { value
      // next { id } }` hop must not ask the owning subgraph to resolve nested
      // `value` (other subgraph) or nested `next` (needs its own value dep).
      // Those are planned as separate entity hops by appendNestedForFields.
      const shallowed = shallowMergedNestedSelections(
        selectionSet,
        targetSubschema,
        typeName,
        schema,
        stitchingInfo,
        planCtx,
      );
      // collectSubFields may evaluate @include/@skip and return fields without
      // those directives — re-stamp from the originals so `$a` vs `$b` absorb
      // keys stay distinct after DPB.
      const restamped = restampSkipIncludeFromOriginals(shallowed, fieldNodes);
      const ensured = ensureTypename(restamped);
      parallel.push({
        kind: 'Fetch',
        subschema: targetSubschema,
        entityTypeName: typeName,
        selectionSet: ensured,
        flattenPaths: [flattenPath],
        // Multi-gate restamp leaves fields ungated — OR originals onto runIf
        // so both-false skips the foreign resolver (not only projection).
        runIf: runIfForRestampedForeignFetch(ensured, fieldNodes),
      });
    }
    if (parallel.length === 1) {
      stages.push(parallel[0]!);
    } else if (parallel.length > 1) {
      stages.push({ kind: 'Parallel', nodes: parallel });
    }
  }

  const nestedSourceCandidates: Subschema[] = [sourceSubschema];
  for (const delegationMap of delegationMaps) {
    for (const [target] of delegationMap) {
      if (!nestedSourceCandidates.includes(target)) {
        nestedSourceCandidates.push(target);
      }
    }
  }

  // Avoid planning the same nested entity path twice - once from a delegation
  // map selection (deep reviews tree) and again from the original fieldNodes.
  //
  // Object / abstract-entry paths: plan once (Set). Re-planning the full client
  // selection after a shallow pass inflated planning-large order_history (+3).
  //
  // Abstract concrete fan-out (Product -> Book|Toy): track field names. A
  // shallowed first pass may keep only `... on Toy { price }`; the later
  // client-field pass must still plan omitted computed leaves (Book.price)
  // without re-planning fields already covered.
  const plannedNestedKeys = new Set<string>();
  const plannedAbstractConcreteFields = new Map<string, Set<string>>();
  const nestedKey = (hopType: string, path: Array<string | number>): string =>
    `${hopType}::${path.join('\0')}`;
  const unplannedAbstractFields = (key: string, fields: readonly FieldNode[]): FieldNode[] => {
    const prev = plannedAbstractConcreteFields.get(key);
    const meaningful = fields.filter(f => f.name.value !== '__typename');
    if (!prev) {
      return meaningful;
    }
    return meaningful.filter(f => !prev.has(f.name.value));
  };
  const markAbstractFields = (key: string, fields: readonly FieldNode[]): void => {
    let set = plannedAbstractConcreteFields.get(key);
    if (!set) {
      set = new Set();
      plannedAbstractConcreteFields.set(key, set);
    }
    for (const f of fields) {
      if (f.name.value !== '__typename') {
        set.add(f.name.value);
      }
    }
  };

  const appendNestedForFields = (
    fields: readonly FieldNode[],
    /**
     * Subgraph that produced these field values (delegation map target). When
     * set, it is the first source for nested entity planning so fields like
     * Product.sku are not treated as already-local on PRODUCTS.
     */
    producedBy?: Subschema,
  ) => {
    const parentType = schema.getType(typeName);
    if (!isObjectType(parentType) && !isInterfaceType(parentType)) {
      return;
    }
    const uniqueOwner = mergedTypeInfo.uniqueFields;
    for (const fieldNode of fields) {
      if (fieldNode.name.value === '__typename') {
        continue;
      }
      // Gateway-local (@resolveTo / additionalResolvers) before entity hops.
      if (isLocalField(stitchingInfo.localFields, typeName, fieldNode.name.value)) {
        if (!opts?.omitLocalFields) {
          stages.push(
            planLocalFieldIsland(
              schema,
              stitchingInfo,
              typeName,
              fieldNode,
              fragments,
              variableValues,
              flattenPath,
              planCtx,
              incompleteReasons,
            ),
          );
        }
        continue;
      }
      if (!fieldNode.selectionSet) {
        continue;
      }
      const field = (parentType as GraphQLObjectType).getFields()[fieldNode.name.value];
      if (!field) {
        continue;
      }
      const namedReturn = getNamedType(field.type);
      if (!isObjectType(namedReturn) && !isAbstractType(namedReturn)) {
        continue;
      }
      const responseKey = fieldNode.alias?.value ?? fieldNode.name.value;
      const childPath = [...flattenPath, responseKey];
      const preferred = uniqueOwner[fieldNode.name.value];
      const sourcesToTry: Subschema[] = [];
      const pushUnique = (s: Subschema | undefined) => {
        if (s && !sourcesToTry.includes(s)) {
          sourcesToTry.push(s);
        }
      };
      // 1) Subgraph that actually returned this parent/field data
      pushUnique(producedBy);
      // 2) Field's unique owner (reviews -> REVIEWS)
      pushUnique(preferred);
      // 3) Other known sources from this merge plan
      for (const s of nestedSourceCandidates) {
        pushUnique(s);
      }

      // Nested abstract (Review.product -> Product): fan out Book/Magazine hops.
      // Unions/interfaces with their own merge entry points (Major @merge): hop
      // on the abstract type and pass `... on Member` as extraSelections —
      // concrete-only fan-out fails when members lack targetSubschemas from the
      // stub source (StubMajor) while the union's delegationPlanBuilder hops.
      if (isAbstractType(namedReturn) && fieldNode.selectionSet) {
        const absMerged = stitchingInfo.mergedTypes[namedReturn.name];
        const absHasTargets =
          absMerged?.targetSubschemas != null && absMerged.targetSubschemas.size > 0;

        if (absHasTargets) {
          const absKey = nestedKey(namedReturn.name, childPath);
          const interfaceFields: FieldNode[] = [];
          const concreteFragments: SelectionNode[] = [];
          for (const sel of fieldNode.selectionSet.selections) {
            if (sel.kind === Kind.FIELD) {
              if (sel.name.value !== '__typename') {
                interfaceFields.push(sel);
              }
            } else if (sel.kind === Kind.INLINE_FRAGMENT) {
              const cond = sel.typeCondition?.name.value;
              if (!cond) {
                continue;
              }
              const nested = flattenToFieldNodes(sel.selectionSet.selections, fragments).filter(
                fn => fn.name.value !== '__typename',
              );
              if (!nested.length) {
                continue;
              }
              if (cond === namedReturn.name) {
                interfaceFields.push(...nested);
              } else {
                concreteFragments.push({
                  ...sel,
                  selectionSet: selectionSetOf(nested),
                });
              }
            } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
              const fragment = fragments[sel.name.value];
              if (!fragment) {
                continue;
              }
              const cond = fragment.typeCondition.name.value;
              const nested = flattenToFieldNodes(
                fragment.selectionSet.selections,
                fragments,
              ).filter(fn => fn.name.value !== '__typename');
              if (!nested.length) {
                continue;
              }
              if (cond === namedReturn.name) {
                interfaceFields.push(...nested);
              } else {
                concreteFragments.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: fragment.typeCondition,
                  selectionSet: selectionSetOf(nested),
                });
              }
            }
          }
          if (!plannedNestedKeys.has(absKey)) {
            let childPlan: StitchPlanNode | null = null;
            for (const candidate of sourcesToTry) {
              childPlan = planMergedTypeFollowUps(
                schema,
                stitchingInfo,
                namedReturn.name,
                candidate,
                interfaceFields,
                fragments,
                variableValues,
                childPath,
                planCtx,
                incompleteReasons,
                concreteFragments,
                opts,
              );
              if (childPlan) {
                break;
              }
            }
            if (childPlan) {
              plannedNestedKeys.add(absKey);
              stages.push(childPlan);
              continue;
            }
          } else {
            continue;
          }
        }

        const nestedFollowUps: StitchPlanNode[] = [];
        for (const concrete of schema.getPossibleTypes(namedReturn)) {
          if (!stitchingInfo.mergedTypes[concrete.name]) {
            continue;
          }
          const key = nestedKey(concrete.name, childPath);
          const forConcrete = collectFieldsForConcreteType(
            namedReturn,
            concrete,
            fieldNode.selectionSet,
            fragments,
            schema,
          );
          const toPlan = unplannedAbstractFields(key, forConcrete);
          if (!toPlan.length) {
            continue;
          }
          let childPlan: StitchPlanNode | null = null;
          for (const candidate of sourcesToTry) {
            childPlan = planMergedTypeFollowUps(
              schema,
              stitchingInfo,
              concrete.name,
              candidate,
              toPlan,
              fragments,
              variableValues,
              childPath,
              planCtx,
              incompleteReasons,
              undefined,
              opts,
            );
            if (childPlan) {
              break;
            }
          }
          if (childPlan) {
            markAbstractFields(key, toPlan);
            nestedFollowUps.push(childPlan);
          }
        }
        if (nestedFollowUps.length === 1) {
          stages.push(nestedFollowUps[0]!);
        } else if (nestedFollowUps.length > 1) {
          stages.push({ kind: 'Parallel', nodes: nestedFollowUps });
        }
        continue;
      }

      const childTypeName = namedReturn.name;
      const nestedFieldNodes = flattenToFieldNodes(fieldNode.selectionSet.selections, fragments);
      // Non-merged nested type (Book under Author.books): still plan Islands
      // for gateway-local fields like Book.author @resolveTo.
      if (!stitchingInfo.mergedTypes[childTypeName]) {
        if (!opts?.omitLocalFields) {
          const localIslands = planLocalFieldIslands(
            schema,
            stitchingInfo,
            childTypeName,
            nestedFieldNodes,
            fragments,
            variableValues,
            childPath,
            planCtx,
            incompleteReasons,
          );
          for (const island of localIslands) {
            stages.push(island);
          }
        }
        continue;
      }
      const key = nestedKey(childTypeName, childPath);
      if (plannedNestedKeys.has(key)) {
        continue;
      }
      let childPlan: StitchPlanNode | null = null;
      for (const candidate of sourcesToTry) {
        childPlan = planMergedTypeFollowUps(
          schema,
          stitchingInfo,
          childTypeName,
          candidate,
          nestedFieldNodes,
          fragments,
          variableValues,
          childPath,
          planCtx,
          incompleteReasons,
          undefined,
          opts,
        );
        if (childPlan) {
          break;
        }
      }
      if (childPlan) {
        plannedNestedKeys.add(key);
        stages.push(childPlan);
      }
    }
  };

  // Nested merges for fields fetched in requires-dep stages (e.g. Comment.authorId
  // after Post fetches `_comments: comments { authorId }`) - must run before the
  // leftover client-field hop that depends on those keys.
  for (const delegationMap of delegationMaps) {
    for (const [target, selectionSet] of delegationMap) {
      appendNestedForFields(flattenToFieldNodes(selectionSet.selections, fragments), target);
    }
  }

  // @requires leftovers: after deps (+ nested key resolution), fetch the real
  // client fields from the requiring subschemas.
  const leftOver = leftOverByDelegationPlan.get(delegationMaps);
  if (leftOver?.unproxiableFieldNodes?.length && leftOver.nonProxiableSubschemas?.length) {
    if (leftOver.nonProxiableSubschemas) {
      for (const s of leftOver.nonProxiableSubschemas) {
        if (!nestedSourceCandidates.includes(s)) {
          nestedSourceCandidates.push(s);
        }
      }
    }
    // Gateway-local leftovers are not entity-fetchable. Skip them here -
    // appendNestedForFields(fieldNodes) emits each local Island once.
    const fetchableLeftovers: FieldNode[] = [];
    for (const fieldNode of leftOver.unproxiableFieldNodes) {
      if (isLocalField(stitchingInfo.localFields, typeName, fieldNode.name.value)) {
        continue;
      }
      fetchableLeftovers.push(fieldNode);
    }
    const leftoverByTarget = new Map<Subschema, FieldNode[]>();
    for (const fieldNode of fetchableLeftovers) {
      const fieldName = fieldNode.name.value;
      const unique = mergedTypeInfo.uniqueFields[fieldName];
      const targets = unique
        ? leftOver.nonProxiableSubschemas.filter(s => s === unique)
        : leftOver.nonProxiableSubschemas.filter(s => {
            const nonUnique = mergedTypeInfo.nonUniqueFields[fieldName];
            return nonUnique?.includes(s) || unique == null;
          });
      const chosen = (targets.length ? targets : leftOver.nonProxiableSubschemas)[0];
      if (!chosen) {
        continue;
      }
      let list = leftoverByTarget.get(chosen);
      if (!list) {
        list = [];
        leftoverByTarget.set(chosen, list);
      }
      list.push(fieldNode);
    }
    // Order leftovers by @requires edges among themselves (byNovice before
    // byExpert in requires-circular). Independent leftovers stay Parallel.
    const leftoverEntries = [...leftoverByTarget.entries()];
    const leftoverFieldNodes = leftoverEntries.flatMap(([, fields]) => fields);
    const leftoverNames = new Set(leftoverFieldNodes.map(f => f.name.value));
    const dependsOnLeftover = (fieldName: string): string[] => {
      const deps = planFieldNodesByField(stitchingInfo, planCtx)?.[typeName]?.[fieldName];
      if (!deps?.length) {
        return [];
      }
      return deps.map(d => d.name.value).filter(n => n !== fieldName && leftoverNames.has(n));
    };
    const hasCrossDeps = leftoverFieldNodes.some(f => dependsOnLeftover(f.name.value).length > 0);
    if (!hasCrossDeps) {
      if (leftoverByTarget.size === 1) {
        const [target, fields] = leftoverEntries[0]!;
        stages.push({
          kind: 'Fetch',
          subschema: target,
          entityTypeName: typeName,
          selectionSet: ensureTypename(selectionSetOf(fields)),
          flattenPaths: [flattenPath],
        });
      } else if (leftoverByTarget.size > 1) {
        stages.push({
          kind: 'Parallel',
          nodes: leftoverEntries.map(([target, fields]) => ({
            kind: 'Fetch' as const,
            subschema: target,
            entityTypeName: typeName,
            selectionSet: ensureTypename(selectionSetOf(fields)),
            flattenPaths: [flattenPath],
          })),
        });
      }
    } else {
      // Topological batches: fields with no unmet leftover deps first.
      const remaining = new Map(leftoverFieldNodes.map(f => [f.name.value, f] as const));
      const ownerOf = new Map<string, Subschema>();
      for (const [target, fields] of leftoverEntries) {
        for (const f of fields) {
          ownerOf.set(f.name.value, target);
        }
      }
      const orderedBatches: FieldNode[][] = [];
      while (remaining.size) {
        const batch: FieldNode[] = [];
        for (const [name, field] of remaining) {
          const unmet = dependsOnLeftover(name).filter(d => remaining.has(d));
          if (!unmet.length) {
            batch.push(field);
          }
        }
        if (!batch.length) {
          // Cycle fallback - emit the rest in one parallel group.
          batch.push(...remaining.values());
          remaining.clear();
        } else {
          for (const f of batch) {
            remaining.delete(f.name.value);
          }
        }
        orderedBatches.push(batch);
      }
      const batchNodes: StitchPlanNode[] = orderedBatches.map(batch => {
        const byTarget = new Map<Subschema, FieldNode[]>();
        for (const f of batch) {
          const target = ownerOf.get(f.name.value)!;
          let list = byTarget.get(target);
          if (!list) {
            list = [];
            byTarget.set(target, list);
          }
          list.push(f);
        }
        if (byTarget.size === 1) {
          const [target, fields] = [...byTarget.entries()][0]!;
          return {
            kind: 'Fetch' as const,
            subschema: target,
            entityTypeName: typeName,
            selectionSet: ensureTypename(selectionSetOf(fields)),
            flattenPaths: [flattenPath],
          };
        }
        return {
          kind: 'Parallel' as const,
          nodes: [...byTarget.entries()].map(([target, fields]) => ({
            kind: 'Fetch' as const,
            subschema: target,
            entityTypeName: typeName,
            selectionSet: ensureTypename(selectionSetOf(fields)),
            flattenPaths: [flattenPath],
          })),
        };
      });
      if (batchNodes.length === 1) {
        stages.push(batchNodes[0]!);
      } else {
        stages.push({ kind: 'Sequence', nodes: batchNodes });
      }
    }
  }

  // Nested merges for the original client selection (Review.product.inStock, …).
  appendNestedForFields(fieldNodes);

  if (!stages.length) {
    return null;
  }
  if (stages.length === 1) {
    return stages[0]!;
  }
  return { kind: 'Sequence', nodes: stages };
}

function planRootField(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  operation: OperationDefinitionNode,
  fieldNode: FieldNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  planCtx: PlanCtx,
  incompleteReasons: string[],
): StitchPlanNode {
  const rootType = getDefinedRootType(schema, operation.operation);
  const fieldName = fieldNode.name.value;
  const responseKey = fieldNode.alias?.value ?? fieldName;

  // Meta-field: Island writes the root type name (pure `{ __typename }` included).
  if (fieldName === '__typename') {
    return {
      kind: 'Island',
      parentTypeName: rootType.name,
      fieldNode,
    };
  }

  // Subscription `@resolveTo(pubsubTopic:)` / `@pubsubOperation` → first-class Subscription hop.
  if (operation.operation === 'subscription') {
    const field = rootType.getFields()[fieldName];
    // A user-supplied `subscribe` resolver on the same field wins: the field
    // stays on the classic path (executor falls back when no hop is planned).
    const topicConfig = stitchingInfo.userSubscribeFields?.has(`${rootType.name}.${fieldName}`)
      ? undefined
      : readPubSubTopicConfig(field);
    if (topicConfig) {
      const responseKey = fieldNode.alias?.value ?? fieldName;
      const childPath = [responseKey];
      // Event payload is external (no source subschema) — plan merge Fetches
      // against every resolver entry, not planContinueAfterLocalField.
      // The continuation is never required to open the topic: its planning
      // failures (e.g. unsupported nested local-field interpolation) must not
      // mark the whole plan incomplete and bounce the subscription to the
      // classic path, which has no PubSub resolver for this field.
      const continuationReasons: string[] = [];
      ensureResolveToKeyFieldDeps(
        schema,
        stitchingInfo,
        planCtx,
        rootType.name,
        [fieldNode],
        new Set(),
        fragments,
      );
      if (field && fieldNode.selectionSet) {
        isolateSubscriptionResolveToDeps(
          schema,
          stitchingInfo,
          planCtx,
          getNamedType(field.type).name,
          fieldNode.selectionSet.selections,
          fragments,
        );
      }
      const continuePlan = field
        ? planContinueAfterSubscription(
            schema,
            stitchingInfo,
            field,
            fieldNode,
            fragments,
            variableValues,
            childPath,
            planCtx,
            continuationReasons,
          )
        : undefined;
      return {
        kind: 'Subscription',
        parentTypeName: rootType.name,
        fieldNode,
        responseKey,
        pubsubTopic: topicConfig.pubsubTopic,
        filterBy: topicConfig.filterBy,
        result: topicConfig.result,
        selection: topicConfig.selection,
        fieldNodesByField: planFieldNodesByField(stitchingInfo, planCtx),
        continue: continuePlan,
      };
    }
  }

  if (isLocalField(stitchingInfo.localFields, rootType.name, fieldName)) {
    // Same planner as nested locals: `@resolveTo` -> Fetch, `__typename` -> Island.
    // planLocalFieldIsland also plans merge / nested-local continue (encapsulate).
    return planLocalFieldIsland(
      schema,
      stitchingInfo,
      rootType.name,
      fieldNode,
      fragments,
      variableValues,
      [],
      planCtx,
      incompleteReasons,
    );
  }

  const allOwners = preferCanonicalRootOwners(
    findOwningSubschemasForRootField(stitchingInfo, operation.operation, fieldName),
    rootType.name,
    fieldName,
  );
  // Progressive override on the root field (Query.feed @override(label:)):
  // drop owners whose override handler says the field is inactive.
  const owners =
    planCtx.context == null
      ? allOwners
      : allOwners.filter(owner => {
          const overrideHandler = owner.merge?.[rootType.name]?.fields?.[fieldName]?.override;
          if (overrideHandler == null) {
            return true;
          }
          const info = {
            schema,
            parentType: rootType,
            fieldName,
            fieldNodes: [fieldNode],
            fragments: EMPTY_FRAGMENTS,
            variableValues,
            path: { key: fieldName, typename: rootType.name, prev: undefined },
          } as any;
          return handleOverrideByDelegation(info, planCtx.context, overrideHandler);
        });
  if (!owners.length) {
    incompleteReasons.push(`No subschema owns root field ${fieldName}`);
    return {
      kind: 'Island',
      parentTypeName: rootType.name,
      fieldNode,
    };
  }

  const field = rootType.getFields()[fieldName];
  const returnType = field ? getNamedType(field.type) : null;
  const returnTypeName = returnType?.name;

  const requested: FieldNode[] = fieldNode.selectionSet
    ? flattenToFieldNodes(fieldNode.selectionSet.selections, fragments)
    : [];

  const withDeps =
    returnTypeName && requested.length
      ? expandFieldDependencies(
          schema,
          stitchingInfo,
          planCtx,
          returnTypeName,
          requested,
          fragments,
        )
      : requested;

  // Preserve inline-fragment @skip/@include wrappers for subgraph evaluation.
  // Flattening into field nodes would drop those directives (provides-scope).
  // Merge deps into same-name fields so shallow client selections (data {
  // __typename }) absorb deeper @requires bridges (data { foo ... on Bar }).
  const selectionSetForPartition: SelectionSetNode | undefined =
    fieldNode.selectionSet && returnTypeName
      ? (() => {
          const merged: SelectionNode[] = [...fieldNode.selectionSet.selections];
          const indexByKey = new Map<string, number>();
          for (let i = 0; i < merged.length; i++) {
            const s = merged[i]!;
            if (s.kind === Kind.FIELD) {
              indexByKey.set(s.alias?.value ?? s.name.value, i);
            }
          }
          for (const dep of withDeps) {
            let toMerge = dep;
            const key = toMerge.alias?.value ?? toMerge.name.value;
            const idx = indexByKey.get(key);
            if (idx != null && merged[idx]?.kind === Kind.FIELD) {
              const existing = merged[idx] as FieldNode;
              if (fieldNodeKey(existing) !== fieldNodeKey(toMerge)) {
                // Different args / identity under the same response key: keep
                // the requiredSelectionSet subtree under `__mesh_rss_*` instead
                // of merging into the client's argued field.
                const occupied = new Set(indexByKey.keys());
                toMerge = isolateResolveToDepAgainstSelection(
                  stitchingInfo,
                  planCtx,
                  returnTypeName,
                  toMerge,
                  occupied,
                );
                const aliasKey = toMerge.alias?.value ?? toMerge.name.value;
                indexByKey.set(aliasKey, merged.length);
                merged.push(toMerge);
              } else {
                merged[idx] = mergeFieldNodes(existing, toMerge);
              }
            } else if (idx == null) {
              indexByKey.set(key, merged.length);
              merged.push(toMerge);
            }
          }
          const withContextBridges = injectContextBridgesIntoSelections(
            schema,
            stitchingInfo,
            returnTypeName,
            merged,
            fragments,
          );
          return selectionSetOf(withContextBridges);
        })()
      : undefined;

  // Ignore only aliases allocated by this operation's `@pubsubPublish` inject.
  // Do not reserve the base prefix: a client field like
  // `__pubsubPublishKey_label: name` must still count as owner coverage.
  // Declared before partition so the abstract-owner fallback can reuse it.
  const pubsubInject = planCtx.pubsubPublishInject;
  const isAllocatedInjectKey = (key: string): boolean => {
    if (!pubsubInject) {
      return false;
    }
    // Exact allocated typename alias only. A client alias like
    // `__pubsubPublishTypename_label: name` must still count as coverage.
    if (key === pubsubInject.typenameAlias) {
      return true;
    }
    if (!key.startsWith(pubsubInject.keyAliasPrefix)) {
      return false;
    }
    // Length-prefixed aliases from encodePubSubPublishKeyAlias only.
    const rest = key.slice(pubsubInject.keyAliasPrefix.length);
    if (!/^\d+_/.test(rest)) {
      return false;
    }
    return decodePubSubPublishKeyAlias(key, pubsubInject.keyAliasPrefix) != null;
  };
  const isInjectOnlySelection = (sel: SelectionNode): boolean => {
    if (!pubsubInject) {
      return false;
    }
    if (sel.kind === Kind.FIELD) {
      const key = sel.alias?.value ?? sel.name.value;
      return isAllocatedInjectKey(key);
    }
    if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
      const nested = sel.selectionSet.selections;
      return nested.length > 0 && nested.every(isInjectOnlySelection);
    }
    return false;
  };
  const isClientMeaningfulSelection = (sel: SelectionNode): boolean => {
    if (isInjectOnlySelection(sel)) {
      return false;
    }
    return !(sel.kind === Kind.FIELD && sel.name.value === '__typename');
  };

  // Per-owner partition: schema fields + @provides on this root field.
  type OwnerPartition = {
    owner: Subschema;
    available: SelectionNode[];
    unavailable: SelectionNode[];
    provided: Set<string>;
    /** Scalar/enum root field - Fetch the field node as-is (no selection set). */
    leafField?: boolean;
  };
  const partitions: OwnerPartition[] = owners.map(owner => {
    // Shared provided set is unconditional names only. Passing an abstract
    // returnTypeName would pull type-conditioned arms (`... on Book { title }`)
    // into every concrete via providedForConcrete — Magazine.title must not
    // inherit Book.title. Concrete arms apply in expandAbstractSelections /
    // providedForConcrete / the resolvability check below.
    const returnTypeForProvides =
      returnTypeName != null ? schema.getType(returnTypeName) : undefined;
    const provided = getProvidedFieldNames(
      stitchingInfo,
      rootType.name,
      fieldName,
      owner,
      returnTypeForProvides != null && !isAbstractType(returnTypeForProvides)
        ? returnTypeName!
        : undefined,
      schema,
    );
    // Scalars/enums (mutations like add -> Int): the root field is the unit.
    if (returnType != null && isLeafType(returnType)) {
      return {
        owner,
        available: [],
        unavailable: [],
        provided,
        leafField: true,
      };
    }
    if (!returnTypeName || !fieldNode.selectionSet) {
      return {
        owner,
        available: fieldNode.selectionSet?.selections ? [...fieldNode.selectionSet.selections] : [],
        unavailable: [],
        provided,
        leafField: !fieldNode.selectionSet,
      };
    }
    // Abstract return types: Hive-QP-style concrete expansion so subgraph
    // queries stay valid (`... on Oven` under Node on A is stripped; `... on
    // Node { id }` under Product expands to Oven+Toaster).
    if (returnType && isAbstractType(returnType) && fieldNode.selectionSet) {
      const rootProvidesSS =
        stitchingInfo.mergedTypes[rootType.name]?.providedSelectionsByField?.get(owner)?.[
          fieldName
        ];
      const mediaProvidesOrigin: ProvidesOrigin = {
        parentTypeName: rootType.name,
        parentFieldName: fieldName,
        providedSelectionSet: rootProvidesSS,
      };
      const abstractWithBridges = selectionSetOf(
        injectContextBridgesIntoSelections(
          schema,
          stitchingInfo,
          returnTypeName!,
          fieldNode.selectionSet.selections,
          fragments,
        ),
      );
      const rootCandidates: readonly Subschema[] = [owner];
      const expanded = expandAbstractSelectionsForSubschema(
        owner,
        returnTypeName!,
        abstractWithBridges,
        fragments,
        planCtx,
        stitchingInfo,
        schema,
        provided,
        mediaProvidesOrigin,
        rootCandidates,
      );
      const available: SelectionNode[] = [...expanded.available];
      const unavailable: SelectionNode[] = [...expanded.unavailable];
      // Retain nested object-field partitioning for rare abstract.field { … }
      // selections (not fragment-shaped) that expand left as FIELD nodes.
      for (const sel of [...available]) {
        if (sel.kind !== Kind.FIELD || !sel.selectionSet) {
          continue;
        }
        if (sel.name.value === '__typename') {
          continue;
        }
        const nestedProvided = getProvidedFieldNames(
          stitchingInfo,
          returnTypeName!,
          sel.name.value,
          owner,
        );
        const fieldDef = (schema.getType(returnTypeName!) ??
          owner.transformedSchema.getType(returnTypeName!) ??
          owner.schema.getType(returnTypeName!)) as GraphQLObjectType | undefined;
        const nestedReturn = fieldDef?.getFields()?.[sel.name.value]
          ? getNamedType(fieldDef.getFields()[sel.name.value]!.type)
          : undefined;
        if (!nestedReturn || (!isAbstractType(nestedReturn) && !isObjectType(nestedReturn))) {
          continue;
        }
        // Query.media @provides(animals { id name }) → under animals, id/name
        // stay provided (provides-on-interface). Looking up Media.animals alone
        // misses that nested coverage. Scope by containing returnTypeName so
        // `... on Book { publisher }` vs `... on Magazine { publisher }` stay
        // distinct (nestedReturn.name is Publisher for both and would mix).
        const nestedProvidesSs = getNestedProvidesSelectionSet(
          mediaProvidesOrigin,
          sel.name.value,
          returnTypeName!,
          schema,
        );
        const fromNestedOrigin = nestedProvidesSs
          ? fieldNamesFromProvidesSelectionSet(nestedProvidesSs, undefined, schema)
          : undefined;
        const effectiveNestedProvided = new Set<string>([
          ...nestedProvided,
          ...(fromNestedOrigin ?? []),
        ]);
        const nestedRootCandidates = refinePathCandidates(
          stitchingInfo,
          returnTypeName!,
          sel.name.value,
          rootCandidates,
        );
        if (isAbstractType(nestedReturn)) {
          const nested = expandAbstractSelectionsForSubschema(
            owner,
            nestedReturn.name,
            sel.selectionSet,
            fragments,
            planCtx,
            stitchingInfo,
            schema,
            effectiveNestedProvided.size ? effectiveNestedProvided : provided,
            {
              parentTypeName: returnTypeName!,
              parentFieldName: sel.name.value,
              providedSelectionSet: nestedProvidesSs,
            },
            nestedRootCandidates,
          );
          const idx = available.indexOf(sel);
          if (nested.available.length) {
            available[idx] = {
              ...sel,
              selectionSet: ensureTypename(selectionSetOf(nested.available)),
            };
          } else {
            available.splice(idx, 1);
          }
          if (nested.unavailable.length) {
            unavailable.push({
              ...sel,
              selectionSet: selectionSetOf(nested.unavailable),
            });
          }
          continue;
        }
        const nested = partitionSelectionsForSubschema(
          owner,
          nestedReturn.name,
          sel.selectionSet,
          fragments,
          planCtx,
          effectiveNestedProvided.size ? effectiveNestedProvided : provided,
          stitchingInfo,
          schema,
          {
            parentTypeName: returnTypeName!,
            parentFieldName: sel.name.value,
            providedSelectionSet: nestedProvidesSs,
          },
          nestedRootCandidates,
        );
        const idx = available.indexOf(sel);
        if (nested.available.length) {
          available[idx] = {
            ...sel,
            selectionSet: ensureTypename(selectionSetOf(nested.available)),
          };
        } else if (nested.unavailable.length) {
          available[idx] = {
            ...sel,
            selectionSet: selectionSetOf([TYPENAME_FIELD]),
          };
        }
        // Same as partitionSelectionsForSubschema: keep all-unavailable nested
        // selections so abstract merge hops (union Major, etc.) still plan.
        if (nested.unavailable.length) {
          unavailable.push({
            ...sel,
            selectionSet: selectionSetOf(nested.unavailable),
          });
        }
      }
      // Own the root even when only concrete fragments were requested: fetch
      // interface __typename + merge keys so entity hops can run. Only when
      // available is empty or inject-only — a client-selected `__typename`
      // must still block this fallback so mutation-owner ranking is unchanged.
      if (
        !available.some(sel => !isInjectOnlySelection(sel)) &&
        unavailable.length > 0 &&
        owner.transformedSchema.getType(returnTypeName) != null
      ) {
        if (!available.some(sel => sel.kind === Kind.FIELD && sel.name.value === '__typename')) {
          available.push(TYPENAME_FIELD);
        }
        if (fieldAvailableOnSubschema(owner, returnTypeName, 'id')) {
          const hasId = available.some(
            sel => sel.kind === Kind.FIELD && !sel.alias && sel.name.value === 'id',
          );
          if (!hasId) {
            available.push({
              kind: Kind.FIELD,
              name: { kind: Kind.NAME, value: 'id' },
            });
          }
        }
      }
      return { owner, available, unavailable, provided };
    }
    const partitioned = partitionSelectionsForSubschema(
      owner,
      returnTypeName,
      selectionSetForPartition ?? selectionSetFromFieldNodes(withDeps),
      fragments,
      planCtx,
      provided,
      stitchingInfo,
      schema,
      { parentTypeName: rootType.name, parentFieldName: fieldName },
      // Seed with the root owner; shareable entity fields re-expand candidates.
      [owner],
    );
    return {
      owner,
      available: partitioned.available,
      unavailable: partitioned.unavailable,
      provided,
    };
  });

  // Shared-root: several subgraphs each contribute distinct selections for the
  // same root field -> Parallel root Fetches (results deep-merged at execute).
  const contributing = partitions.filter(p => p.leafField || p.available.length > 0);

  const meaningful = contributing.filter(
    p => p.leafField || p.available.some(isClientMeaningfulSelection),
  );
  let usedPartitions = meaningful.length ? meaningful : contributing;

  // Prefer owners that cover more of the client selection (override / provides).
  const clientCoveredCount = (sels: readonly SelectionNode[]) =>
    sels.filter(sel => !isInjectOnlySelection(sel)).length;
  usedPartitions.sort((a, b) => clientCoveredCount(b.available) - clientCoveredCount(a.available));

  // Mutations must not fan out to every declared owner (addCategory on A+B would
  // run twice). Keep the single best-covering subgraph.
  if (operation.operation === 'mutation' && usedPartitions.length > 1) {
    usedPartitions = [usedPartitions[0]!];
  }

  const rootFetches: StitchPlanNode[] = usedPartitions.map(p => {
    if (p.leafField) {
      return {
        kind: 'Fetch' as const,
        subschema: p.owner,
        rootField: { ...fieldNode, selectionSet: undefined },
        selectionSet: selectionSetOf([]),
      };
    }
    // Abstract roots need subgraph `__typename` for runtime typing. Concrete
    // roots stamp typename locally after fetch (classic stitch parity - avoid
    // injecting `__typename` into the outbound query when the client did not
    // ask for it). Nested entity parents still get ensureTypename via
    // partitionSelectionsForSubschema.
    const selectionSet =
      returnType && isAbstractType(returnType)
        ? ensureTypename(selectionSetOf(p.available))
        : selectionSetOf(p.available);
    return {
      kind: 'Fetch' as const,
      subschema: p.owner,
      rootField: {
        ...fieldNode,
        selectionSet,
      },
      selectionSet,
    };
  });

  if (!rootFetches.length) {
    incompleteReasons.push(`No subschema could satisfy root field ${fieldName}`);
    return {
      kind: 'Island',
      parentTypeName: rootType.name,
      fieldNode,
    };
  }

  // Hive QP: bare fields on an abstract root (node { id }) need a subgraph that
  // can resolve the field for every runtime type it may return. Complementary
  // Parallel fetches (`A: ... on Account { id }` + `B: ... on Chat { id }`) are
  // not a valid path - corrupted-supergraph-node-id expects plan failure.
  // Only when multiple root owners contribute: a single owner can finish via
  // entity hops (override-type-interface createdAt, @interfaceObject).
  if (
    returnType &&
    isAbstractType(returnType) &&
    fieldNode.selectionSet &&
    usedPartitions.length > 1
  ) {
    for (const sel of fieldNode.selectionSet.selections) {
      if (sel.kind !== Kind.FIELD || sel.name.value === '__typename') {
        continue;
      }
      const bareName = sel.name.value;
      const resolvableOnSomeOwner = usedPartitions.some(p => {
        // @interfaceObject: no local concretes - interface-level fields are OK.
        // p.provided is unconditional-only; do not treat type-conditioned names
        // as shared coverage on the abstract.
        const localConcretes = concretesOnSubschema(p.owner, returnType.name, schema);
        if (!localConcretes.length) {
          return fieldFetchableOnSubschema(
            stitchingInfo,
            p.owner,
            returnType.name,
            bareName,
            p.provided,
          );
        }
        // Every concrete this subgraph may return must own the field locally.
        // Scope type-conditioned @provides to that concrete only.
        return localConcretes.every(c => {
          const providedForC = getProvidedFieldNames(
            stitchingInfo,
            rootType.name,
            fieldName,
            p.owner,
            c.name,
            schema,
          );
          return fieldFetchableOnSubschema(stitchingInfo, p.owner, c.name, bareName, providedForC);
        });
      });
      if (!resolvableOnSomeOwner) {
        incompleteReasons.push(
          `No paths found for selection item: ${fieldName} (unresolvable interface field ${bareName})`,
        );
        return {
          kind: 'Island',
          parentTypeName: rootType.name,
          fieldNode,
        };
      }
    }
  }

  const rootNode: StitchPlanNode =
    rootFetches.length === 1 ? rootFetches[0]! : { kind: 'Parallel', nodes: rootFetches };

  // Fields already fetched on any root contribution.
  // Unconditional fields (shared) vs type-conditioned (`... on Book { title }`)
  // stay separate - Book.title must not suppress Movie.title hops.
  const coveredNames = new Set<string>();
  const coveredByType = new Map<string, Set<string>>();
  const markCovered = (fieldName: string, typeCond?: string | null) => {
    if (typeCond) {
      let set = coveredByType.get(typeCond);
      if (!set) {
        set = new Set();
        coveredByType.set(typeCond, set);
      }
      set.add(fieldName);
    } else {
      coveredNames.add(fieldName);
    }
  };
  const isFieldCovered = (fieldName: string, typeName?: string) => {
    if (coveredNames.has(fieldName)) {
      return true;
    }
    if (typeName && coveredByType.get(typeName)?.has(fieldName)) {
      return true;
    }
    // Abstract parent (Media.publisher): covered under any concrete arm
    // (`... on Book { publisher }`) counts — avoid re-planning owner hops for
    // @provides leaves already on the root fetch.
    if (typeName) {
      const t = schema.getType(typeName);
      if (t && isAbstractType(t)) {
        return schema.getPossibleTypes(t).some(pt => coveredByType.get(pt.name)?.has(fieldName));
      }
    }
    return false;
  };
  const collectCovered = (sels: readonly SelectionNode[], typeCond?: string | null) => {
    for (const sel of sels) {
      if (sel.kind === Kind.FIELD) {
        markCovered(sel.name.value, typeCond);
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        collectCovered(sel.selectionSet.selections, sel.typeCondition?.name.value ?? typeCond);
      }
    }
  };
  for (const p of usedPartitions) {
    collectCovered(p.available);
  }

  const primary = usedPartitions[0]!.owner;

  // Partial root fields (animals { id name } fetched, but `... on Cat { age }`
  // still unavailable): plan nested entity hops for the unavailable remainder
  // without re-fetching the already-covered field.
  const partialUnavailableFollowUps: StitchPlanNode[] = [];
  /** Nested merge-key bridges (e.g. `major { id }`) for union/abstract hops. */
  const nestedMergeKeyBridges: SelectionNode[] = [];
  if (returnType && fieldNode.selectionSet) {
    for (const p of usedPartitions) {
      const availNames = new Set(
        p.available.filter(s => s.kind === Kind.FIELD).map(s => (s as FieldNode).name.value),
      );
      // Also collect field names covered under concrete fragments
      // (`... on Book { animals }`) so partial hops still attach.
      for (const a of p.available) {
        if (a.kind === Kind.INLINE_FRAGMENT) {
          for (const nested of a.selectionSet.selections) {
            if (nested.kind === Kind.FIELD) {
              availNames.add(nested.name.value);
            }
          }
        }
      }
      for (const sel of p.unavailable ?? []) {
        // Concrete-expanded remainders: `... on Book { animals { ... on Cat { age } } }`
        // Skip fields another root partition already covered (B @provides title
        // must not spawn a punished C hop from A's unavailable Book.title).
        if (sel.kind === Kind.INLINE_FRAGMENT && sel.typeCondition) {
          const concreteName = sel.typeCondition.name.value;
          const concreteMerged = stitchingInfo.mergedTypes[concreteName];
          // Shareable union members may appear in mergedTypes without entity
          // merge targets (GetUsersSuccess). Only real entity types take the
          // remnant-fields path; others still need nested User.posts hops.
          const isEntityMerged =
            concreteMerged?.targetSubschemas != null && concreteMerged.targetSubschemas.size > 0;
          if (!isEntityMerged) {
            // Non-entity union/interface member (e.g. GetUsersSuccess): still
            // plan nested merged-type follow-ups (User.posts @requires under
            // users). Skipping here dropped stub/requires leftovers entirely.
            const memberType = schema.getType(concreteName);
            if (isObjectType(memberType) || isInterfaceType(memberType)) {
              const rootKey = fieldNode.alias?.value ?? fieldNode.name.value;
              for (const nestedSel of stampSkipIncludeOntoFields(
                flattenToFieldNodes(sel.selectionSet.selections, fragments),
                sel.directives,
              )) {
                if (!nestedSel.selectionSet || nestedSel.name.value === '__typename') {
                  continue;
                }
                const nestedFieldDef = memberType.getFields()[nestedSel.name.value];
                if (!nestedFieldDef) {
                  continue;
                }
                const nestedNamed = getNamedType(nestedFieldDef.type);
                if (!isObjectType(nestedNamed) && !isAbstractType(nestedNamed)) {
                  continue;
                }
                const nestedResponseKey = nestedSel.alias?.value ?? nestedSel.name.value;
                if (isObjectType(nestedNamed) && stitchingInfo.mergedTypes[nestedNamed.name]) {
                  const nestedFields = flattenToFieldNodes(
                    nestedSel.selectionSet.selections,
                    fragments,
                  );
                  const child = planMergedTypeFollowUps(
                    schema,
                    stitchingInfo,
                    nestedNamed.name,
                    p.owner,
                    nestedFields,
                    fragments,
                    planCtx.planVars,
                    [rootKey, nestedResponseKey],
                    planCtx,
                    incompleteReasons,
                  );
                  if (child) {
                    partialUnavailableFollowUps.push(child);
                  }
                } else if (isAbstractType(nestedNamed)) {
                  for (const concrete of schema.getPossibleTypes(nestedNamed)) {
                    if (!stitchingInfo.mergedTypes[concrete.name]) {
                      continue;
                    }
                    const forConcrete = collectFieldsForConcreteType(
                      nestedNamed,
                      concrete,
                      nestedSel.selectionSet,
                      fragments,
                      schema,
                    );
                    if (!forConcrete.length) {
                      continue;
                    }
                    const child = planMergedTypeFollowUps(
                      schema,
                      stitchingInfo,
                      concrete.name,
                      p.owner,
                      forConcrete,
                      fragments,
                      planCtx.planVars,
                      [rootKey, nestedResponseKey],
                      planCtx,
                      incompleteReasons,
                    );
                    if (child) {
                      partialUnavailableFollowUps.push(child);
                    }
                  }
                }
              }
            }
            continue;
          }
          // Stamp parent fragment @skip/@include onto remnant fields — the
          // inner selection is bare `{ name }` while the gate lives on
          // `... on Product @include(if: $a)`. Without this, absorb collapses
          // `$a`/`$b` hops that only differ by the spread directive.
          const remnantFields: FieldNode[] = [];
          const rootProvidesSS = stitchingInfo.mergedTypes[
            rootType.name
          ]?.providedSelectionsByField?.get(p.owner)?.[fieldName];
          // Provides / available at the concrete remnant level (siblings of `fn`).
          const providedAtConcrete = rootProvidesSS
            ? fieldNamesFromProvidesSelectionSet(rootProvidesSS, concreteName, schema)
            : new Set<string>();
          for (const fn of stampSkipIncludeOntoFields(
            flattenToFieldNodes(sel.selectionSet.selections, fragments),
            sel.directives,
          )) {
            if (fn.name.value === '__typename') {
              continue;
            }
            // Nested leaves covered by root @provides (Media.publisher.name) or
            // already on available must not re-fetch via owner Book hop.
            // Recurse so deep remnants survive under a covered composite name.
            const availableForArm = availableSelectionsForConcrete(p.available, concreteName);
            if (!isFieldCovered(fn.name.value, concreteName)) {
              const stripped = stripCoveredRemnantField(
                fn,
                availableForArm,
                providedAtConcrete,
                rootProvidesSS,
                concreteName,
                schema,
              );
              if (stripped) {
                remnantFields.push(stripped);
              }
              continue;
            }
            // Field already fetched — keep only nested type-conditioned remnants
            // and leaves not already provided/available.
            if (!fn.selectionSet) {
              continue;
            }
            const stripped = stripCoveredRemnantField(
              fn,
              availableForArm,
              providedAtConcrete,
              rootProvidesSS,
              concreteName,
              schema,
            );
            if (stripped) {
              remnantFields.push(stripped);
            }
          }
          if (!remnantFields.length) {
            continue;
          }
          // Prefer the partition that already fetched the parent field
          // (B @provides animals) as the entity source - hopping from A
          // overwrites animals with null under PUNISH_FOR_POOR_PLANS.
          let sourceOwner = p.owner;
          let bestScore = -1;
          for (const op of usedPartitions) {
            for (const a of op.available) {
              if (a.kind !== Kind.INLINE_FRAGMENT || a.typeCondition?.name.value !== concreteName) {
                continue;
              }
              const score = a.selectionSet.selections.length;
              if (score > bestScore) {
                bestScore = score;
                sourceOwner = op.owner;
              }
            }
          }
          // Deduplicate: only emit from the first unavailable we see once the
          // best source is known - skip if this partition isn't that source
          // and another partition already covers the concrete.
          if (bestScore >= 0 && sourceOwner !== p.owner) {
            continue;
          }
          const child = planMergedTypeFollowUps(
            schema,
            stitchingInfo,
            concreteName,
            sourceOwner,
            remnantFields,
            fragments,
            planCtx.planVars,
            [fieldNode.alias?.value ?? fieldNode.name.value],
            planCtx,
            incompleteReasons,
          );
          if (child) {
            partialUnavailableFollowUps.push(child);
          }
          continue;
        }
        if (sel.kind !== Kind.FIELD) {
          continue;
        }
        const rootKey = fieldNode.alias?.value ?? fieldNode.name.value;
        // Completely unavailable gateway-local field (Book.author @resolveTo).
        // Merged return types: planMergedTypeFollowUps -> appendNestedForFields
        // owns these Islands. Emitting here too duplicates the Island (Task.user
        // dataloader: second batch sees undefined ids).
        if (
          returnTypeName &&
          !availNames.has(sel.name.value) &&
          isLocalField(stitchingInfo.localFields, returnTypeName, sel.name.value)
        ) {
          if (!stitchingInfo.mergedTypes[returnTypeName]) {
            partialUnavailableFollowUps.push(
              planLocalFieldIsland(
                schema,
                stitchingInfo,
                returnTypeName,
                sel,
                fragments,
                variableValues,
                [rootKey],
                planCtx,
                incompleteReasons,
              ),
            );
          }
          continue;
        }
        if (!sel.selectionSet) {
          continue;
        }
        if (!availNames.has(sel.name.value)) {
          continue;
        }
        const parentFields =
          isObjectType(returnType) || isInterfaceType(returnType)
            ? returnType.getFields()
            : undefined;
        const field = parentFields?.[sel.name.value];
        if (!field) {
          continue;
        }
        const namedReturn = getNamedType(field.type);
        if (!isAbstractType(namedReturn) && !isObjectType(namedReturn)) {
          continue;
        }
        const nestedResponseKey = sel.alias?.value ?? sel.name.value;
        if (isAbstractType(namedReturn)) {
          // @interfaceObject parent (Media on C): hop on the interface type
          // first - concrete Video has no edge from C, but Media -> A does.
          const absMerged = stitchingInfo.mergedTypes[namedReturn.name];
          if (absMerged?.targetSubschemas != null && absMerged.targetSubschemas.size > 0) {
            const child = planMergedTypeFollowUps(
              schema,
              stitchingInfo,
              namedReturn.name,
              p.owner,
              [],
              fragments,
              planCtx.planVars,
              [rootKey, nestedResponseKey],
              planCtx,
              incompleteReasons,
              sel.selectionSet.selections,
            );
            if (child) {
              partialUnavailableFollowUps.push(child);
              // Union/abstract merge keys are not fields on the union SDL —
              // request them under this field from local concretes (StubMajor.id).
              // Unions only allow __typename as bare fields — wrap keys in
              // inline fragments per local member that exposes them.
              const bridgeSelections: SelectionNode[] = [];
              const seenBridge = new Set<string>();
              const addKeyField = (name: string) => {
                if (name === '__typename') {
                  return;
                }
                const keyField: FieldNode = {
                  kind: Kind.FIELD,
                  name: { kind: Kind.NAME, value: name },
                };
                if (isUnionType(namedReturn)) {
                  for (const concrete of schema.getPossibleTypes(namedReturn)) {
                    if (!fieldAvailableOnSubschema(p.owner, concrete.name, name)) {
                      continue;
                    }
                    const bridgeKey = `${concrete.name}:${name}`;
                    if (seenBridge.has(bridgeKey)) {
                      continue;
                    }
                    seenBridge.add(bridgeKey);
                    bridgeSelections.push({
                      kind: Kind.INLINE_FRAGMENT,
                      typeCondition: {
                        kind: Kind.NAMED_TYPE,
                        name: { kind: Kind.NAME, value: concrete.name },
                      },
                      selectionSet: selectionSetOf([keyField]),
                    });
                  }
                  return;
                }
                if (seenBridge.has(name)) {
                  return;
                }
                // Remaining abstract case is interface (unions returned above).
                const localOk = schema
                  .getPossibleTypes(namedReturn)
                  .some(c => fieldAvailableOnSubschema(p.owner, c.name, name));
                if (!localOk) {
                  return;
                }
                seenBridge.add(name);
                bridgeSelections.push(keyField);
              };
              for (const ss of absMerged.selectionSets.values()) {
                for (const k of ss.selections) {
                  if (k.kind === Kind.FIELD) {
                    addKeyField(k.name.value);
                  }
                }
              }
              if (bridgeSelections.length) {
                nestedMergeKeyBridges.push({
                  kind: Kind.FIELD,
                  name: sel.name,
                  alias: sel.alias,
                  selectionSet: selectionSetOf(bridgeSelections),
                });
              }
              continue;
            }
          }
          for (const concrete of schema.getPossibleTypes(namedReturn)) {
            if (!stitchingInfo.mergedTypes[concrete.name]) {
              continue;
            }
            const forConcrete = collectFieldsForConcreteType(
              namedReturn,
              concrete,
              sel.selectionSet,
              fragments,
              schema,
            );
            if (!forConcrete.length) {
              continue;
            }
            const child = planMergedTypeFollowUps(
              schema,
              stitchingInfo,
              concrete.name,
              p.owner,
              forConcrete,
              fragments,
              planCtx.planVars,
              [rootKey, nestedResponseKey],
              planCtx,
              incompleteReasons,
            );
            if (child) {
              partialUnavailableFollowUps.push(child);
            }
          }
        } else if (isObjectType(namedReturn) && stitchingInfo.mergedTypes[namedReturn.name]) {
          // Nested object remainder. Prefer a parent-entity hop (Hive QP:
          // Book ← author { name }), not a hop onto a non-merged child type.
          // Strip leaves already fetched under this field on available / @provides.
          // Recurse into composites so deep remnants survive (typeMerging
          // chirps.author.email; optimizations viewer…source.author.name).
          const rootProvidesSS = stitchingInfo.mergedTypes[
            rootType.name
          ]?.providedSelectionsByField?.get(p.owner)?.[fieldName];
          const nestedProvidesSs = getNestedProvidesSelectionSet(
            {
              parentTypeName: rootType.name,
              parentFieldName: fieldName,
              providedSelectionSet: rootProvidesSS,
            },
            sel.name.value,
            returnTypeName ?? undefined,
            schema,
          );
          const providedNested = nestedProvidesSs
            ? fieldNamesFromProvidesSelectionSet(nestedProvidesSs)
            : new Set<string>();
          const availableUnderSel = selectionsUnderFieldName(p.available, sel.name.value);
          const nestedFields: FieldNode[] = [];
          for (const f of flattenToFieldNodes(sel.selectionSet.selections, fragments)) {
            const stripped = stripCoveredRemnantField(
              f,
              availableUnderSel,
              providedNested,
              nestedProvidesSs,
              returnTypeName ?? undefined,
              schema,
            );
            if (stripped) {
              nestedFields.push(stripped);
            }
          }
          if (!nestedFields.some(f => f.name.value !== '__typename')) {
            continue;
          }
          const parentHop = planMergedTypeFollowUps(
            schema,
            stitchingInfo,
            namedReturn.name,
            p.owner,
            nestedFields,
            fragments,
            planCtx.planVars,
            [rootKey, nestedResponseKey],
            planCtx,
            incompleteReasons,
          );
          if (parentHop) {
            partialUnavailableFollowUps.push(parentHop);
            continue;
          }
          // parent-entity-call: Category.details is only reachable via Product
          // on C - delegationPlanBuilder returns empty for Category/Product
          // from A. Scan subgraphs for an entity that can satisfy the nested
          // path (Hive: Product -> C { category { details } }).
          if (
            returnTypeName &&
            stitchingInfo.mergedTypes[returnTypeName] &&
            sel.kind === Kind.FIELD
          ) {
            const enclosingHop = planParentEntityNestedHop(
              stitchingInfo,
              returnTypeName,
              p.owner,
              sel,
              [rootKey],
              fragments,
            );
            if (enclosingHop) {
              partialUnavailableFollowUps.push(enclosingHop);
              continue;
            }
          }
          // Fall back: deeper merged child (categories.subCategories { name }).
          for (const nestedFn of nestedFields) {
            if (!nestedFn.selectionSet) {
              continue;
            }
            const nestedFieldDef = namedReturn.getFields()[nestedFn.name.value];
            if (!nestedFieldDef) {
              continue;
            }
            const nestedNamed = getNamedType(nestedFieldDef.type);
            if (!isObjectType(nestedNamed) && !isAbstractType(nestedNamed)) {
              continue;
            }
            if (!stitchingInfo.mergedTypes[nestedNamed.name]) {
              continue;
            }
            const deepFields = flattenToFieldNodes(nestedFn.selectionSet.selections, fragments);
            if (isAbstractType(nestedNamed)) {
              for (const concrete of schema.getPossibleTypes(nestedNamed)) {
                if (!stitchingInfo.mergedTypes[concrete.name]) {
                  continue;
                }
                const forConcrete = collectFieldsForConcreteType(
                  nestedNamed,
                  concrete,
                  nestedFn.selectionSet,
                  fragments,
                  schema,
                );
                if (!forConcrete.length) {
                  continue;
                }
                const child = planMergedTypeFollowUps(
                  schema,
                  stitchingInfo,
                  concrete.name,
                  p.owner,
                  forConcrete,
                  fragments,
                  planCtx.planVars,
                  [rootKey, nestedResponseKey, nestedFn.alias?.value ?? nestedFn.name.value],
                  planCtx,
                  incompleteReasons,
                );
                if (child) {
                  partialUnavailableFollowUps.push(child);
                }
              }
            } else {
              const child = planMergedTypeFollowUps(
                schema,
                stitchingInfo,
                nestedNamed.name,
                p.owner,
                deepFields,
                fragments,
                planCtx.planVars,
                [rootKey, nestedResponseKey, nestedFn.alias?.value ?? nestedFn.name.value],
                planCtx,
                incompleteReasons,
              );
              if (child) {
                partialUnavailableFollowUps.push(child);
              }
            }
          }
        }
      }

      // @provides leaves kept in `available` but absent from the subgraph SDL
      // (Book.price under samePriceProduct @provides): still plan the unique
      // owner hop so execute can fill if provides re-injection is skipped.
      const rootKey = fieldNode.alias?.value ?? fieldNode.name.value;
      const providesFollowUpFields = (sels: readonly SelectionNode[]): FieldNode[] => {
        const out: FieldNode[] = [];
        for (const s of sels) {
          if (s.kind !== Kind.FIELD || s.name.value === '__typename' || !s.selectionSet) {
            continue;
          }
          out.push(s);
        }
        return out;
      };
      for (const sel of p.available) {
        const parentFields: FieldNode[] = [];
        let typeCond: string | null = null;
        if (sel.kind === Kind.FIELD && sel.selectionSet) {
          parentFields.push(sel);
        } else if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
          typeCond = sel.typeCondition?.name.value ?? null;
          parentFields.push(...providesFollowUpFields(sel.selectionSet.selections));
        }
        for (const fieldSel of parentFields) {
          const enclosingTypeName = typeCond ?? returnTypeName;
          if (!enclosingTypeName) {
            continue;
          }
          const enclosingType = schema.getType(enclosingTypeName);
          if (!isObjectType(enclosingType) && !isInterfaceType(enclosingType)) {
            continue;
          }
          const fieldDef = enclosingType.getFields()[fieldSel.name.value];
          if (!fieldDef?.type || !fieldSel.selectionSet) {
            continue;
          }
          const namedReturn = getNamedType(fieldDef.type);
          if (!isObjectType(namedReturn) && !isAbstractType(namedReturn)) {
            continue;
          }
          const nestedResponseKey = fieldSel.alias?.value ?? fieldSel.name.value;
          const childPath = [rootKey, nestedResponseKey];
          if (isObjectType(namedReturn) && stitchingInfo.mergedTypes[namedReturn.name]) {
            // Nested leaves covered by this root field's @provides (e.g.
            // Query.media `... on Book { publisher { name } }`) are already on
            // the providing hop — do not schedule an owner fill hop for them.
            const rootProvidesSS = stitchingInfo.mergedTypes[
              rootType.name
            ]?.providedSelectionsByField?.get(p.owner)?.[fieldName];
            const nestedProvidesSs = getNestedProvidesSelectionSet(
              {
                parentTypeName: rootType.name,
                parentFieldName: fieldName,
                providedSelectionSet: rootProvidesSS,
              },
              fieldSel.name.value,
              enclosingTypeName,
              schema,
            );
            const providedNested = nestedProvidesSs
              ? fieldNamesFromProvidesSelectionSet(nestedProvidesSs)
              : new Set<string>();
            const externalLeaves = flattenToFieldNodes(
              fieldSel.selectionSet.selections,
              fragments,
            ).filter(
              fn =>
                fn.name.value !== '__typename' &&
                !providedNested.has(fn.name.value) &&
                !fieldAvailableOnSubschema(p.owner, namedReturn.name, fn.name.value),
            );
            if (!externalLeaves.length) {
              continue;
            }
            const child = planMergedTypeFollowUps(
              schema,
              stitchingInfo,
              namedReturn.name,
              p.owner,
              externalLeaves,
              fragments,
              planCtx.planVars,
              childPath,
              planCtx,
              incompleteReasons,
            );
            if (child) {
              partialUnavailableFollowUps.push(child);
            }
          } else if (isAbstractType(namedReturn)) {
            for (const concrete of schema.getPossibleTypes(namedReturn)) {
              if (!stitchingInfo.mergedTypes[concrete.name]) {
                continue;
              }
              const forConcrete = collectFieldsForConcreteType(
                namedReturn,
                concrete,
                fieldSel.selectionSet,
                fragments,
                schema,
              ).filter(
                fn =>
                  fn.name.value !== '__typename' &&
                  !fieldAvailableOnSubschema(p.owner, concrete.name, fn.name.value),
              );
              if (!forConcrete.length) {
                continue;
              }
              const child = planMergedTypeFollowUps(
                schema,
                stitchingInfo,
                concrete.name,
                p.owner,
                forConcrete,
                fragments,
                planCtx.planVars,
                childPath,
                planCtx,
                incompleteReasons,
              );
              if (child) {
                partialUnavailableFollowUps.push(child);
              }
            }
          }
        }
      }
    }
  }

  const nestedPrereqNode = (): StitchPlanNode | null => {
    if (!partialUnavailableFollowUps.length) {
      return null;
    }
    return partialUnavailableFollowUps.length === 1
      ? partialUnavailableFollowUps[0]!
      : { kind: 'Parallel' as const, nodes: partialUnavailableFollowUps };
  };

  /**
   * Hive QP orders key-providing nested hops (Product.pid via LINK) before
   * parent-entity hops that need those keys (ProductList -> LIST). Sequence:
   * root -> nested prereqs -> parent follow-ups.
   */
  const sequenceRootFollowUps = (
    rooted: StitchPlanNode,
    followUp: StitchPlanNode | null,
  ): StitchPlanNode => {
    let withKeys = rooted;
    if (nestedMergeKeyBridges.length) {
      withKeys = injectSelectionsIntoRootFetches(rooted, nestedMergeKeyBridges);
    }
    const parts: StitchPlanNode[] = [withKeys];
    const prereq = nestedPrereqNode();
    if (prereq) {
      parts.push(prereq);
    }
    if (followUp) {
      parts.push(followUp);
    }
    return parts.length === 1 ? parts[0]! : { kind: 'Sequence', nodes: parts };
  };

  // Interface/union returns:
  // - @interfaceObject (NodeWithName): plan entity hops on the interface type
  //   when it has targetSubschemas; concrete fields go as `... on User { age }`.
  // - Product-style interfaces with empty targets: fan out per concrete type.
  if (
    returnType &&
    isAbstractType(returnType) &&
    fieldNode.selectionSet &&
    (isInterfaceType(returnType) || isUnionType(returnType))
  ) {
    const absMerged = stitchingInfo.mergedTypes[returnType.name];
    const interfaceHasTargets =
      absMerged?.targetSubschemas != null && absMerged.targetSubschemas.size > 0;

    // Unions with merge entry points (e.g. Major @merge) need the same
    // abstract-type hop as interface-objects: plan on the union itself and
    // pass `... on Member` fragments as extraSelections. Concrete-only fan-out
    // fails when members like MajorSuccess have no targetSubschemas from the
    // stub source (StubMajor), while Major.delegationPlanBuilder still hops.
    if (interfaceHasTargets && (isInterfaceType(returnType) || isUnionType(returnType))) {
      const interfaceFields: FieldNode[] = [];
      const concreteFragments: SelectionNode[] = [];
      let clientHasConcreteFragments = false;
      for (const sel of fieldNode.selectionSet.selections) {
        if (sel.kind === Kind.FIELD) {
          if (sel.name.value !== '__typename' && !isFieldCovered(sel.name.value, returnType.name)) {
            interfaceFields.push(sel);
          }
        } else if (sel.kind === Kind.INLINE_FRAGMENT) {
          const cond = sel.typeCondition?.name.value;
          if (!cond) {
            continue;
          }
          if (cond !== returnType.name) {
            clientHasConcreteFragments = true;
          }
          const nested = stampSkipIncludeOntoFields(
            flattenToFieldNodes(sel.selectionSet.selections, fragments),
            sel.directives,
          ).filter(fn => fn.name.value !== '__typename' && !isFieldCovered(fn.name.value, cond));
          if (!nested.length) {
            // Still keep a typename probe so Cast can resolve Admin vs Regular
            // when the interface-object root already covered every field.
            if (cond !== returnType.name) {
              concreteFragments.push({
                ...sel,
                selectionSet: selectionSetOf([TYPENAME_FIELD]),
              });
            }
            continue;
          }
          if (cond === returnType.name) {
            interfaceFields.push(...nested);
          } else {
            concreteFragments.push({
              ...sel,
              selectionSet: selectionSetOf(nested),
            });
          }
        } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
          const fragment = fragments[sel.name.value];
          if (!fragment) {
            continue;
          }
          const cond = fragment.typeCondition.name.value;
          const spreadGates = [...(fragment.directives ?? []), ...(sel.directives ?? [])];
          if (cond !== returnType.name) {
            clientHasConcreteFragments = true;
            const nested = stampSkipIncludeOntoFields(
              flattenToFieldNodes(fragment.selectionSet.selections, fragments),
              spreadGates,
            ).filter(fn => fn.name.value !== '__typename' && !isFieldCovered(fn.name.value, cond));
            if (!nested.length) {
              concreteFragments.push({
                kind: Kind.INLINE_FRAGMENT,
                typeCondition: fragment.typeCondition,
                selectionSet: selectionSetOf([TYPENAME_FIELD]),
              });
              continue;
            }
            concreteFragments.push({
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: fragment.typeCondition,
              selectionSet: selectionSetOf(nested),
            });
            continue;
          }
          // Fragment on the interface itself (e.g. `fragment NodeFields on Node {
          //   ... on Leaf { extra } }`): re-visit selections so nested
          // concrete inline fragments keep their type conditions instead of
          // being flattened onto the interface.
          for (const inner of fragment.selectionSet.selections) {
            if (inner.kind === Kind.FIELD) {
              if (
                inner.name.value !== '__typename' &&
                !isFieldCovered(inner.name.value, returnType.name)
              ) {
                interfaceFields.push(...stampSkipIncludeOntoFields([inner], spreadGates));
              }
            } else if (inner.kind === Kind.INLINE_FRAGMENT) {
              const innerCond = inner.typeCondition?.name.value;
              if (!innerCond) {
                continue;
              }
              if (innerCond !== returnType.name) {
                clientHasConcreteFragments = true;
              }
              const nested = stampSkipIncludeOntoFields(
                flattenToFieldNodes(inner.selectionSet.selections, fragments),
                [...spreadGates, ...(inner.directives ?? [])],
              ).filter(
                fn => fn.name.value !== '__typename' && !isFieldCovered(fn.name.value, innerCond),
              );
              if (!nested.length) {
                if (innerCond !== returnType.name) {
                  concreteFragments.push({
                    ...inner,
                    selectionSet: selectionSetOf([TYPENAME_FIELD]),
                  });
                }
                continue;
              }
              if (innerCond === returnType.name) {
                interfaceFields.push(...nested);
              } else {
                concreteFragments.push({
                  ...inner,
                  selectionSet: selectionSetOf(nested),
                });
              }
            } else if (inner.kind === Kind.FRAGMENT_SPREAD) {
              // Nested spreads (NodeFields -> LeafFields on Leaf): one level deep.
              const nestedFrag = fragments[inner.name.value];
              if (!nestedFrag) {
                continue;
              }
              const nestedCond = nestedFrag.typeCondition.name.value;
              if (nestedCond !== returnType.name) {
                clientHasConcreteFragments = true;
              }
              const nested = stampSkipIncludeOntoFields(
                flattenToFieldNodes(nestedFrag.selectionSet.selections, fragments),
                [...spreadGates, ...(nestedFrag.directives ?? []), ...(inner.directives ?? [])],
              ).filter(
                fn => fn.name.value !== '__typename' && !isFieldCovered(fn.name.value, nestedCond),
              );
              if (!nested.length) {
                if (nestedCond !== returnType.name) {
                  concreteFragments.push({
                    kind: Kind.INLINE_FRAGMENT,
                    typeCondition: nestedFrag.typeCondition,
                    selectionSet: selectionSetOf([TYPENAME_FIELD]),
                  });
                }
                continue;
              }
              if (nestedCond === returnType.name) {
                interfaceFields.push(...nested);
              } else {
                concreteFragments.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: nestedFrag.typeCondition,
                  selectionSet: selectionSetOf(nested),
                });
              }
            }
          }
        }
      }
      // Expand requires bridges for interface fields onto the root Fetch.
      const bridgeFragments: SelectionNode[] = [];
      if (interfaceFields.length) {
        const withDeps = expandFieldDependencies(
          schema,
          stitchingInfo,
          planCtx,
          returnType.name,
          interfaceFields,
          fragments,
        );
        const bridge = withDeps.filter(
          fn =>
            !isFieldCovered(fn.name.value, returnType.name) &&
            !interfaceFields.some(m => m.name.value === fn.name.value) &&
            fieldAvailableOnSubschema(primary, returnType.name, fn.name.value),
        );
        for (const b of bridge) {
          markCovered(b.name.value, returnType.name);
          bridgeFragments.push(b);
        }
      }

      let rooted = rootNode;
      if (bridgeFragments.length) {
        rooted = injectSelectionsIntoRootFetches(rootNode, bridgeFragments);
      }

      let child = planMergedTypeFollowUps(
        schema,
        stitchingInfo,
        returnType.name,
        primary,
        interfaceFields,
        fragments,
        variableValues,
        [responseKey],
        planCtx,
        incompleteReasons,
        concreteFragments,
      );

      // Interface-object roots often already own every selected field; still hop
      // to a concrete-implementer subgraph so `... on Admin` can discriminate.
      if (
        !child &&
        clientHasConcreteFragments &&
        isInterfaceObjectOwner(primary, returnType, schema)
      ) {
        const concreteOwner = findConcreteImplementerSubschema(
          absMerged,
          primary,
          returnType,
          schema,
        );
        if (concreteOwner) {
          child = {
            kind: 'Fetch',
            subschema: concreteOwner,
            entityTypeName: returnType.name,
            selectionSet: ensureTypename(selectionSetOf([])),
            flattenPaths: [[responseKey]],
          };
        }
      }

      // Also resolve concrete __typename when the client explicitly asks for it
      // on an interface-object (Account.__typename -> Admin/Regular via subgraph A).
      const clientRequestsTypename = fieldNode.selectionSet.selections.some(
        sel => sel.kind === Kind.FIELD && sel.name.value === '__typename',
      );
      if (!child && clientRequestsTypename && isInterfaceObjectOwner(primary, returnType, schema)) {
        const concreteOwner = findConcreteImplementerSubschema(
          absMerged,
          primary,
          returnType,
          schema,
        );
        if (concreteOwner) {
          child = {
            kind: 'Fetch',
            subschema: concreteOwner,
            entityTypeName: returnType.name,
            selectionSet: ensureTypename(selectionSetOf([])),
            flattenPaths: [[responseKey]],
          };
        }
      }

      if (child) {
        const keySels = mergeKeySelectionsForType(
          absMerged!,
          primary,
          returnType.name,
          coveredNames,
        );
        const withKeys = keySels.length
          ? injectSelectionsIntoRootFetches(rooted, keySels, {
              stitchingInfo,
              gatewaySchema: schema,
              parentTypeName: returnType.name,
            })
          : rooted;
        return sequenceRootFollowUps(withKeys, child);
      }
      return sequenceRootFollowUps(rooted, null);
    }

    const concreteFollowUps: StitchPlanNode[] = [];
    const bridgeFragments: SelectionNode[] = [];
    for (const concrete of schema.getPossibleTypes(returnType)) {
      if (!stitchingInfo.mergedTypes[concrete.name]) {
        continue;
      }
      const forConcrete = collectFieldsForConcreteType(
        returnType,
        concrete,
        fieldNode.selectionSet,
        fragments,
        schema,
      );
      const missing = forConcrete.filter(
        fn => fn.name.value !== '__typename' && !isFieldCovered(fn.name.value, concrete.name),
      );
      if (!missing.length) {
        continue;
      }
      const withDeps = expandFieldDependencies(
        schema,
        stitchingInfo,
        planCtx,
        concrete.name,
        missing,
        fragments,
      );
      const bridge = withDeps.filter(
        fn =>
          fn.name.value !== '__typename' &&
          !isFieldCovered(fn.name.value, concrete.name) &&
          !missing.some(m => m.name.value === fn.name.value) &&
          fieldAvailableOnSubschema(primary, concrete.name, fn.name.value),
      );
      // Only inject concrete fragments that the subgraph can spread under the
      // abstract parent (Hive QP never sends `... on Oven` under Node on A).
      if (bridge.length && canSpreadOnSubschema(primary, returnType.name, concrete.name)) {
        bridgeFragments.push({
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: {
            kind: Kind.NAMED_TYPE,
            name: { kind: Kind.NAME, value: concrete.name },
          },
          selectionSet: selectionSetOf(bridge),
        });
        // Do not add type-conditioned bridge fields to the shared coveredNames
        // set - Book.dimensions must not suppress Magazine.dimensions.
      }
      const child = planMergedTypeFollowUps(
        schema,
        stitchingInfo,
        concrete.name,
        primary,
        missing,
        fragments,
        variableValues,
        [responseKey],
        planCtx,
        incompleteReasons,
      );
      if (child) {
        concreteFollowUps.push(child);
      }
    }

    let rooted = rootNode;
    if (bridgeFragments.length) {
      rooted = injectSelectionsIntoRootFetches(rootNode, bridgeFragments, {
        stitchingInfo,
        gatewaySchema: schema,
        parentTypeName: returnType.name,
      });
    }

    if (concreteFollowUps.length === 1) {
      return sequenceRootFollowUps(rooted, concreteFollowUps[0]!);
    }
    if (concreteFollowUps.length > 1) {
      return sequenceRootFollowUps(rooted, {
        kind: 'Parallel',
        nodes: concreteFollowUps,
      });
    }
    return sequenceRootFollowUps(rooted, null);
  }

  const followUpFieldNodes = requested.filter(fn => !isFieldCovered(fn.name.value, returnTypeName));

  if (returnTypeName && stitchingInfo.mergedTypes[returnTypeName] && followUpFieldNodes.length) {
    // Inject @requires / merge-key bridges onto the root Fetch even when the
    // parent field name is already covered (e.g. client asked for
    // `data { __typename }` but requirer needs `data { foo ... on Bar { … } }`).
    // Duplicate field names are fine - execute/collectFields merges them.
    // Nested key fields not owned by the root subgraph (Product.pid on
    // PRODUCTS) are stripped - Hive fetches them via an earlier entity hop.
    let rooted = rootNode;
    const withDeps = expandFieldDependencies(
      schema,
      stitchingInfo,
      planCtx,
      returnTypeName,
      followUpFieldNodes,
      fragments,
    );
    const bridges = withDeps.filter(
      fn =>
        fn.name.value !== '__typename' &&
        !followUpFieldNodes.some(m => m.name.value === fn.name.value) &&
        fieldAvailableOnSubschema(primary, returnTypeName, fn.name.value),
    );
    if (bridges.length) {
      rooted = injectSelectionsIntoRootFetches(rooted, bridges, {
        stitchingInfo,
        gatewaySchema: schema,
        parentTypeName: returnTypeName,
      });
    }

    let followUp = planMergedTypeFollowUps(
      schema,
      stitchingInfo,
      returnTypeName,
      primary,
      followUpFieldNodes,
      fragments,
      variableValues,
      [responseKey],
      planCtx,
      incompleteReasons,
    );
    // Keyless nested Query/Mutation: no entity resolvers, so plan Islands that
    // re-delegate cross-schema root fields onto the parent (nestedRootTypes).
    if (
      !followUp &&
      returnType &&
      isObjectType(returnType) &&
      (returnType === schema.getQueryType() || returnType === schema.getMutationType())
    ) {
      const nestedRootIslands = planNestedRootTypeIslands(
        schema,
        stitchingInfo,
        returnTypeName,
        followUpFieldNodes,
        fragments,
        variableValues,
        [responseKey],
        planCtx,
        incompleteReasons,
      );
      if (nestedRootIslands.length === 1) {
        followUp = nestedRootIslands[0]!;
      } else if (nestedRootIslands.length > 1) {
        followUp = { kind: 'Sequence', nodes: nestedRootIslands };
      }
    }
    return sequenceRootFollowUps(rooted, followUp);
  }

  // Non-merged object returns still need gateway-local field Islands
  // (additionalResolvers with selectionSet deps). Otherwise the root Fetch
  // returns raw subgraph values, projection strips dep fields (`age`), and
  // graphql-js re-invokes the local resolve without them.
  if (
    returnTypeName &&
    returnType &&
    (isObjectType(returnType) || isInterfaceType(returnType)) &&
    withDeps.length
  ) {
    // withDeps are FieldNodes (SelectionNodes); FromSelections still handles
    // abstract parents via the concrete-owner fallback inside planLocalFieldIslands.
    const localIslands = planLocalFieldIslandsFromSelections(
      schema,
      stitchingInfo,
      returnTypeName,
      withDeps,
      fragments,
      variableValues,
      [responseKey],
      planCtx,
      incompleteReasons,
    );
    if (localIslands.length) {
      const followUp: StitchPlanNode =
        localIslands.length === 1 ? localIslands[0]! : { kind: 'Parallel', nodes: localIslands };
      return sequenceRootFollowUps(rootNode, followUp);
    }
  }

  return sequenceRootFollowUps(rootNode, null);
}

/**
 * Build a stitch plan for one operation. Caller extracts `operation` /
 * `fragments` from the document. Variable-independent: root `@skip`/`@include`
 * become hop `runIf` gates (with plan-time vars forced so every selection stays
 * present). Progressive override uses `activeLabels` only.
 */
export function buildStitchPlan(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  activeLabels?: Iterable<string> | null,
): StitchPlan {
  const incompleteReasons: string[] = [];
  const stitchingInfo = getStitchingInfo(schema);

  if (!stitchingInfo) {
    return {
      operation,
      fragments,
      root: EMPTY_PARALLEL,
      variableDefaults: collectVariableDefaults(operation, schema),
      incomplete: true,
      incompleteReasons: ['Schema is not a stitched schema'],
    };
  }

  // Mutation `@pubsubPublish`: collect plan descriptors + inject entity keys
  // into the planning operation (hop documents). Client request doc stays as is.
  const preparedPublish = prepareMutationPubSubPublishPlan(schema, operation, fragments);
  const planningOperation = preparedPublish.planningOperation;
  const planningFragments = preparedPublish.planningFragments;

  // Subscription `@resolveTo(pubsubTopic:)` is planned as Subscription;
  // other subscription roots still fall back to schema execute in the executor.

  // Abstract / interface / union selections are planned (inline fragments on
  // root + entity hops on concrete members). Do not mark incomplete solely for
  // abstracts - Cast/Flatten gaps must fail at execute so we fix plan quality.

  // Labels-only bag (not full request context) for override handlers.
  // Always set so progressive-override field handlers run; empty Set = all labels off.
  const planCtx: PlanCtx = {
    schema,
    context: {
      [OVERRIDE_LABELS_CONTEXT_KEY]: activeLabels != null ? activeLabels : new Set<string>(),
    },
    planVars: Object.create(null),
    operation: planningOperation,
    fragments: planningFragments,
    fieldNodesByFieldOverlay: Object.create(null),
    resolveToRssRemaps: new Map(),
    ...(preparedPublish.publish?.didInjectKeys
      ? {
          pubsubPublishInject: {
            keyAliasPrefix: preparedPublish.publish.keyAliasPrefix,
            typenameAlias: preparedPublish.publish.typenameAlias,
          },
        }
      : {}),
  };
  try {
    const plan = buildCompletePlan(
      schema,
      stitchingInfo,
      planningOperation,
      planningFragments,
      {},
      incompleteReasons,
      planCtx,
    );
    // Hop Fetches already carry injected selections. Keep the client operation
    // and fragments on the plan so projection never re-synthesizes inject aliases.
    plan.operation = operation;
    plan.fragments = fragments;
    if (preparedPublish.publish) {
      plan.publish = preparedPublish.publish;
    }
    return plan;
  } catch (err) {
    const reason =
      err instanceof Error
        ? `Plan build failed: ${err.message}`
        : `Plan build failed: ${String(err)}`;
    return {
      operation,
      fragments,
      root: EMPTY_PARALLEL,
      variableDefaults: collectVariableDefaults(operation, schema),
      incomplete: true,
      incompleteReasons: incompleteReasons.length ? incompleteReasons : [reason],
      ...(preparedPublish.publish ? { publish: preparedPublish.publish } : {}),
    };
  }
}

/**
 * Stable subschema identity for Fetch coalesce/union keys.
 * Named subschemas (federation clones) keep `name` so same-name computed
 * isolation can still union. Unnamed stitch fixtures must not collapse to
 * `''` — products+inventory Product hops would share `|Product|` and
 * `tryUnionEntityFetches` would drop the products hop.
 */
const anonSubschemaIds = new WeakMap<object, string>();
let anonSubschemaSeq = 0;
function subschemaIdentityKey(subschema: { name?: string | null }): string {
  if (subschema.name) {
    // Prefix named keys so they cannot collide with generated unnamed ids.
    return `named:${subschema.name}`;
  }
  let id = anonSubschemaIds.get(subschema as object);
  if (!id) {
    // Disjoint from explicit names (including a subschema literally named
    // `anon:1` / `named:…`).
    id = `unnamed:${++anonSubschemaSeq}`;
    anonSubschemaIds.set(subschema as object, id);
  }
  return id;
}

/**
 * Object-identity ids for Fetch merge / exact-dedupe grouping. Named
 * `subschemaIdentityKey` collapses same-name clones; seenExact / lift must
 * keep those clones (and distinct runIf gates) separate.
 */
const mergeSubschemaObjectIds = new WeakMap<object, string>();
let mergeSubschemaObjectSeq = 0;
function subschemaObjectId(subschema: object): string {
  let id = mergeSubschemaObjectIds.get(subschema);
  if (!id) {
    id = `obj:${++mergeSubschemaObjectSeq}`;
    mergeSubschemaObjectIds.set(subschema, id);
  }
  return id;
}

/** Stable fingerprint of client field args for resolveToWrite coalesce keys. */
function clientFieldArgsIdentity(fieldNode: FieldNode | undefined): string {
  if (!fieldNode?.arguments?.length) {
    return '';
  }
  return JSON.stringify(fieldNode.arguments.map(a => [a.name.value, a.value]));
}

/**
 * Stable identity for coalescing sibling/adjacent Fetches (includes path).
 * Uses subschema object identity + runIf so same-name clones or distinct
 * gates are not dropped by Parallel `seenExact` before entityBatchKey.
 *
 * @internal Exported for resolveToWrite coalesce regressions.
 */
export function coalesceFetchKey(node: Extract<StitchPlanNode, { kind: 'Fetch' }>): string | null {
  const sub = subschemaObjectId(node.subschema as object);
  const gate = runIfKey(node.runIf);
  const paths = node.flattenPaths;
  if (node.entityTypeName && paths?.length) {
    return `e:${sub}:${node.entityTypeName}:${paths.map(p => p.join('\0')).join('/')}|${gate}`;
  }
  if (node.rootField) {
    const rk = node.rootField.alias?.value ?? node.rootField.name.value;
    let key = `r:${sub}:${rk}|${gate}`;
    // resolveToWrite hops share the remote root field name but write distinct
    // gateway contracts (response key / args maps / client arg values / path).
    if (node.resolveToWrite) {
      key += `|rtw:${node.resolveToWrite.responseKey}:${node.parentTypeName ?? ''}:${(paths ?? [])
        .map(p => p.join('\0'))
        .join('/')}:${JSON.stringify(node.resolveToWrite.argsFromParent ?? null)}:${JSON.stringify(
        node.resolveToWrite.argsFromFieldArgs ?? null,
      )}:${JSON.stringify(node.resolveToWrite.sourceArgTemplates ?? null)}:${clientFieldArgsIdentity(
        node.resolveToWrite.clientFieldNode,
      )}:${node.resolveToWrite.resultPath ?? ''}:${node.resolveToWrite.operation ?? ''}${typeGuardsKey(node.parentTypeGuard, node.ancestorTypeGuards)}`;
    }
    return key;
  }
  return null;
}

/**
 * Directive fingerprint for Fetch absorb keys. Names alone collide
 * (`@include(if: $a)` vs `$b`); include argument ASTs.
 */
function directivesIdentity(directives: readonly DirectiveNode[] | undefined): string {
  if (!directives?.length) {
    return '';
  }
  return JSON.stringify(
    directives.map(d => [d.name.value, (d.arguments ?? []).map(a => [a.name.value, a.value])]),
  );
}

function selectionIdentity(sel: SelectionNode): string {
  if (sel.kind === Kind.FIELD) {
    const args = sel.arguments?.length
      ? JSON.stringify(sel.arguments.map(a => [a.name.value, a.value]))
      : '';
    const dirs = directivesIdentity(sel.directives);
    const nested = sel.selectionSet ? `{${selectionSetKey(sel.selectionSet)}}` : '';
    return `f:${sel.alias?.value ?? ''}:${sel.name.value}:${args}:${dirs}${nested}`;
  }
  if (sel.kind === Kind.INLINE_FRAGMENT) {
    const dirs = directivesIdentity(sel.directives);
    return `i:${sel.typeCondition?.name.value ?? ''}:${dirs}{${selectionSetKey(sel.selectionSet)}}`;
  }
  if (sel.kind === Kind.FRAGMENT_SPREAD) {
    const dirs = directivesIdentity(sel.directives);
    return `s:${sel.name.value}:${dirs}`;
  }
  return '?';
}

function selectionSetKey(ss: SelectionSetNode): string {
  return ss.selections.map(selectionIdentity).join(',');
}

/**
 * Batch key ignores flatten path - same entity selection across paths on the
 * same Subschema object. Uses object identity so same-name clones with
 * identical selections are not mergeMultiPathFetches'd after union refuse.
 *
 * @internal Exported for same-name clone / Parallel optimizer regressions.
 */
export function entityBatchKey(node: Extract<StitchPlanNode, { kind: 'Fetch' }>): string | null {
  if (node.rootField || !node.entityTypeName) {
    return null;
  }
  if (!node.flattenPaths?.length) {
    return null;
  }
  return `${subschemaObjectId(node.subschema as object)}|${node.entityTypeName}|${selectionSetKey(node.selectionSet)}|${runIfKey(node.runIf)}`;
}

/**
 * Full compat for multi-path Fetch merge / bySel grouping: subschema object
 * identity, entity type, selection, and gate. `mergeMultiPathFetches` keeps
 * only the first Fetch's subschema/entity — incompatible hops must not share
 * a group.
 */
function fetchMergeCompatKey(node: Extract<StitchPlanNode, { kind: 'Fetch' }>): string | null {
  if (node.rootField || !node.entityTypeName) {
    return null;
  }
  return `${subschemaObjectId(node.subschema as object)}|${node.entityTypeName}|${selectionSetKey(node.selectionSet)}|${runIfKey(node.runIf)}`;
}

/** Same subgraph entity (selection/path ignored) - candidate for field union. */
function entityTypeKey(node: Extract<StitchPlanNode, { kind: 'Fetch' }>): string | null {
  if (node.rootField || !node.entityTypeName) {
    return null;
  }
  if (!fetchFlattenPaths(node).length) {
    return null;
  }
  return `${subschemaIdentityKey(node.subschema)}|${node.entityTypeName}|${runIfKey(node.runIf)}`;
}

function fieldResponseKey(field: FieldNode): string {
  return field.alias?.value ?? field.name.value;
}

function fieldArgsKey(field: FieldNode): string {
  if (!field.arguments?.length) {
    return '';
  }
  return JSON.stringify(field.arguments.map(a => [a.name.value, a.value]));
}

function pathsHaveNesting(paths: PathSegment[][]): boolean {
  for (let i = 0; i < paths.length; i++) {
    for (let j = 0; j < paths.length; j++) {
      if (i !== j && pathIsPrefix(paths[i]!, paths[j]!)) {
        return true;
      }
    }
  }
  return false;
}

function pathsEqual(a: PathSegment[], b: PathSegment[]): boolean {
  return a.length === b.length && a.every((seg, i) => seg === b[i]);
}

/** Locate merge field config on this subschema (or same-name entry splits). */
function findMergeFieldConfig(
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  typeName: string,
  fieldName: string,
) {
  const direct = subschema.merge?.[typeName]?.fields?.[fieldName];
  if (direct?.selectionSet || direct?.computed || direct?.contextArguments?.length) {
    return direct;
  }
  for (const s of stitchingInfo.subschemaMap.values()) {
    if (subschema.name && s.name !== subschema.name) {
      continue;
    }
    const field = s.merge?.[typeName]?.fields?.[fieldName];
    if (field?.selectionSet || field?.computed || field?.contextArguments?.length) {
      return field;
    }
  }
  return direct;
}

/** @requires bridge field nodes for one client field on a merge target. */
function requiresDepsForField(
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  typeName: string,
  fieldName: string,
): FieldNode[] {
  if (fieldName === '__typename') {
    return [];
  }
  const mergeField = findMergeFieldConfig(stitchingInfo, subschema, typeName, fieldName);
  if (!mergeField?.selectionSet && !mergeField?.computed) {
    return [];
  }
  return stitchingInfo.fieldNodesByField?.[typeName]?.[fieldName] ?? [];
}

/**
 * True when a @requires dep tree selects nested fields this subschema cannot
 * resolve (e.g. `comments { authorId }` on D where authorId is external).
 * Those need a follow-up entity hop before the requiring field can run.
 */
function requiresTreeNeedsExternalFollowUp(
  subschema: Subschema,
  parentTypeName: string,
  dep: FieldNode,
): boolean {
  if (!dep.selectionSet) {
    return false;
  }
  const parentType =
    subschema.transformedSchema.getType(parentTypeName) ?? subschema.schema.getType(parentTypeName);
  if (!parentType || !('getFields' in parentType)) {
    return false;
  }
  const field = (parentType as GraphQLObjectType).getFields()[dep.name.value];
  if (!field) {
    // Dep field itself missing here - treat as needing follow-up.
    return true;
  }
  const namedReturn = getNamedType(field.type);
  const walk = (typeName: string, ss: SelectionSetNode): boolean => {
    for (const sel of ss.selections) {
      if (sel.kind === Kind.FIELD) {
        if (sel.name.value === '__typename') {
          continue;
        }
        if (!fieldAvailableOnSubschema(subschema, typeName, sel.name.value)) {
          return true;
        }
        if (sel.selectionSet) {
          const t =
            subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
          if (t && 'getFields' in t) {
            const childField = (t as GraphQLObjectType).getFields()[sel.name.value];
            if (childField) {
              const childNamed = getNamedType(childField.type);
              if (
                (isObjectType(childNamed) || isInterfaceType(childNamed)) &&
                walk(childNamed.name, sel.selectionSet)
              ) {
                return true;
              }
            }
          }
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
        const on = sel.typeCondition?.name.value ?? typeName;
        if (walk(on, sel.selectionSet)) {
          return true;
        }
      }
    }
    return false;
  };
  const startType =
    isObjectType(namedReturn) || isInterfaceType(namedReturn) || isUnionType(namedReturn)
      ? namedReturn.name
      : parentTypeName;
  return walk(startType, dep.selectionSet);
}

/**
 * Collect @requires deps for every field in a Fetch selection. Used both for
 * selection-union safety (arg conflicts) and wave dependency edges.
 */
function collectRequiresDeps(
  stitchingInfo: StitchingInfo,
  fetch: Extract<StitchPlanNode, { kind: 'Fetch' }>,
): FieldNode[] {
  if (!fetch.entityTypeName) {
    return [];
  }
  const deps: FieldNode[] = [];
  for (const sel of fetch.selectionSet.selections) {
    if (sel.kind !== Kind.FIELD) {
      continue;
    }
    deps.push(
      ...requiresDepsForField(stitchingInfo, fetch.subschema, fetch.entityTypeName, sel.name.value),
    );
  }
  return deps;
}

function collectSelectedFieldNames(selectionSet: SelectionSetNode): Set<string> {
  const names = new Set<string>();
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      names.add(sel.name.value);
    }
  }
  return names;
}

/**
 * True when two selections can share one _entities Fetch: no @requires key
 * argument conflicts (requires-with-argument-conflict must stay split).
 */
function requiresArgsCompatible(
  stitchingInfo: StitchingInfo,
  a: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  b: Extract<StitchPlanNode, { kind: 'Fetch' }>,
): boolean {
  const byName = new Map<string, string>();
  for (const dep of [
    ...collectRequiresDeps(stitchingInfo, a),
    ...collectRequiresDeps(stitchingInfo, b),
  ]) {
    const args = fieldArgsKey(dep);
    const prev = byName.get(dep.name.value);
    if (prev != null && prev !== args) {
      return false;
    }
    byName.set(dep.name.value, args);
  }
  return true;
}

function selectionsCompatibleForUnion(a: SelectionSetNode, b: SelectionSetNode): boolean {
  const aFields = new Map<string, FieldNode>();
  const aInlines = new Map<string, InlineFragmentNode>();
  for (const sel of a.selections) {
    if (sel.kind === Kind.FIELD) {
      aFields.set(fieldResponseKey(sel), sel);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      const cond = sel.typeCondition?.name.value ?? '';
      const prior = aInlines.get(cond);
      if (prior && directivesIdentity(prior.directives) !== directivesIdentity(sel.directives)) {
        return false;
      }
      aInlines.set(cond, sel);
    }
  }
  for (const sel of b.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const cond = sel.typeCondition?.name.value ?? '';
      const prior = aInlines.get(cond);
      if (prior && directivesIdentity(prior.directives) !== directivesIdentity(sel.directives)) {
        return false;
      }
      if (prior && !selectionsCompatibleForUnion(prior.selectionSet, sel.selectionSet)) {
        return false;
      }
      continue;
    }
    if (sel.kind !== Kind.FIELD) {
      continue;
    }
    const key = fieldResponseKey(sel);
    const prior = aFields.get(key);
    if (!prior) {
      continue;
    }
    if (prior.name.value !== sel.name.value || fieldArgsKey(prior) !== fieldArgsKey(sel)) {
      return false;
    }
    if (directivesIdentity(prior.directives) !== directivesIdentity(sel.directives)) {
      return false;
    }
    if (prior.selectionSet && sel.selectionSet) {
      if (!selectionsCompatibleForUnion(prior.selectionSet, sel.selectionSet)) {
        return false;
      }
    } else if (prior.selectionSet || sel.selectionSet) {
      return false;
    }
  }
  return true;
}

function unionSelectionSets(a: SelectionSetNode, b: SelectionSetNode): SelectionSetNode {
  const byKey = new Map<string, SelectionNode>();
  const add = (sel: SelectionNode) => {
    if (sel.kind === Kind.FIELD) {
      const key = `f:${fieldResponseKey(sel)}:${directivesIdentity(sel.directives)}`;
      const prior = byKey.get(key);
      if (!prior || prior.kind !== Kind.FIELD) {
        byKey.set(key, sel);
        return;
      }
      if (prior.selectionSet && sel.selectionSet) {
        byKey.set(key, {
          ...prior,
          selectionSet: unionSelectionSets(prior.selectionSet, sel.selectionSet),
        });
      }
      return;
    }
    byKey.set(selectionIdentity(sel), sel);
  };
  for (const sel of a.selections) {
    add(sel);
  }
  for (const sel of b.selections) {
    add(sel);
  }
  return { kind: Kind.SELECTION_SET, selections: [...byKey.values()] };
}

/**
 * Merge entity Fetches on the same subgraph type into one multi-path Fetch
 * with a unioned selection when @requires keys don't conflict.
 */
function tryUnionEntityFetches(
  stitchingInfo: StitchingInfo,
  fetches: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>,
): Extract<StitchPlanNode, { kind: 'Fetch' }> | null {
  if (fetches.length < 2) {
    return null;
  }
  const typeKey = entityTypeKey(fetches[0]!);
  if (!typeKey || fetches.some(f => entityTypeKey(f) !== typeKey)) {
    return null;
  }
  const pathMap = new Map<string, PathSegment[]>();
  for (const p of fetches.flatMap(fetchFlattenPaths)) {
    pathMap.set(p.join('\0'), p);
  }
  const paths = [...pathMap.values()];
  if (!paths.length || pathsHaveNesting(paths)) {
    return null;
  }
  // Do not union different field sets across different flatten paths when any
  // side has @requires - that would schedule shippingEstimate on deep paths
  // before PRODUCTS weight is available (Hive keeps those waves separate).
  const pathKeys = new Set(
    fetches.map(f =>
      fetchFlattenPaths(f)
        .map(p => p.join('\0'))
        .sort()
        .join('/'),
    ),
  );
  const requiresCounts = fetches.map(f => collectRequiresDeps(stitchingInfo, f).length);
  const fetchesWithRequires = requiresCounts.filter(n => n > 0).length;
  // At most one hop in the union may carry @requires fields. This allows
  // inStock (no requires) ∪ shippingEstimate, but keeps requires-circular /
  // requires-with-argument sibling computed fields in separate Fetches.
  if (fetchesWithRequires > 1) {
    return null;
  }
  if (pathKeys.size > 1 && fetchesWithRequires > 0) {
    return null;
  }
  for (let i = 0; i < fetches.length; i++) {
    for (let j = i + 1; j < fetches.length; j++) {
      if (!requiresArgsCompatible(stitchingInfo, fetches[i]!, fetches[j]!)) {
        return null;
      }
      if (!selectionsCompatibleForUnion(fetches[i]!.selectionSet, fetches[j]!.selectionSet)) {
        return null;
      }
    }
  }
  let selectionSet = fetches[0]!.selectionSet;
  for (let i = 1; i < fetches.length; i++) {
    selectionSet = unionSelectionSets(selectionSet, fetches[i]!.selectionSet);
  }
  // Reject unions where one selected field @requires another selected
  // computed field (requires-circular: byExpert needs byNovice first).
  const selected = collectSelectedFieldNames(selectionSet);
  // Prefer the computed-isolation Subschema clone that owns @requires fields
  // (shippingEstimate). The base INVENTORY clone has empty merge.fields and
  // would omit price/weight from representations if used for the union.
  let template = fetches[0]!;
  for (let i = 0; i < fetches.length; i++) {
    if (requiresCounts[i]! > 0) {
      template = fetches[i]!;
      break;
    }
  }
  for (const name of selected) {
    const deps = requiresDepsForField(
      stitchingInfo,
      template.subschema,
      template.entityTypeName!,
      name,
    );
    for (const dep of deps) {
      if (dep.name.value === name || !selected.has(dep.name.value)) {
        continue;
      }
      const depMerge = findMergeFieldConfig(
        stitchingInfo,
        template.subschema,
        template.entityTypeName!,
        dep.name.value,
      );
      if (depMerge?.selectionSet || depMerge?.computed) {
        return null;
      }
      // requires-with-argument: author @requires comments { authorId } where
      // authorId is external on D. Uniting the comments bridge with author
      // would fetch author before Comment.authorId is resolved on C.
      if (
        dep.selectionSet &&
        requiresTreeNeedsExternalFollowUp(template.subschema, template.entityTypeName!, dep)
      ) {
        return null;
      }
    }
  }
  const subschema = resolveSubschemaForUnion(stitchingInfo, template, selected);
  let runIf = fetches[0]!.runIf;
  for (let i = 1; i < fetches.length; i++) {
    runIf = orRunIf(runIf, fetches[i]!.runIf);
  }
  // Preserve every source hop's completion IDs / dependsOn — callers may have
  // expanded a BatchFetch that already carried schedule meta.
  return mergeHopScheduleMeta(
    {
      kind: 'Fetch',
      subschema,
      entityTypeName: template.entityTypeName,
      selectionSet,
      flattenPaths: paths,
      runIf,
    },
    fetches,
  );
}

/**
 * Pick the Subschema whose merge.fields covers computed/@requires fields in
 * the unioned selection (same-name entry-point splits).
 */
function resolveSubschemaForUnion(
  stitchingInfo: StitchingInfo,
  template: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  selected: ReadonlySet<string>,
): Subschema {
  const typeName = template.entityTypeName!;
  const direct = template.subschema.merge?.[typeName]?.fields;
  for (const name of selected) {
    const f = direct?.[name];
    if (f?.selectionSet || f?.computed) {
      return template.subschema;
    }
  }
  for (const s of stitchingInfo.subschemaMap.values()) {
    if (template.subschema.name && s.name !== template.subschema.name) {
      continue;
    }
    const fields = s.merge?.[typeName]?.fields;
    if (!fields) {
      continue;
    }
    for (const name of selected) {
      const f = fields[name];
      if (f?.selectionSet || f?.computed) {
        return s;
      }
    }
  }
  return template.subschema;
}

/**
 * True when `selectionSet` nests fields matching `suffix` (path segments after
 * an earlier flatten path). Entity hops only "produce" deeper paths when their
 * selection actually returns those nested objects - hydrating inStock on
 * Product does not create Product.reviews.author.
 */
function selectionProducesPathSuffix(
  selectionSet: SelectionSetNode,
  suffix: PathSegment[],
  fragments?: Record<string, FragmentDefinitionNode>,
): boolean {
  if (!suffix.length) {
    return true;
  }
  const head = suffix[0];
  if (typeof head !== 'string') {
    return selectionProducesPathSuffix(selectionSet, suffix.slice(1), fragments);
  }
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      // Abstract parent selections nest entity paths under inline fragments
      // (`blocks { ... on BrandSpotlight { brand { … } } }`). Skipping them
      // left nested entity hops with empty dependsOn (wave-0 races).
      if (selectionProducesPathSuffix(sel.selectionSet, suffix, fragments)) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      // Stub/requires paths often live under client fragments
      // (`posts { ...PostPageFragment }` → rating). Without expanding spreads,
      // deeper entity hops (Rating/Comment) get empty dependsOn and race.
      const frag = fragments?.[sel.name.value];
      if (frag && selectionProducesPathSuffix(frag.selectionSet, suffix, fragments)) {
        return true;
      }
      continue;
    }
    if (sel.kind !== Kind.FIELD) {
      continue;
    }
    const key = sel.alias?.value ?? sel.name.value;
    if (key !== head) {
      continue;
    }
    if (suffix.length === 1) {
      return true;
    }
    if (sel.selectionSet) {
      return selectionProducesPathSuffix(sel.selectionSet, suffix.slice(1), fragments);
    }
  }
  return false;
}

/** True when the selection names the first segment of `suffix` as a field. */
function selectionTouchesPathSuffix(
  selectionSet: SelectionSetNode,
  suffix: PathSegment[],
): boolean {
  if (!suffix.length) {
    return false;
  }
  const head = suffix[0];
  if (typeof head !== 'string') {
    return selectionTouchesPathSuffix(selectionSet, suffix.slice(1));
  }
  for (const sel of selectionSet.selections) {
    if (sel.kind !== Kind.FIELD) {
      continue;
    }
    if ((sel.alias?.value ?? sel.name.value) === head) {
      return true;
    }
  }
  return false;
}

/**
 * Does `later` need `earlier` to complete first? Path production or @requires.
 */
function fetchDependsOn(
  stitchingInfo: StitchingInfo,
  later: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  earlier: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  fragments?: Record<string, FragmentDefinitionNode>,
  planCtx?: PlanCtx,
): boolean {
  const frags = fragments ?? planCtx?.fragments;
  const laterPaths = fetchFlattenPaths(later);
  const earlierPaths = fetchFlattenPaths(earlier);
  if (earlier.rootField) {
    const rk = earlier.rootField.alias?.value ?? earlier.rootField.name.value;
    // Root Fetch produces the top segment; also check nested selection under it.
    for (const lp of laterPaths) {
      if (lp[0] !== rk) {
        continue;
      }
      if (lp.length === 1) {
        return true;
      }
      if (selectionProducesPathSuffix(earlier.selectionSet, lp.slice(1), frags)) {
        return true;
      }
    }
  }

  for (const lp of laterPaths) {
    for (const ep of earlierPaths) {
      if (!pathIsPrefix(ep, lp)) {
        continue;
      }
      // Multi-path peers: if `earlier` also fetches at `lp`, it is not a
      // parent producer of that path (both own it). Counting it created
      // A↔B cycles (many-plans f12↔f104) that strip then severed, nulling
      // nested leaves like n0.n4.n3.n2.f4.
      if (earlierPaths.some(p => pathsEqual(p, lp))) {
        continue;
      }
      const suffix = lp.slice(ep.length);
      if (selectionProducesPathSuffix(earlier.selectionSet, suffix, frags)) {
        return true;
      }
    }
  }

  // Same-path key bridge: earlier selects a field later needs as an
  // entity key (Book.id on B before C.author; Product.pid on LINK before PRICE).
  if (entityKeyDependsOn(stitchingInfo, later, earlier)) {
    return true;
  }
  // `@resolveTo` argsFromParent: earlier same-path Fetch must enrich parent
  // fields (authorId) before the resolveToWrite hop reads them.
  if (resolveToArgsDependsOn(later, earlier)) {
    return true;
  }
  // Nested key enrichment: ProductList@{topProducts} keys on
  // `products { id pid }` so LINK@products must complete first.
  if (nestedEntityKeyDependsOn(stitchingInfo, later, earlier)) {
    return true;
  }
  // `@fromContext`: earlier hop must produce the provider selection.
  if (contextProviderDependsOn(stitchingInfo, later, earlier, planCtx)) {
    return true;
  }

  const reqDeps = collectRequiresDeps(stitchingInfo, later).filter(
    d => d.name.value !== '__typename',
  );
  if (!reqDeps.length) {
    return false;
  }
  const reqNames = new Set(reqDeps.map(d => d.name.value));

  // Nested requires provider: earlier sits under later's path
  // (Post@feed needs Author@feed.author for byNovice @requires author { … }).
  for (const lp of laterPaths) {
    for (const ep of earlierPaths) {
      if (!(pathIsPrefix(lp, ep) && ep.length > lp.length)) {
        continue;
      }
      const childKey = String(ep[lp.length]);
      if (reqDeps.some(d => (d.alias?.value ?? d.name.value) === childKey)) {
        return true;
      }
    }
  }

  const provided = collectSelectedFieldNames(earlier.selectionSet);
  provided.delete('__typename');
  let providesNeeded = false;
  for (const n of reqNames) {
    if (provided.has(n)) {
      providesNeeded = true;
      break;
    }
  }
  if (!providesNeeded) {
    return false;
  }
  // Requires edge only if paths relate (same / ancestor / root).
  if (earlier.rootField) {
    const rk = earlier.rootField.alias?.value ?? earlier.rootField.name.value;
    if (laterPaths.some(lp => lp[0] === rk)) {
      return true;
    }
  }
  for (const lp of laterPaths) {
    for (const ep of earlierPaths) {
      // earlier must be at the same path or an ancestor path of later -
      // a deeper Fetch cannot satisfy requires for a shallower one.
      if (pathsEqual(lp, ep) || pathIsPrefix(ep, lp)) {
        return true;
      }
    }
  }
  return false;
}

function contextProviderDependsOn(
  stitchingInfo: StitchingInfo,
  later: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  earlier: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  planCtx?: PlanCtx,
): boolean {
  const schema = planCtx?.schema;
  if (!schema || !later.entityTypeName || !later.selectionSet || !earlier.selectionSet) {
    return false;
  }
  if (
    !selectionHasContextArguments(
      stitchingInfo,
      later.subschema,
      later.entityTypeName,
      later.selectionSet,
    )
  ) {
    return false;
  }
  const needs = collectContextNeeds(
    schema,
    stitchingInfo,
    later.subschema,
    later.entityTypeName,
    later.selectionSet,
  );
  if (!needs.length) {
    return false;
  }
  const laterPaths = fetchFlattenPaths(later);
  const earlierPaths = fetchFlattenPaths(earlier);
  const provided = collectSelectedFieldNames(earlier.selectionSet);

  for (const need of needs) {
    for (const lp of laterPaths) {
      const providerPath = contextProviderPathPrefix(schema, lp, need.providers, planCtx);
      if (!providerPath) {
        continue;
      }
      if (earlier.rootField) {
        const rk = earlier.rootField.alias?.value ?? earlier.rootField.name.value;
        const rootPath: PathSegment[] = [rk];
        if (earlierProvidesContextAtProvider(rootPath, providerPath, need.path, provided)) {
          return true;
        }
      }
      for (const ep of earlierPaths) {
        if (earlierProvidesContextAtProvider(ep, providerPath, need.path, provided)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Flatten-path prefix ending at the nearest declared `@context` provider for
 * `laterPath` (types along the path: index i ↔ path.slice(0, i)).
 * Passes the in-flight operation so response-key aliases (`people: users`)
 * resolve to the real field and the User provider is still found.
 */

function contextProviderPathPrefix(
  schema: GraphQLSchema,
  laterPath: PathSegment[],
  providers: readonly string[],
  planCtx?: PlanCtx,
): PathSegment[] | null {
  if (!providers.length) {
    return null;
  }
  const operation = planCtx?.operation;
  const rootType =
    operation?.operation === 'mutation'
      ? schema.getMutationType()
      : operation?.operation === 'subscription'
        ? schema.getSubscriptionType()
        : schema.getQueryType();
  const typeNames = typeNamesAlongFlattenPath(schema, laterPath, {
    rootType,
    operation,
    fragments: planCtx?.fragments,
  });
  // typeNames[0] is the root; skip the entity at the end.
  for (let i = typeNames.length - 2; i >= 0; i--) {
    if (typeMatchesContextProvider(schema, typeNames[i]!, providers)) {
      return laterPath.slice(0, i);
    }
  }
  return null;
}

/**
 * True when `earlier` sits on the declared provider occurrence and selects the
 * context path: at the provider selecting the root key, or under
 * provider/…/ctxPrefix selecting the next segment.
 */

function earlierProvidesContextAtProvider(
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
  // earlier is the leaf selection hop — scalars are not entity Fetches.
  if (intoCtx.length >= ctxPath.length) {
    return false;
  }
  return provided.has(ctxPath[intoCtx.length]!);
}

/** Context Key sequences + declared provider type names for `@fromContext` fields. */

function collectContextNeeds(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  typeName: string,
  selectionSet: SelectionSetNode,
  out: Array<{ path: string[]; providers: string[] }> = [],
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
      );
      continue;
    }
    if (sel.kind !== Kind.FIELD || sel.name.value === '__typename') {
      continue;
    }
    const cfg = findMergeFieldConfig(stitchingInfo, subschema, typeName, sel.name.value);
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

function addKeyPathsFromContextPath(
  path: StitchContextPathSegment[],
  out: string[][],
  prefix: string[] = [],
): void {
  if (!path.length) {
    if (prefix.length) {
      out.push([...prefix]);
    }
    return;
  }
  const [head, ...rest] = path;
  if (!head) {
    return;
  }
  if ('Key' in head) {
    addKeyPathsFromContextPath(rest, out, [...prefix, head.Key]);
    return;
  }
  if ('TypenameEquals' in head) {
    addKeyPathsFromContextPath(rest, out, prefix);
    return;
  }
  if ('Alternatives' in head) {
    for (const alt of head.Alternatives) {
      addKeyPathsFromContextPath([...alt, ...rest], out, prefix);
    }
  }
}

/**
 * True when `earlier` sits under `later`'s path and provides fields that
 * appear in `later`'s nested entity-key selection (e.g. ProductList.products
 * keys need `pid` from a Product hop at `…/products`).
 */

/**
 * True when `earlier` sits under `later`'s path and provides fields that
 * appear in `later`'s nested entity-key selection (e.g. ProductList.products
 * keys need `pid` from a Product hop at `…/products`).
 */
function nestedEntityKeyDependsOn(
  stitchingInfo: StitchingInfo,
  later: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  earlier: Extract<StitchPlanNode, { kind: 'Fetch' }>,
): boolean {
  if (!later.entityTypeName || !earlier.entityTypeName) {
    return false;
  }
  const merged = stitchingInfo.mergedTypes[later.entityTypeName];
  const keySels = keySelectionSetsForSubschema(merged, later.subschema);
  if (!keySels.length) {
    return false;
  }
  const laterPaths = fetchFlattenPaths(later);
  const earlierPaths = fetchFlattenPaths(earlier);
  const provided = collectSelectedFieldNames(earlier.selectionSet);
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

function keySelectionSetsForSubschema(
  merged: StitchingInfo['mergedTypes'][string] | undefined,
  subschema: Subschema,
): SelectionSetNode[] {
  if (!merged) {
    return [];
  }
  const entrySels = merged.entryPointSelectionSets?.get(subschema);
  if (entrySels != null && entrySels.length > 0) {
    return entrySels;
  }
  const single = merged.selectionSets.get(subschema);
  return single != null ? [single] : [];
}

/**
 * True when `earlier` at the same entity path selects a merge-key field that
 * `later`'s subschema needs to build `_entities` representations.
 */
/**
 * Enrichment for first-class `@resolveTo`: later.resolveToWrite reads parent
 * props via argsFromParent / sourceArgTemplates (`{root…}`).
 * - Same flatten path: earlier selects the first segment (`account` for
 *   `account.id`).
 * - Descendant path: earlier at `laterPath + account` selecting `id` also
 *   gates a hop that needs `account.id` (remote nested hydration).
 * Kept out of the prefix loop's same-path exclusion (avoids A↔B cycles there).
 */
function resolveToArgsDependsOn(
  later: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  earlier: Extract<StitchPlanNode, { kind: 'Fetch' }>,
): boolean {
  const write = later.resolveToWrite;
  if (!write) {
    return false;
  }
  const neededPaths = resolveToWriteNeededParentPaths(write);
  if (!neededPaths.length) {
    return false;
  }
  const laterPaths = fetchFlattenPaths(later);
  const earlierPaths = fetchFlattenPaths(earlier);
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
      // Ordinary Fetches use selection names; nested resolveToWrite hops use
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

function entityKeyDependsOn(
  stitchingInfo: StitchingInfo,
  later: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  earlier: Extract<StitchPlanNode, { kind: 'Fetch' }>,
): boolean {
  if (!later.entityTypeName || !earlier.entityTypeName) {
    return false;
  }
  if (later.entityTypeName !== earlier.entityTypeName) {
    return false;
  }
  const laterPaths = fetchFlattenPaths(later);
  const earlierPaths = fetchFlattenPaths(earlier);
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
  // Only this hop's entity key selection - do not widen to every uniqueFields
  // entry (that falsely edges LINK↔PRICE via `price` and creates cycles).
  // Multi-entryPoints: any key field from any entry can satisfy the hop.
  const keyFields = new Set<string>();
  for (const keySel of keySelectionSetsForSubschema(merged, later.subschema)) {
    for (const sel of keySel.selections) {
      if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
        keyFields.add(sel.name.value);
      }
    }
  }
  if (!keyFields.size) {
    return false;
  }
  const provided = collectSelectedFieldNames(earlier.selectionSet);
  const laterSelects = collectSelectedFieldNames(later.selectionSet);
  for (const k of keyFields) {
    if (!provided.has(k)) {
      continue;
    }
    // Parent object gains `k` from earlier; later's representations need it.
    // Skip when later already selects `k` (it can carry its own key).
    if (laterSelects.has(k)) {
      continue;
    }
    return true;
  }
  return false;
}

/**
 * Absorb overlapping same-subgraph entity fields across two Fetches without
 * sinking a @requires hop earlier than its providers. Non-requires fields
 * (inStock) join the requires-bearing hop (shippingEstimate) at that hop's
 * existing position - matching Hive's single inventory selection.
 */
function tryAbsorbFetches(
  stitchingInfo: StitchingInfo,
  earlier: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  later: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  intervening: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>,
  planCtx: PlanCtx,
): {
  earlier: Extract<StitchPlanNode, { kind: 'Fetch' }> | null;
  later: Extract<StitchPlanNode, { kind: 'Fetch' }> | null;
} | null {
  if (entityTypeKey(earlier) !== entityTypeKey(later)) {
    return null;
  }
  const aPaths = fetchFlattenPaths(earlier);
  const bPaths = fetchFlattenPaths(later);
  // Identical selections on (possibly different) paths -> one multi-path Fetch
  // (topProducts inventory ∥ reviews->product inventory). Avoids duplicate
  // upstream `_entities` calls that inflate OTEL subgraph.execute counts.
  // Refuse when paths nest: the same AST under a deeper flatten path resolves
  // the wrong relative fields (many-plans: Node@n0 selection `n2 { n0 { n3 {
  // f4 } } }` applied at n0.n4.n3 misses leaf n2.f4).
  if (selectionSetKey(earlier.selectionSet) === selectionSetKey(later.selectionSet)) {
    const pathKeys = new Set(aPaths.map(p => p.join('\0')));
    const mergedPaths = [...aPaths];
    for (const p of bPaths) {
      const key = p.join('\0');
      if (!pathKeys.has(key)) {
        pathKeys.add(key);
        mergedPaths.push(p);
      }
    }
    // Nested / unequal-depth flatten paths: leaf-only OR entity-absolute
    // selections (no nested key-bearing entities — attributes { name }, plans
    // { code }) are safe under _entities. Path-relative deep trees that
    // navigate key-bearing types (many-plans n2 { n0 { n3 { f4 } } }) must
    // stay split.
    if (!selectionSafeForNestedPathMerge(earlier, stitchingInfo, planCtx)) {
      if (pathsHaveNesting(mergedPaths)) {
        return null;
      }
      const depths = new Set(mergedPaths.map(p => p.length));
      if (depths.size > 1) {
        return null;
      }
    }
    const united: Extract<StitchPlanNode, { kind: 'Fetch' }> = {
      ...earlier,
      flattenPaths: mergedPaths,
    };
    const laterNeedsMid = intervening.some(mid =>
      fetchDependsOn(stitchingInfo, later, mid, undefined, planCtx),
    );
    const midNeedsEarlier = intervening.some(mid =>
      fetchDependsOn(stitchingInfo, mid, earlier, undefined, planCtx),
    );
    // Prefer dropping the hop that is safe to absorb without breaking
    // provider->requires ordering around intervening fetches.
    if (laterNeedsMid && !midNeedsEarlier) {
      return {
        earlier: null,
        later: { ...united, subschema: later.subschema },
      };
    }
    if (!laterNeedsMid) {
      return { earlier: united, later: null };
    }
    return null;
  }
  const bKeys = new Set(bPaths.map(p => p.join('\0')));
  const common = aPaths.filter(p => bKeys.has(p.join('\0')));
  if (!common.length) {
    return null;
  }
  const commonKeys = new Set(common.map(p => p.join('\0')));
  const aFullyInCommon = common.length === aPaths.length;
  const bFullyInCommon = common.length === bPaths.length;
  if (!aFullyInCommon && !bFullyInCommon) {
    return null;
  }

  const aCommon: Extract<StitchPlanNode, { kind: 'Fetch' }> = {
    ...earlier,
    flattenPaths: common,
  };
  const bCommon: Extract<StitchPlanNode, { kind: 'Fetch' }> = {
    ...later,
    flattenPaths: common,
  };
  const united = tryUnionEntityFetches(stitchingInfo, [aCommon, bCommon]);
  if (!united) {
    return null;
  }

  const aReq = collectRequiresDeps(stitchingInfo, earlier).length > 0;
  const bReq = collectRequiresDeps(stitchingInfo, later).length > 0;

  // Only later carries @requires: merge into later so requires stay after any
  // providers sitting between the two hops (deep PRODUCTS before inventory).
  if (bReq && !aReq) {
    if (!aFullyInCommon || !bFullyInCommon) {
      return null;
    }
    // Do not drop `earlier` if a hop between still needs it (requires-circular:
    // Post.author must stay before Author.yearsOfExperience before byNovice).
    for (const mid of intervening) {
      if (fetchDependsOn(stitchingInfo, mid, earlier, undefined, planCtx)) {
        return null;
      }
    }
    return { earlier: null, later: united };
  }

  // Later has no @requires (or earlier already has them): merge into earlier.
  // Refuse if later still needs an intervening provider.
  for (const mid of intervening) {
    if (fetchDependsOn(stitchingInfo, later, mid, undefined, planCtx)) {
      return null;
    }
  }
  if (aFullyInCommon && bFullyInCommon) {
    return { earlier: united, later: null };
  }
  if (aFullyInCommon && !bFullyInCommon) {
    const bRest = bPaths.filter(p => !commonKeys.has(p.join('\0')));
    return {
      earlier: united,
      later: {
        ...later,
        flattenPaths: bRest,
      },
    };
  }
  return null;
}

function collectEntityFetchOrders(
  node: StitchPlanNode,
  locs: Array<{
    fetch: Extract<StitchPlanNode, { kind: 'Fetch' }>;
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

function applyFetchOrderUpdates(
  node: StitchPlanNode,
  updates: Map<number, Extract<StitchPlanNode, { kind: 'Fetch' }> | null>,
  counter: { n: number },
): StitchPlanNode | null {
  if (node.kind === 'Fetch') {
    const my = counter.n++;
    let next: Extract<StitchPlanNode, { kind: 'Fetch' }> | null = node;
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
  const next: StitchPlanNode[] = [];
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

/**
 * Hive-style same-path inventory coalesce: walk the whole plan and merge
 * overlapping entity field sets without reordering requires past providers.
 */
function coalesceSamePathEntityFields(
  root: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx: PlanCtx,
): StitchPlanNode {
  let current = root;
  for (let iter = 0; iter < 64; iter++) {
    const locs: Array<{
      fetch: Extract<StitchPlanNode, { kind: 'Fetch' }>;
      order: number;
    }> = [];
    collectEntityFetchOrders(current, locs, { n: 0 });
    let absorbed: {
      earlierOrder: number;
      laterOrder: number;
      earlier: Extract<StitchPlanNode, { kind: 'Fetch' }> | null;
      later: Extract<StitchPlanNode, { kind: 'Fetch' }> | null;
    } | null = null;
    outer: for (let i = 0; i < locs.length; i++) {
      for (let j = i + 1; j < locs.length; j++) {
        const a = locs[i]!;
        const b = locs[j]!;
        const intervening = locs.slice(i + 1, j).map(l => l.fetch);
        const result = tryAbsorbFetches(stitchingInfo, a.fetch, b.fetch, intervening, planCtx);
        if (!result) {
          continue;
        }
        absorbed = {
          earlierOrder: a.order,
          laterOrder: b.order,
          earlier: result.earlier,
          later: result.later,
        };
        break outer;
      }
    }
    if (!absorbed) {
      return current;
    }
    const updates = new Map<number, Extract<StitchPlanNode, { kind: 'Fetch' }> | null>();
    updates.set(absorbed.earlierOrder, absorbed.earlier);
    updates.set(absorbed.laterOrder, absorbed.later);
    current = applyFetchOrderUpdates(current, updates, { n: 0 }) ?? current;
  }
  return current;
}

/**
 * Pack consecutive independent entity Fetches into a Parallel wave (Hive
 * products ∥ accounts). Stops before any depends-on edge.
 */
function packIndependentSequenceFetches(
  nodes: StitchPlanNode[],
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): StitchPlanNode[] {
  const out: StitchPlanNode[] = [];
  let i = 0;
  while (i < nodes.length) {
    const n = nodes[i]!;
    if (n.kind !== 'Fetch' || n.rootField || !entityTypeKey(n)) {
      out.push(n);
      i++;
      continue;
    }
    const group: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> = [n];
    let j = i + 1;
    while (j < nodes.length) {
      const m = nodes[j]!;
      if (m.kind !== 'Fetch' || m.rootField || !entityTypeKey(m)) {
        break;
      }
      const blocked = group.some(g => {
        if (
          fetchDependsOn(stitchingInfo, m, g, undefined, planCtx) ||
          fetchDependsOn(stitchingInfo, g, m, undefined, planCtx)
        ) {
          return true;
        }
        const eitherHasRequires =
          collectRequiresDeps(stitchingInfo, g).length > 0 ||
          collectRequiresDeps(stitchingInfo, m).length > 0;
        for (const gp of fetchFlattenPaths(g)) {
          for (const mp of fetchFlattenPaths(m)) {
            if (pathsEqual(gp, mp)) {
              return true;
            }
            if (!pathIsPrefix(gp, mp) && !pathIsPrefix(mp, gp)) {
              continue;
            }
            // @requires hops stay strictly sequenced vs nested neighbors
            // (requires-circular). Leaf entity hops may share a wave when
            // paths nest (Hive accounts∥products).
            if (eitherHasRequires) {
              return true;
            }
            if (
              pathIsPrefix(gp, mp) &&
              selectionTouchesPathSuffix(g.selectionSet, mp.slice(gp.length))
            ) {
              return true;
            }
            if (
              pathIsPrefix(mp, gp) &&
              selectionTouchesPathSuffix(m.selectionSet, gp.slice(mp.length))
            ) {
              return true;
            }
          }
        }
        return false;
      });
      if (blocked) {
        break;
      }
      group.push(m);
      j++;
    }
    if (group.length > 1) {
      out.push({ kind: 'Parallel', nodes: group });
    } else {
      out.push(group[0]!);
    }
    i = j;
  }
  return out;
}

function packIndependentWaves(
  node: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): StitchPlanNode {
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: packIndependentWaves(node.continue, stitchingInfo, planCtx),
        }
      : node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause
        ? packIndependentWaves(node.ifClause, stitchingInfo, planCtx)
        : undefined,
      elseClause: node.elseClause
        ? packIndependentWaves(node.elseClause, stitchingInfo, planCtx)
        : undefined,
    };
  }
  if (node.kind !== 'Sequence' && node.kind !== 'Parallel') {
    return node;
  }
  const children = node.nodes.map(c => packIndependentWaves(c, stitchingInfo, planCtx));
  if (node.kind === 'Parallel') {
    return children.length === 1 ? children[0]! : { kind: 'Parallel', nodes: children };
  }
  // Keep branch Sequences intact: peeling heads into Sequence barriers
  // stalls independent work (products@users waited on inventory@TP).
  const packed = packIndependentSequenceFetches(children, stitchingInfo, planCtx);
  return liftTrailingInventoryPastParallelJoin(toSeqOrSingle(packed), stitchingInfo, planCtx);
}

/**
 * Trailing inventory inside Parallel(Sequence…) forces the join to wait on
 * I_user even though deep accounts/products don't need it. Lift that hop out
 * and BatchFetch it with the post-join inventory wave when selections match.
 *
 *   Parallel(Seq(A,R,P,I_user), Seq(Pt,…)) ; Parallel(acc,prod) ; I_deep
 * -> Parallel(Seq(A,R,P), Seq(Pt,…)) ; Parallel(acc,prod) ; Batch(I_user,I_deep)
 */
function liftTrailingInventoryPastParallelJoin(
  node: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): StitchPlanNode {
  if (node.kind !== 'Sequence' || node.nodes.length < 2) {
    return node;
  }
  const [first, ...rest] = node.nodes;
  if (first?.kind !== 'Parallel' || first.nodes.length < 2) {
    return node;
  }

  const lifted: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> = [];
  const rewrittenBranches: StitchPlanNode[] = [];
  for (const branch of first.nodes) {
    if (branch.kind !== 'Sequence' || branch.nodes.length < 2) {
      rewrittenBranches.push(branch);
      continue;
    }
    const last = branch.nodes[branch.nodes.length - 1]!;
    // Lift trailing leaf entity hops (e.g. inventory {inStock,shippingEstimate})
    // that sibling branches don't need - they only delay the Parallel join.
    if (
      last.kind !== 'Fetch' ||
      !last.entityTypeName ||
      last.rootField ||
      !selectionIsLeafOnly(last.selectionSet)
    ) {
      rewrittenBranches.push(branch);
      continue;
    }
    const siblings = first.nodes.filter(b => b !== branch);
    if (siblings.some(sib => sequenceContainsFetchDependingOn(sib, last, stitchingInfo, planCtx))) {
      rewrittenBranches.push(branch);
      continue;
    }
    lifted.push(last);
    rewrittenBranches.push(toSeqOrSingle(branch.nodes.slice(0, -1)));
  }

  if (!lifted.length) {
    return node;
  }

  const newFirst: StitchPlanNode =
    rewrittenBranches.length === 1
      ? rewrittenBranches[0]!
      : { kind: 'Parallel', nodes: rewrittenBranches };

  // Find a later inventory Fetch with the same selection to BatchFetch into.
  const nextNodes = [...rest];
  let merged = false;
  for (let i = 0; i < nextNodes.length; i++) {
    const cand = nextNodes[i]!;
    if (
      cand.kind === 'Fetch' &&
      lifted.every(
        l =>
          entityTypeKey(l) === entityTypeKey(cand) &&
          selectionSetKey(l.selectionSet) === selectionSetKey(cand.selectionSet) &&
          l.subschema === cand.subschema,
      )
    ) {
      nextNodes[i] = mergeMultiPathFetches([...lifted, cand]);
      merged = true;
      break;
    }
  }
  if (!merged) {
    // Place lifted hops just before the first post-join node that any of them
    // don't depend on - typically Parallel(accounts, products) then inventory.
    // Full compat key (subschema object id, entity, selection, gate) before
    // merge — selection-only grouping would collapse Book+Magazine or same-name
    // subschema clones into one Fetch and drop the other path.
    const byCompat = new Map<string, Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>>();
    for (const l of lifted) {
      const ck =
        fetchMergeCompatKey(l) ??
        `solo:${subschemaObjectId(l.subschema as object)}:${selectionSetKey(l.selectionSet)}`;
      let list = byCompat.get(ck);
      if (!list) {
        list = [];
        byCompat.set(ck, list);
      }
      list.push(l);
    }
    const invNodes = [...byCompat.values()].map(g =>
      g.length === 1 ? g[0]! : mergeMultiPathFetches(g),
    );
    for (const invNode of invNodes) {
      let inserted = false;
      const invKey = fetchMergeCompatKey(invNode);
      for (let i = 0; i < nextNodes.length; i++) {
        const cand = nextNodes[i]!;
        // Same full compat as byCompat grouping / early merge.
        if (
          cand.kind === 'Fetch' &&
          invKey != null &&
          fetchMergeCompatKey(cand) === invKey &&
          invNode.subschema === cand.subschema
        ) {
          nextNodes[i] = mergeMultiPathFetches([invNode, cand]);
          inserted = true;
          break;
        }
      }
      if (!inserted) {
        nextNodes.push(invNode);
      }
    }
  }

  return toSeqOrSingle([newFirst, ...nextNodes]);
}

function selectionIsLeafOnly(ss: SelectionSetNode): boolean {
  for (const sel of ss.selections) {
    if (sel.kind !== Kind.FIELD) {
      return false;
    }
    if (sel.name.value === '__typename') {
      continue;
    }
    if (sel.selectionSet?.selections.length) {
      return false;
    }
  }
  return true;
}

/** True when any @skip/@include appears in this selection tree. */
function selectionHasSkipInclude(ss: SelectionSetNode): boolean {
  for (const sel of ss.selections) {
    if (sel.kind === Kind.FIELD || sel.kind === Kind.INLINE_FRAGMENT) {
      if (sel.directives?.some(d => d.name.value === 'skip' || d.name.value === 'include')) {
        return true;
      }
      if (sel.selectionSet && selectionHasSkipInclude(sel.selectionSet)) {
        return true;
      }
    } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
      if (sel.directives?.some(d => d.name.value === 'skip' || d.name.value === 'include')) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Key-bearing merged type (real `_entities` target). Value objects that only
 * carry `@join__type` without keys (SubscriptionPlan, ProductAttribute) are
 * not entity boundaries for multi-path absorb.
 */
function isKeyBearingMergedType(
  typeName: string,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): boolean {
  const hasKeys = (name: string): boolean => {
    const info = stitchingInfo.mergedTypes[name];
    if (!info) {
      return false;
    }
    for (const ss of info.selectionSets.values()) {
      if (ss.selections.some(s => s.kind === Kind.FIELD && s.name.value !== '__typename')) {
        return true;
      }
    }
    return false;
  };
  if (hasKeys(typeName)) {
    return true;
  }
  const t = schema.getType(typeName);
  if (t && isAbstractType(t)) {
    return schema.getPossibleTypes(t).some(pt => hasKeys(pt.name));
  }
  return false;
}

/**
 * True when `ss` under `parentTypeName` nests a field whose return type is a
 * key-bearing merged entity (or abstract over one). Path-relative deep trees
 * (many-plans `n2 { n0 { n3 { f4 } } }`) hit this; federation selections like
 * `attributes { name }` / `plans { code }` (non-key value objects) do not.
 */
function selectionNavigatesMergedEntity(
  ss: SelectionSetNode,
  parentTypeName: string,
  stitchingInfo: StitchingInfo,
  schema: GraphQLSchema,
): boolean {
  const parent = schema.getType(parentTypeName);
  // Unions: walk `... on Member` via INLINE_FRAGMENT (no getFields on the union).
  if (!parent || (!isObjectType(parent) && !isInterfaceType(parent) && !isUnionType(parent))) {
    return false;
  }
  for (const sel of ss.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const cond = sel.typeCondition?.name.value ?? parentTypeName;
      if (selectionNavigatesMergedEntity(sel.selectionSet, cond, stitchingInfo, schema)) {
        return true;
      }
      continue;
    }
    if (sel.kind !== Kind.FIELD || !sel.selectionSet?.selections.length) {
      continue;
    }
    if (sel.name.value === '__typename') {
      continue;
    }
    if (isUnionType(parent)) {
      // Unions have no fields — only fragments navigate; keep walking under parent.
      if (selectionNavigatesMergedEntity(sel.selectionSet, parentTypeName, stitchingInfo, schema)) {
        return true;
      }
      continue;
    }
    const field = parent.getFields()[sel.name.value];
    if (!field) {
      // Unknown on this parent — still walk nested under same parent name.
      if (selectionNavigatesMergedEntity(sel.selectionSet, parentTypeName, stitchingInfo, schema)) {
        return true;
      }
      continue;
    }
    const named = getNamedType(field.type);
    if (isKeyBearingMergedType(named.name, schema, stitchingInfo)) {
      return true;
    }
    if (
      (isObjectType(named) || isInterfaceType(named) || isUnionType(named)) &&
      selectionNavigatesMergedEntity(sel.selectionSet, named.name, stitchingInfo, schema)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Multi-path absorb/batch across nested or unequal-depth flatten paths is safe
 * when the shared selection is leaf-only, or entity-absolute (no nested merged
 * entity boundaries). Path-relative deep entity trees must stay split.
 */
function selectionSafeForNestedPathMerge(
  node: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  stitchingInfo: StitchingInfo,
  planCtx: PlanCtx,
): boolean {
  if (selectionIsLeafOnly(node.selectionSet)) {
    return true;
  }
  const schema = planCtx.schema;
  const typeName = node.entityTypeName;
  if (!typeName) {
    return false;
  }
  return !selectionNavigatesMergedEntity(node.selectionSet, typeName, stitchingInfo, schema);
}

/**
 * True when `typeName` has a key-bearing field that returns itself (or an
 * abstract covering itself) — many-plans Node. Cross-wave type-union sink is
 * unsafe for those graphs.
 */
function entityTypeIsSelfRecursive(
  typeName: string,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): boolean {
  const t = schema.getType(typeName);
  if (!t || (!isObjectType(t) && !isInterfaceType(t))) {
    return false;
  }
  for (const field of Object.values(t.getFields())) {
    const named = getNamedType(field.type);
    // Same type name only (Node.n0: Node). Do not treat BundleProduct.bundleItems:
    // Product as self-recursive just because BundleProduct is a Product possible.
    if (named.name === typeName && isKeyBearingMergedType(named.name, schema, stitchingInfo)) {
      return true;
    }
  }
  return false;
}

function sequenceContainsFetchDependingOn(
  node: StitchPlanNode,
  earlier: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): boolean {
  if (node.kind === 'Fetch') {
    if (fetchDependsOn(stitchingInfo, earlier, node, undefined, planCtx)) {
      return true;
    }
    return node.continue
      ? sequenceContainsFetchDependingOn(node.continue, earlier, stitchingInfo, planCtx)
      : false;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    return node.nodes.some(c =>
      sequenceContainsFetchDependingOn(c, earlier, stitchingInfo, planCtx),
    );
  }
  if (node.kind === 'Island' && node.continue) {
    return sequenceContainsFetchDependingOn(node.continue, earlier, stitchingInfo, planCtx);
  }
  return false;
}

function fetchFlattenPaths(node: Extract<StitchPlanNode, { kind: 'Fetch' }>): PathSegment[][] {
  if (!node.flattenPaths?.length) {
    return [];
  }
  return node.flattenPaths.map(p => [...p]);
}

function islandFlattenPaths(node: Extract<StitchPlanNode, { kind: 'Island' }>): PathSegment[][] {
  if (!node.flattenPaths?.length) {
    return [];
  }
  return node.flattenPaths.map(p => [...p]);
}

function pathIsPrefix(shorter: PathSegment[], longer: PathSegment[]): boolean {
  if (shorter.length >= longer.length) {
    return false;
  }
  return shorter.every((seg, i) => seg === longer[i]);
}

function flattenSequenceNodes(node: StitchPlanNode): StitchPlanNode[] {
  if (node.kind === 'Sequence') {
    return node.nodes.flatMap(flattenSequenceNodes);
  }
  return [node];
}

function toSeqOrSingle(nodes: StitchPlanNode[]): StitchPlanNode {
  if (nodes.length === 1) {
    return nodes[0]!;
  }
  return { kind: 'Sequence', nodes };
}

function toParOrSingle(nodes: StitchPlanNode[]): StitchPlanNode {
  if (nodes.length === 1) {
    return nodes[0]!;
  }
  return { kind: 'Parallel', nodes };
}

type BatchLoc = {
  seqIdx: number;
  /** Index in the flattened sequence (Parallel wrapper or Fetch). */
  pos: number;
  /** When set, Fetch lives inside seq[pos] Parallel at this index. */
  parallelIdx?: number;
  fetch: Extract<StitchPlanNode, { kind: 'Fetch' }>;
};

function collectBatchLocs(seqs: StitchPlanNode[][]): BatchLoc[] {
  const locs: BatchLoc[] = [];
  for (let si = 0; si < seqs.length; si++) {
    const seq = seqs[si]!;
    for (let pos = 0; pos < seq.length; pos++) {
      const n = seq[pos]!;
      if (n.kind === 'Fetch') {
        if (entityTypeKey(n) || entityBatchKey(n)) {
          locs.push({ seqIdx: si, pos, fetch: n });
        }
      } else if (n.kind === 'Parallel') {
        for (let pi = 0; pi < n.nodes.length; pi++) {
          const c = n.nodes[pi]!;
          if (c.kind === 'Fetch' && (entityTypeKey(c) || entityBatchKey(c))) {
            locs.push({
              seqIdx: si,
              pos,
              parallelIdx: pi,
              fetch: c,
            });
          }
        }
      }
    }
  }
  return locs;
}

/** Remove a batched Fetch from its sequence, returning { prefix, suffix }. */
function splitSeqAroundLoc(
  seq: StitchPlanNode[],
  loc: BatchLoc,
): { prefix: StitchPlanNode[]; suffix: StitchPlanNode[] } {
  const pos = loc.pos;
  if (loc.parallelIdx == null) {
    return {
      prefix: seq.slice(0, pos),
      suffix: seq.slice(pos + 1),
    };
  }
  const par = seq[pos]!;
  if (par.kind !== 'Parallel') {
    return { prefix: seq.slice(0, pos), suffix: seq.slice(pos + 1) };
  }
  const remaining = par.nodes.filter((_, i) => i !== loc.parallelIdx);
  const prefix = seq.slice(0, pos);
  const suffix = seq.slice(pos + 1);
  if (remaining.length === 1) {
    return {
      prefix: [...prefix, remaining[0]!],
      suffix,
    };
  }
  if (remaining.length > 1) {
    return {
      prefix: [...prefix, { kind: 'Parallel', nodes: remaining }],
      suffix,
    };
  }
  return { prefix, suffix };
}

/**
 * Hive-QP BatchFetch: across Parallel branches that are Sequences, hoist
 * identical entity selections at different flatten paths into one multi-path
 * Fetch between the prefixes and suffixes of those sequences.
 */
function tryCrossBatchSequences(
  parallelNodes: StitchPlanNode[],
  stitchingInfo?: StitchingInfo,
): StitchPlanNode | null {
  if (parallelNodes.length < 2) {
    return null;
  }
  const seqs = parallelNodes.map(n => flattenSequenceNodes(n));
  const allLocs = collectBatchLocs(seqs);
  const byKey = new Map<string, BatchLoc[]>();
  for (const loc of allLocs) {
    const key = entityBatchKey(loc.fetch);
    if (!key) {
      continue;
    }
    // Keep @requires hops on their home branch (Hive: inventory@topProducts
    // stays in wave 2 beside reviews; do not sink it past the users branch).
    if (stitchingInfo && collectRequiresDeps(stitchingInfo, loc.fetch).length > 0) {
      continue;
    }
    let list = byKey.get(key);
    if (!list) {
      list = [];
      byKey.set(key, list);
    }
    list.push(loc);
  }

  let best: BatchLoc[] | null = null;
  for (const locs of byKey.values()) {
    // Prefer the latest loc per sequence so path prefixes (e.g. PRODUCTS
    // price/weight before shippingEstimate @requires) stay in the prefix.
    const latestBySeq = new Map<number, BatchLoc>();
    for (const loc of locs) {
      const prev = latestBySeq.get(loc.seqIdx);
      if (
        !prev ||
        loc.pos > prev.pos ||
        (loc.pos === prev.pos && (loc.parallelIdx ?? 0) > (prev.parallelIdx ?? 0))
      ) {
        latestBySeq.set(loc.seqIdx, loc);
      }
    }
    const uniq = [...latestBySeq.values()];
    if (uniq.length < 2) {
      continue;
    }
    const paths = uniq.flatMap(l => fetchFlattenPaths(l.fetch));
    let nested = false;
    for (let i = 0; i < paths.length && !nested; i++) {
      for (let j = 0; j < paths.length; j++) {
        if (i !== j && pathIsPrefix(paths[i]!, paths[j]!)) {
          nested = true;
          break;
        }
      }
    }
    if (nested) {
      continue;
    }
    if (!best || uniq.length > best.length) {
      best = uniq;
    }
  }
  if (!best) {
    return null;
  }

  const batchPaths = best.flatMap(l => fetchFlattenPaths(l.fetch));
  const template = best[0]!.fetch;
  // Preserve shared runIf: entityBatchKey groups by gate, so every loc in
  // `best` shares the same gate. Dropping it would dispatch when false.
  let batchRunIf = template.runIf;
  for (let i = 1; i < best.length; i++) {
    batchRunIf = orRunIf(batchRunIf, best[i]!.fetch.runIf);
  }
  const batchFetch: Extract<StitchPlanNode, { kind: 'Fetch' }> = {
    kind: 'Fetch',
    subschema: template.subschema,
    entityTypeName: template.entityTypeName,
    selectionSet: template.selectionSet,
    flattenPaths: batchPaths,
    runIf: batchRunIf,
  };

  const locBySeq = new Map(best.map(l => [l.seqIdx, l]));
  const prefixes: StitchPlanNode[] = [];
  const suffixes: StitchPlanNode[] = [];
  const untouched: StitchPlanNode[] = [];

  for (let si = 0; si < seqs.length; si++) {
    const loc = locBySeq.get(si);
    const seq = seqs[si]!;
    if (!loc) {
      untouched.push(toSeqOrSingle(seq));
      continue;
    }
    const { prefix, suffix } = splitSeqAroundLoc(seq, loc);
    if (prefix.length) {
      prefixes.push(toSeqOrSingle(prefix));
    }
    if (suffix.length) {
      suffixes.push(toSeqOrSingle(suffix));
    }
  }

  const batchChain: StitchPlanNode[] = [];
  if (prefixes.length) {
    batchChain.push(toParOrSingle(prefixes));
  }
  batchChain.push(batchFetch);
  if (suffixes.length) {
    batchChain.push(toParOrSingle(suffixes));
  }
  const batched = toSeqOrSingle(batchChain);
  if (!untouched.length) {
    return batched;
  }
  return { kind: 'Parallel', nodes: [...untouched, batched] };
}

function mergeMultiPathFetches(
  fetches: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>,
): Extract<StitchPlanNode, { kind: 'Fetch' }> {
  const paths = fetches.flatMap(fetchFlattenPaths);
  const template = fetches[0]!;
  let runIf = template.runIf;
  for (let i = 1; i < fetches.length; i++) {
    runIf = orRunIf(runIf, fetches[i]!.runIf);
  }
  return mergeHopScheduleMeta(
    {
      kind: 'Fetch',
      subschema: template.subschema,
      entityTypeName: template.entityTypeName,
      selectionSet: template.selectionSet,
      flattenPaths: paths,
      runIf,
    },
    fetches,
  );
}

/**
 * @internal Exported for Parallel optimizer regressions (seenExact / union-refuse).
 * Runs the same cleanup `buildStitchPlan` applies after planning.
 */
export function optimizeStitchPlanForTest(
  node: StitchPlanNode,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): StitchPlanNode {
  return optimizeStitchPlanNode(node, stitchingInfo, {
    schema,
    context: {
      [OVERRIDE_LABELS_CONTEXT_KEY]: new Set<string>(),
    },
    planVars: Object.create(null),
    fieldNodesByFieldOverlay: Object.create(null),
    resolveToRssRemaps: new Map(),
  });
}

/**
 * @internal Exported for BatchFetch re-expand schedule-meta regressions.
 * Expands a BatchFetch into entity Fetches the same way late fold does.
 */
export function expandBatchFetchForTest(
  hop: Extract<StitchPlanNode, { kind: 'BatchFetch' }>,
): Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> {
  return expandFoldableToEntityFetches(hop);
}

/**
 * @internal Exported for same-subschema ordinary+contextual fold regressions.
 * Applies the same withFoldScheduleMeta wrap late fold uses after collapse.
 */
export function collapseSameSubschemaEntityFetchesForTest(
  stitchingInfo: StitchingInfo,
  group: Array<Extract<StitchPlanNode, { kind: 'Fetch' }> & { entityTypeName: string }>,
): StitchPlanNode {
  return withFoldScheduleMeta(collapseSameSubschemaEntityFetches(stitchingInfo, group), group);
}

/**
 * Plan cleanup:
 * - Flatten nested Sequence/Parallel of the same kind (except Parallel root
 *   fan-outs that must keep sameKey isolation)
 * - Drop exact-duplicate Fetches left by double nested planning
 */
function optimizeStitchPlanNode(
  node: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx: PlanCtx,
): StitchPlanNode {
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: optimizeStitchPlanNode(node.continue, stitchingInfo, planCtx),
        }
      : node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause
        ? optimizeStitchPlanNode(node.ifClause, stitchingInfo, planCtx)
        : undefined,
      elseClause: node.elseClause
        ? optimizeStitchPlanNode(node.elseClause, stitchingInfo, planCtx)
        : undefined,
    };
  }
  if (node.kind !== 'Sequence' && node.kind !== 'Parallel') {
    return node;
  }

  const kind = node.kind;
  const hasRootFetch = (n: StitchPlanNode): boolean => {
    if (n.kind === 'Fetch') {
      return Boolean(n.rootField);
    }
    if (n.kind === 'Parallel' || n.kind === 'Sequence') {
      return n.nodes.some(hasRootFetch);
    }
    if (n.kind === 'Condition') {
      return (
        (n.ifClause != null && hasRootFetch(n.ifClause)) ||
        (n.elseClause != null && hasRootFetch(n.elseClause))
      );
    }
    if (n.kind === 'Island') {
      return true;
    }
    return false;
  };
  const flat: StitchPlanNode[] = [];
  for (const child of node.nodes.map(c => optimizeStitchPlanNode(c, stitchingInfo, planCtx))) {
    // Do not flatten Parallel groups that contain root Fetches - shared-root
    // sameKey isolation (account vs chat) requires each alias's fan-out to stay
    // in its own Parallel unit.
    if (child.kind === kind && !(kind === 'Parallel' && hasRootFetch(child))) {
      flat.push(...child.nodes);
    } else {
      flat.push(child);
    }
  }

  // Parallel: union same-subgraph entity types across paths/selections first
  // (inStock∥shippingEstimate, multi-path inventory), then multi-path merge
  // for identical selections that did not union.
  const coalesced: StitchPlanNode[] = [];
  if (kind === 'Parallel') {
    const byType = new Map<string, Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>>();
    const nonEntity: StitchPlanNode[] = [];
    for (const child of flat) {
      if (child.kind !== 'Fetch' || !entityTypeKey(child)) {
        nonEntity.push(child);
        continue;
      }
      const key = entityTypeKey(child)!;
      let list = byType.get(key);
      if (!list) {
        list = [];
        byType.set(key, list);
      }
      list.push(child);
    }
    const afterUnion: StitchPlanNode[] = [...nonEntity];
    for (const group of byType.values()) {
      const united = tryUnionEntityFetches(stitchingInfo, group);
      if (united) {
        afterUnion.push(united);
      } else if (group.length === 1) {
        afterUnion.push(group[0]!);
      } else {
        // Union refused (requires / arg conflict) - still merge identical
        // selections across paths within this type when fully compatible
        // (object-identity subschema + entity + selection + gate).
        const byCompat = new Map<string, Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>>();
        for (const f of group) {
          const ck =
            fetchMergeCompatKey(f) ??
            `solo:${subschemaObjectId(f.subschema as object)}:${selectionSetKey(f.selectionSet)}`;
          let list = byCompat.get(ck);
          if (!list) {
            list = [];
            byCompat.set(ck, list);
          }
          list.push(f);
        }
        for (const compatGroup of byCompat.values()) {
          if (compatGroup.length > 1 && !pathsHaveNesting(compatGroup.flatMap(fetchFlattenPaths))) {
            afterUnion.push(mergeMultiPathFetches(compatGroup));
          } else {
            afterUnion.push(...compatGroup);
          }
        }
      }
    }
    const batchGroups = new Map<string, Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>>();
    const rest: StitchPlanNode[] = [];
    const seenExact = new Set<string>();
    for (const child of afterUnion) {
      if (child.kind !== 'Fetch') {
        rest.push(child);
        continue;
      }
      const exact = coalesceFetchKey(child);
      if (exact) {
        const exactFull = `${exact}::${selectionSetKey(child.selectionSet)}`;
        if (seenExact.has(exactFull)) {
          continue;
        }
        seenExact.add(exactFull);
      }
      const bKey = entityBatchKey(child);
      if (bKey) {
        let list = batchGroups.get(bKey);
        if (!list) {
          list = [];
          batchGroups.set(bKey, list);
        }
        list.push(child);
      } else {
        rest.push(child);
      }
    }
    for (const group of batchGroups.values()) {
      if (group.length === 1) {
        coalesced.push(group[0]!);
      } else if (pathsHaveNesting(group.flatMap(fetchFlattenPaths))) {
        coalesced.push(...group);
      } else {
        coalesced.push(mergeMultiPathFetches(group));
      }
    }
    coalesced.push(...rest);
  } else {
    const seenIslands = new Map<string, number>();
    for (const child of flat) {
      if (child.kind === 'Island') {
        const ik = `${child.parentTypeName}.${child.fieldNode.name.value}::${islandFlattenPaths(
          child,
        )
          .map(p => p.join('\0'))
          .join('/')}::${child.fieldNode.alias?.value ?? ''}`;
        const existingIdx = seenIslands.get(ik);
        if (existingIdx != null) {
          // Same local field from overlapping fragments: merge selections
          // instead of dropping the later Island (would lose customer, etc.).
          const existing = coalesced[existingIdx] as Extract<StitchPlanNode, { kind: 'Island' }>;
          const mergedContinue =
            existing.continue && child.continue
              ? ({
                  kind: 'Parallel' as const,
                  nodes: [existing.continue, child.continue],
                } satisfies StitchPlanNode)
              : (existing.continue ?? child.continue);
          coalesced[existingIdx] = {
            ...existing,
            // Stamp each occurrence's runIf onto nested selections (gated
            // inline fragments) before merge so `$a`→label / `$b`→details
            // keep their gates; Island runIf stays OR for the shared call.
            fieldNode: mergeFieldNodes(
              fieldNodeWithOccurrenceRunIfGates(existing),
              fieldNodeWithOccurrenceRunIfGates(child),
            ),
            // Dual @include fragments on the same field: keep either gate (OR).
            runIf: orRunIf(existing.runIf, child.runIf),
            continue: mergedContinue
              ? optimizeStitchPlanNode(mergedContinue, stitchingInfo, planCtx)
              : undefined,
          };
          continue;
        }
        seenIslands.set(ik, coalesced.length);
      }
      const prev = coalesced[coalesced.length - 1];
      if (child.kind === 'Fetch' && prev?.kind === 'Fetch') {
        const a = coalesceFetchKey(prev);
        const b = coalesceFetchKey(child);
        if (
          a &&
          b &&
          a === b &&
          selectionSetKey(prev.selectionSet) === selectionSetKey(child.selectionSet)
        ) {
          continue;
        }
        const united = tryUnionEntityFetches(stitchingInfo, [prev, child]);
        if (united) {
          coalesced[coalesced.length - 1] = united;
          continue;
        }
      }
      coalesced.push(child);
    }
    const pathCoalesced = coalesceSamePathEntityFields(
      { kind: 'Sequence', nodes: coalesced },
      stitchingInfo,
      planCtx,
    );
    const seqNodes = pathCoalesced.kind === 'Sequence' ? pathCoalesced.nodes : [pathCoalesced];
    const withinBatched = tryBatchWithinSequence(seqNodes, stitchingInfo);
    if (withinBatched) {
      return optimizeStitchPlanNode(
        { kind: 'Sequence', nodes: withinBatched },
        stitchingInfo,
        planCtx,
      );
    }
    if (seqNodes.length === 1) {
      return seqNodes[0]!;
    }
    return { kind: 'Sequence', nodes: seqNodes };
  }

  if (coalesced.length === 1) {
    return coalesced[0]!;
  }

  if (kind === 'Parallel') {
    const crossBatched = tryCrossBatchSequences(coalesced, stitchingInfo);
    if (crossBatched) {
      return optimizeStitchPlanNode(crossBatched, stitchingInfo, planCtx);
    }
  }

  return { kind, nodes: coalesced };
}

/**
 * Within one Sequence, merge identical entity selections at different paths
 * into one multi-path Fetch. Non-requires batches still land at the latest
 * loc (all prefixes ready). @requires batches refuse to move an early hop
 * past intervening work - that delayed topProducts inventory behind the
 * users branch and widened the Hive gap.
 */
function tryBatchWithinSequence(
  nodes: StitchPlanNode[],
  stitchingInfo: StitchingInfo,
): StitchPlanNode[] | null {
  const locs = collectBatchLocs([nodes]);
  const byKey = new Map<string, BatchLoc[]>();
  for (const loc of locs) {
    const key = entityBatchKey(loc.fetch);
    if (!key) {
      continue;
    }
    let list = byKey.get(key);
    if (!list) {
      list = [];
      byKey.set(key, list);
    }
    list.push(loc);
  }

  let best: BatchLoc[] | null = null;
  for (const group of byKey.values()) {
    if (group.length < 2) {
      continue;
    }
    const paths = group.flatMap(l => fetchFlattenPaths(l.fetch));
    const pathKeys = new Set(paths.map(p => p.join('\0')));
    if (pathKeys.size < 2) {
      continue;
    }
    if (pathsHaveNesting(paths)) {
      continue;
    }
    const sortedGroup = [...group].sort(
      (a, b) => a.pos - b.pos || (a.parallelIdx ?? 0) - (b.parallelIdx ?? 0),
    );
    const earliest = sortedGroup[0]!;
    const latest = sortedGroup[sortedGroup.length - 1]!;
    if (collectRequiresDeps(stitchingInfo, earliest.fetch).length > 0) {
      // Intervening Sequence slots (e.g. the users∥topProducts Parallel)
      // between early and late inventory - keep waves split like Hive.
      const removePos = new Set(group.map(l => l.pos));
      let intervening = false;
      for (let p = earliest.pos + 1; p < latest.pos; p++) {
        if (!removePos.has(p) && nodes[p]) {
          intervening = true;
          break;
        }
      }
      if (intervening) {
        continue;
      }
    }
    if (!best || group.length > best.length) {
      best = group;
    }
  }
  if (!best) {
    return null;
  }

  // Place batch at the latest loc; remove all group members from the sequence.
  const sorted = [...best].sort(
    (a, b) => a.pos - b.pos || (a.parallelIdx ?? 0) - (b.parallelIdx ?? 0),
  );
  const latest = sorted[sorted.length - 1]!;
  const batchPaths = best.flatMap(l => fetchFlattenPaths(l.fetch));
  const pathMap = new Map<string, PathSegment[]>();
  for (const p of batchPaths) {
    pathMap.set(p.join('\0'), p);
  }
  const dedupedPaths = [...pathMap.values()];
  const template = latest.fetch;
  const batchFetch: Extract<StitchPlanNode, { kind: 'Fetch' }> = {
    kind: 'Fetch',
    subschema: template.subschema,
    entityTypeName: template.entityTypeName,
    selectionSet: template.selectionSet,
    flattenPaths: dedupedPaths,
  };

  // Rebuild sequence: walk positions, skip removed fetches, insert batch at latest.
  const removeSet = new Set(best);
  const out: StitchPlanNode[] = [];
  for (let pos = 0; pos < nodes.length; pos++) {
    const n = nodes[pos]!;
    const locsAtPos = best.filter(l => l.pos === pos);
    if (!locsAtPos.length) {
      out.push(n);
      continue;
    }
    if (n.kind === 'Fetch') {
      // Entire node is a batched fetch - skip; insert batch when we hit latest.
      if (pos === latest.pos && latest.parallelIdx == null) {
        out.push(batchFetch);
      }
      continue;
    }
    if (n.kind === 'Parallel') {
      const removeIdx = new Set(
        locsAtPos.filter(l => l.parallelIdx != null).map(l => l.parallelIdx!),
      );
      const remaining = n.nodes.filter((_, i) => !removeIdx.has(i));
      if (pos === latest.pos) {
        // Insert batch after remaining siblings at this parallel slot.
        if (remaining.length === 1) {
          out.push(remaining[0]!);
        } else if (remaining.length > 1) {
          out.push({ kind: 'Parallel', nodes: remaining });
        }
        out.push(batchFetch);
      } else if (remaining.length === 1) {
        out.push(remaining[0]!);
      } else if (remaining.length > 1) {
        out.push({ kind: 'Parallel', nodes: remaining });
      }
      continue;
    }
    out.push(n);
  }
  void removeSet;
  return out;
}

/**
 * Expand root selections without evaluating `@skip`/`@include` (runIf path).
 * Fragment spreads / inline fragments are flattened to field nodes, stamping
 * inherited fragment gates onto fields so `wrapRootFieldWithRunIf` sees them.
 */
function collectRootFieldNodesPreservingSkipInclude(
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
  inheritedGates?: readonly DirectiveNode[],
): FieldNode[] {
  const out: FieldNode[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      out.push(
        ...(inheritedGates?.length ? stampSkipIncludeOntoFields([sel], inheritedGates) : [sel]),
      );
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const gates = [...(inheritedGates ?? []), ...(sel.directives ?? [])];
      out.push(...collectRootFieldNodesPreservingSkipInclude(sel.selectionSet, fragments, gates));
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const frag = fragments[sel.name.value];
      if (frag) {
        const gates = [
          ...(inheritedGates ?? []),
          ...(frag.directives ?? []),
          ...(sel.directives ?? []),
        ];
        out.push(
          ...collectRootFieldNodesPreservingSkipInclude(frag.selectionSet, fragments, gates),
        );
      }
    }
  }
  return out;
}

/** Variable name for `@skip(if: $v)` / `@include(if: $v)`, else null. */
function skipIncludeVariableName(
  field: FieldNode,
  directiveName: 'skip' | 'include',
): string | null {
  const dir = field.directives?.find(d => d.name.value === directiveName);
  const arg = dir?.arguments?.find(a => a.name.value === 'if');
  if (!arg) {
    return null;
  }
  if (arg.value.kind === Kind.VARIABLE) {
    return arg.value.name.value;
  }
  return null;
}

/** Literal `@skip(if: true)` / `@include(if: false)` - never plan this field. */
function isUnconditionallyOmittedBySkipInclude(field: FieldNode): boolean {
  return isUnconditionallyOmittedByDirectives(field.directives);
}

/** Strip only this field's skip/include; keep nested directives for subgraphs. */
function stripOwnSkipIncludeDirectives(field: FieldNode): FieldNode {
  const directives = field.directives?.filter(
    d => d.name.value !== 'skip' && d.name.value !== 'include',
  );
  return {
    ...field,
    directives: directives?.length ? directives : undefined,
  };
}

/** Deep-strip `@skip`/`@include` so DPB/collectSubFields keeps every branch. */
function stripSkipIncludeDeep(selectionSet: SelectionSetNode): SelectionSetNode {
  return selectionSetOf(
    selectionSet.selections.map(sel => {
      if (sel.kind === Kind.FIELD) {
        const cleaned = stripOwnSkipIncludeDirectives(sel);
        return cleaned.selectionSet
          ? { ...cleaned, selectionSet: stripSkipIncludeDeep(cleaned.selectionSet) }
          : cleaned;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const directives = sel.directives?.filter(
          d => d.name.value !== 'skip' && d.name.value !== 'include',
        );
        return {
          ...sel,
          directives: directives?.length ? directives : undefined,
          selectionSet: stripSkipIncludeDeep(sel.selectionSet),
        };
      }
      return sel;
    }),
  );
}

/**
 * Stamp root-field `@skip`/`@include` as `runIf` on every hop. Keeps the hop
 * set variable-independent so schedules cache and conditional entity hops can
 * BatchFetch together.
 */
function wrapRootFieldWithRunIf(field: FieldNode, plan: StitchPlanNode): StitchPlanNode {
  // Collect every @skip/@include (AND) — same-name gates with different
  // variables must all apply after flatten/stamp.
  const gate = skipIncludeGateFromDirectives(field.directives);
  if ('omit' in gate) {
    return { kind: 'Parallel', nodes: [] };
  }
  return stampRunIf(plan, gate.clauses);
}

/**
 * AND `runIf` onto every hop (and BatchFetch aliases). Nested Island/hop gates
 * (e.g. `badge @include($inner)` under `viewer @include($outer)`) must stay —
 * replacing would drop `$inner` and run the hop whenever `$outer` alone is true.
 */
function assignRunIfDeep(node: StitchPlanNode, runIf: StitchRunIf | undefined): StitchPlanNode {
  if (node.kind === 'Fetch') {
    return {
      ...node,
      runIf: andRunIf(node.runIf, runIf),
      continue: node.continue ? assignRunIfDeep(node.continue, runIf) : undefined,
    };
  }
  if (node.kind === 'BatchFetch') {
    return {
      ...node,
      runIf: andRunIf(node.runIf, runIf),
      aliases: node.aliases.map(a => ({
        ...a,
        runIf: andRunIf(a.runIf, runIf),
      })),
      continue: node.continue ? assignRunIfDeep(node.continue, runIf) : undefined,
    };
  }
  if (node.kind === 'Island') {
    return {
      ...node,
      runIf: andRunIf(node.runIf, runIf),
      continue: node.continue ? assignRunIfDeep(node.continue, runIf) : undefined,
    };
  }
  if (node.kind === 'Subscription') {
    return {
      ...node,
      continue: node.continue ? assignRunIfDeep(node.continue, runIf) : undefined,
    };
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause ? assignRunIfDeep(node.ifClause, runIf) : undefined,
      elseClause: node.elseClause ? assignRunIfDeep(node.elseClause, runIf) : undefined,
    };
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    return { kind: node.kind, nodes: node.nodes.map(n => assignRunIfDeep(n, runIf)) };
  }
  return node;
}

/**
 * Same response-key root occurrences (`increment` under `$a` and `$b`) must
 * become one hop with OR of their gates — GraphQL collects them as one field.
 */
function wrapRootOccurrencesWithOrRunIf(
  occurrences: FieldNode[],
  plan: StitchPlanNode,
): StitchPlanNode {
  let dnf: StitchRunIf | undefined;
  let sawGate = false;
  for (const field of occurrences) {
    const gate = skipIncludeGateFromDirectives(field.directives);
    if ('omit' in gate) {
      continue;
    }
    if (!gate.clauses.length) {
      // Unconditional occurrence → always run.
      return plan;
    }
    const group: StitchRunIf = [gate.clauses];
    dnf = !sawGate ? group : orRunIf(dnf, group);
    sawGate = true;
  }
  if (!sawGate) {
    return { kind: 'Parallel', nodes: [] };
  }
  return assignRunIfDeep(plan, dnf);
}

/**
 * OR of skip/include gates across occurrences.
 * `'always'` = ungated occurrence; `'omit'` = every occurrence unconditionally skipped.
 */
function orOccurrenceGates(occurrences: readonly FieldNode[]): StitchRunIf | 'always' | 'omit' {
  let dnf: StitchRunIf | undefined;
  let sawGate = false;
  for (const field of occurrences) {
    const gate = skipIncludeGateFromDirectives(field.directives);
    if ('omit' in gate) {
      continue;
    }
    if (!gate.clauses.length) {
      return 'always';
    }
    const group: StitchRunIf = [gate.clauses];
    dnf = !sawGate ? group : orRunIf(dnf, group);
    sawGate = true;
  }
  if (!sawGate) {
    return 'omit';
  }
  return dnf ?? 'omit';
}

/**
 * Mutation slot gate: run this contiguous group only when its own gate holds
 * and no earlier same-key occurrence was active (CollectFields first-active order).
 */
function mutationSlotRunIf(
  contiguous: readonly FieldNode[],
  earlier: readonly FieldNode[],
): StitchRunIf | undefined | 'omit' {
  const cont = orOccurrenceGates(contiguous);
  if (cont === 'omit') {
    return 'omit';
  }
  const early = earlier.length ? orOccurrenceGates(earlier) : 'omit';
  if (early === 'always') {
    // An earlier ungated occurrence always wins CollectFields position.
    return neverRunIf();
  }
  if (cont === 'always') {
    if (early === 'omit') {
      return undefined;
    }
    return negateRunIf(early);
  }
  if (early === 'omit') {
    return cont;
  }
  return andRunIf(cont, negateRunIf(early));
}

/**
 * Plan-time vars that keep every `@skip`/`@include` selection present so one
 * document plan covers all runtime maps. Nested directives stay on the AST and
 * are evaluated by the subgraph (or by runIf at roots).
 */
function variablesForcingSkipIncludePresent(
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
): Record<string, any> {
  const forced = { ...variableValues };
  const includeVars = new Set<string>();
  const skipVars = new Set<string>();
  const visitDirectives = (directives: readonly DirectiveNode[] | undefined) => {
    for (const dir of directives ?? []) {
      if (dir.name.value !== 'skip' && dir.name.value !== 'include') {
        continue;
      }
      const arg = dir.arguments?.find(a => a.name.value === 'if');
      if (arg?.value.kind !== Kind.VARIABLE) {
        continue;
      }
      const name = arg.value.name.value;
      if (dir.name.value === 'include') {
        includeVars.add(name);
      } else {
        skipVars.add(name);
      }
    }
  };
  const visitSet = (selectionSet: SelectionSetNode) => {
    for (const sel of selectionSet.selections) {
      if (sel.kind === Kind.FIELD || sel.kind === Kind.INLINE_FRAGMENT) {
        visitDirectives(sel.directives);
        if (sel.selectionSet) {
          visitSet(sel.selectionSet);
        }
      } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
        // Spread `@include(if: $a)` must force $a — body alone has no gate.
        visitDirectives(sel.directives);
        const frag = fragments[sel.name.value];
        if (frag) {
          visitDirectives(frag.directives);
          visitSet(frag.selectionSet);
        }
      }
    }
  };
  visitSet(operation.selectionSet);
  // @skip(if: $v) present when $v is false; @include when $v is true.
  // Same variable on both (query-14 `$title`) cannot force both branches —
  // leave unset; DPB planning strips skip/include (stripSkipIncludeDeep).
  for (const name of includeVars) {
    if (skipVars.has(name)) {
      continue;
    }
    forced[name] = true;
  }
  for (const name of skipVars) {
    if (includeVars.has(name)) {
      continue;
    }
    forced[name] = false;
  }
  return forced;
}

function buildCompletePlan(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  incompleteReasons: string[],
  planCtx: PlanCtx,
): StitchPlan {
  const rootNodes: StitchPlanNode[] = [];

  // One plan per document: `runIf` for `@skip`/`@include`. Include all
  // conditional selections while planning; subgraphs still see the directives.
  const planVars = variablesForcingSkipIncludePresent(operation, fragments, variableValues);
  planCtx.planVars = planVars;
  // Group by response key so `... @include(if: $a) { increment }` +
  // `... @include(if: $b) { increment }` is one hop with OR gates (queries),
  // or CollectFields-ordered mutation slots (first *active* occurrence).
  const rootFields: FieldNode[] = [];
  for (const fieldNode of collectRootFieldNodesPreservingSkipInclude(
    operation.selectionSet,
    fragments,
  )) {
    if (isUnconditionallyOmittedBySkipInclude(fieldNode)) {
      continue;
    }
    rootFields.push(fieldNode);
  }
  const rootKeyOf = (fieldNode: FieldNode): string => {
    const cleaned = stripOwnSkipIncludeDirectives(fieldNode);
    return fieldNode.name.value === '__schema' || fieldNode.name.value === '__type'
      ? `intro:${fieldNodeKey(cleaned)}:${directivesIdentity(cleaned.directives)}`
      : fieldNodeKey(cleaned);
  };
  const rootOccs = new Map<string, FieldNode[]>();
  for (const fieldNode of rootFields) {
    const key = rootKeyOf(fieldNode);
    const list = rootOccs.get(key);
    if (list) {
      list.push(fieldNode);
    } else {
      rootOccs.set(key, [fieldNode]);
    }
  }

  const planMergedRoot = (
    key: string,
    occurrences: FieldNode[],
    slotRunIf: StitchRunIf | undefined | 'omit',
  ) => {
    if (slotRunIf === 'omit' || (slotRunIf != null && isNeverRunIf(slotRunIf))) {
      return;
    }
    const first = occurrences[0]!;
    let mergedCleaned = rootOccurrenceForMerge(first);
    for (let i = 1; i < occurrences.length; i++) {
      mergedCleaned = mergeFieldNodes(mergedCleaned, rootOccurrenceForMerge(occurrences[i]!));
    }
    let planned: StitchPlanNode;
    if (first.name.value === '__schema' || first.name.value === '__type') {
      const rootType = getDefinedRootType(schema, operation.operation);
      planned = {
        kind: 'Island',
        parentTypeName: rootType.name,
        fieldNode: mergedCleaned,
      };
    } else {
      planned = planRootField(
        schema,
        stitchingInfo,
        operation,
        mergedCleaned,
        fragments,
        planCtx.planVars,
        planCtx,
        incompleteReasons,
      );
    }
    if (slotRunIf === undefined || (Array.isArray(slotRunIf) && slotRunIf.length === 0)) {
      // Undefined / empty DNF = always for this slot.
      rootNodes.push(planned);
    } else {
      rootNodes.push(assignRunIfDeep(planned, slotRunIf));
    }
  };

  if (operation.operation === 'mutation') {
    // Contiguous same-key runs become Sequence slots. Non-contiguous repeats
    // get exclusion runIf so order follows the first *active* occurrence while
    // both-active still executes the field once (CollectFields merge).
    const scheduledCount = new Map<string, number>();
    let i = 0;
    while (i < rootFields.length) {
      const key = rootKeyOf(rootFields[i]!);
      let j = i;
      while (j + 1 < rootFields.length && rootKeyOf(rootFields[j + 1]!) === key) {
        j++;
      }
      const contiguous = rootFields.slice(i, j + 1);
      const allOccs = rootOccs.get(key)!;
      const already = scheduledCount.get(key) ?? 0;
      const earlier = allOccs.slice(0, already);
      // First slot: OR(contiguous). Later slots: contiguous ∧ ¬earlier so the
      // hop runs at the first *active* document position (CollectFields order).
      planMergedRoot(key, allOccs, mutationSlotRunIf(contiguous, earlier));
      scheduledCount.set(key, already + contiguous.length);
      i = j + 1;
    }
  } else {
    // Queries: coalesce all occurrences of a key at first-document position.
    const rootOrder: string[] = [];
    const seen = new Set<string>();
    for (const fieldNode of rootFields) {
      const key = rootKeyOf(fieldNode);
      if (!seen.has(key)) {
        seen.add(key);
        rootOrder.push(key);
      }
    }
    for (const key of rootOrder) {
      const occurrences = rootOccs.get(key)!;
      rootNodes.push(
        wrapRootOccurrencesWithOrRunIf(
          occurrences,
          (() => {
            const first = occurrences[0]!;
            let mergedCleaned = rootOccurrenceForMerge(first);
            for (let i = 1; i < occurrences.length; i++) {
              mergedCleaned = mergeFieldNodes(
                mergedCleaned,
                rootOccurrenceForMerge(occurrences[i]!),
              );
            }
            if (first.name.value === '__schema' || first.name.value === '__type') {
              const rootType = getDefinedRootType(schema, operation.operation);
              return {
                kind: 'Island' as const,
                parentTypeName: rootType.name,
                fieldNode: mergedCleaned,
              };
            }
            return planRootField(
              schema,
              stitchingInfo,
              operation,
              mergedCleaned,
              fragments,
              planCtx.planVars,
              planCtx,
              incompleteReasons,
            );
          })(),
        ),
      );
    }
  }

  if (!rootNodes.length && incompleteReasons.length === 0) {
    incompleteReasons.push('Empty operation plan');
  }

  // Mutations often share subgraph state (requestId counters); root fields must
  // run in document order. Queries/subscriptions can fan out in Parallel.
  const rootRaw: StitchPlanNode =
    rootNodes.length === 1
      ? rootNodes[0]!
      : {
          kind: operation.operation === 'mutation' ? 'Sequence' : 'Parallel',
          nodes: rootNodes,
        };

  // Flatten any leftover Condition trees so both branches participate in
  // coalesce / BatchFetch with per-hop runIf (schedule stays cacheable).
  const withoutConditions = flattenConditionsToRunIf(rootRaw);
  const optimized = optimizeStitchPlanNode(withoutConditions, stitchingInfo, planCtx);
  const coalesced = coalesceSamePathEntityFields(optimized, stitchingInfo, planCtx);
  const packed = packIndependentWaves(
    optimizeStitchPlanNode(coalesced, stitchingInfo, planCtx),
    stitchingInfo,
    planCtx,
  );
  const isMutation = operation.operation === 'mutation';
  // Mutations: encode document order into dependsOn edges.
  // Queries: peel/batch then continuous dataflow on those edges.
  const annotated = annotateFetchDeps(
    isMutation
      ? packed
      : groupParallelBatchFetches(
          compressProductsIntoDeepWave(
            peelLeadingEntityFetches(
              peelRootParallelHeads(packed, stitchingInfo),
              stitchingInfo,
              planCtx,
            ),
            stitchingInfo,
            planCtx,
          ),
          stitchingInfo,
          planCtx,
        ),
    stitchingInfo,
    { serializeSequences: isMutation, fragments, planCtx },
  );

  // Entity reuse is always planned for queries; mutations skip at execute.
  const withReuse = isMutation ? annotated : annotateEntityReuse(annotated);
  // Wave fold: same dependsOn wave + same subgraph → one BatchFetch
  // (or covering Fetch). Runs after reuse so reuse edges affect wave layers.
  const folded = isMutation
    ? withReuse
    : foldSameWaveSubgraphFetches(withReuse, stitchingInfo, planCtx);

  // Deep recursive entity graphs (many-plans) can leave mutual dependsOn after
  // fold; drop back-edges so the schedule stays a DAG.
  const acyclic = stripDependsOnCycles(folded);

  // Stamp Federation `@fromContext` rewrites onto entity hops before docs.
  const rootType = getDefinedRootType(schema, operation.operation);
  const reservedVariableNames = new Set(
    (operation.variableDefinitions ?? []).map(d => d.variable.name.value),
  );
  const withContext = attachContextArgumentsToPlan(acyclic, schema, stitchingInfo, {
    operation,
    rootType,
    fragments,
    reservedVariableNames,
  });

  // Prebuild hop documents at plan time (queries + mutations). Root
  // @skip/@include use runIf; nested directives stay on the AST for subgraphs.
  const withDocs = preparePlanDocuments(withContext, {
    operation,
    fragments,
    fieldNodesByField: planFieldNodesByField(stitchingInfo, planCtx),
  });
  // Final plan: no Sequence barriers — flat bag + dependsOn schedule.
  // Flatten can lift identical resolveTo BatchFetches from nested continues into
  // Parallel siblings; coalesce overlapping local hops again before scheduling.
  // Mutations keep post-deps slots separate (document-order gates vs middle).
  const root = coalesceOverlappingParallelHops(schema, flattenPlanControlFlow(withDocs), {
    preserveMutationSlots: operation.operation === 'mutation',
  });
  let schedule: StitchPlan['schedule'];
  if (!planHasCondition(root)) {
    const hops = [];
    collectExecutableHops(root, hops, {});
    if (hops.length) {
      schedule = buildPlanSchedule(hops);
    }
  }
  // Same miss can be pushed from multiple planLocalFieldIsland entries; keep
  // plan.incompleteReasons unique so clients / executor messages stay readable.
  const uniqueIncompleteReasons = [...new Set(incompleteReasons)];
  return {
    operation,
    fragments,
    root,
    schedule,
    variableDefaults: collectVariableDefaults(operation, schema),
    incomplete: uniqueIncompleteReasons.length > 0,
    incompleteReasons: uniqueIncompleteReasons,
  };
}

function collectExecutableFetches(
  node: StitchPlanNode,
  out: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>,
): void {
  if (node.kind === 'Fetch') {
    out.push(node);
    if (node.continue) {
      collectExecutableFetches(node.continue, out);
    }
    return;
  }
  if (node.kind === 'BatchFetch') {
    // Expand for reschedule input - shouldn't appear before reschedule.
    for (const alias of node.aliases) {
      out.push({
        kind: 'Fetch',
        subschema: node.subschema,
        entityTypeName: alias.entityTypeName,
        selectionSet: alias.selectionSet,
        flattenPaths: alias.flattenPaths,
      });
    }
    // Match assignDepsOnly: visit continue so counters stay aligned.
    if (node.continue) {
      collectExecutableFetches(node.continue, out);
    }
    return;
  }
  if (node.kind === 'Island' || node.kind === 'Subscription') {
    if (node.continue) {
      collectExecutableFetches(node.continue, out);
    }
    return;
  }
  if (node.kind === 'Condition') {
    if (node.ifClause) {
      collectExecutableFetches(node.ifClause, out);
    }
    if (node.elseClause) {
      collectExecutableFetches(node.elseClause, out);
    }
    return;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      collectExecutableFetches(child, out);
    }
  }
}

/**
 * One-level Hive peel: Parallel(Sequence(root,…), Sequence(root,…)) ->
 * Sequence(Parallel(roots), Parallel(rests)) when heads are independent
 * root Fetches. Does not peel entity hops (that starved overlapping work).
 */
function peelRootParallelHeads(node: StitchPlanNode, stitchingInfo: StitchingInfo): StitchPlanNode {
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: peelRootParallelHeads(node.continue, stitchingInfo),
        }
      : node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause ? peelRootParallelHeads(node.ifClause, stitchingInfo) : undefined,
      elseClause: node.elseClause
        ? peelRootParallelHeads(node.elseClause, stitchingInfo)
        : undefined,
    };
  }
  if (node.kind === 'Sequence') {
    return {
      kind: 'Sequence',
      nodes: node.nodes.map(c => peelRootParallelHeads(c, stitchingInfo)),
    };
  }
  if (node.kind !== 'Parallel' || node.nodes.length < 2) {
    return node.kind === 'Parallel' && node.nodes.length === 1
      ? peelRootParallelHeads(node.nodes[0]!, stitchingInfo)
      : node;
  }

  const children = node.nodes.map(c => peelRootParallelHeads(c, stitchingInfo));
  type Peel = { head: StitchPlanNode; rest: StitchPlanNode | null };
  const peels: Array<Peel | null> = children.map(child => {
    if (child.kind === 'Sequence' && child.nodes.length > 0) {
      const head = child.nodes[0]!;
      if (head.kind !== 'Fetch' || !head.rootField) {
        return null;
      }
      return {
        head,
        rest: child.nodes.length > 1 ? toSeqOrSingle(child.nodes.slice(1)) : null,
      };
    }
    if (child.kind === 'Fetch' && child.rootField) {
      return { head: child, rest: null };
    }
    return null;
  });
  if (peels.some(p => p == null) || !peels.some(p => p!.rest != null)) {
    return { kind: 'Parallel', nodes: children };
  }

  const heads = peels.map(p => p!.head);
  // Root heads never depend on each other via requires.
  const rests = peels.map(p => p!.rest).filter((r): r is StitchPlanNode => r != null);
  const next: StitchPlanNode[] = [{ kind: 'Parallel', nodes: heads }];
  if (rests.length === 1) {
    next.push(rests[0]!);
  } else if (rests.length > 1) {
    next.push({ kind: 'Parallel', nodes: rests });
  }
  return toSeqOrSingle(next);
}

/**
 * Parallel(Sequence(entityFetch, …rest), siblings…) ->
 * Sequence(Parallel(entityFetch, siblings…), rest) when the entity hop does
 * not depend on any sibling. Pulls reviews@users into the same wave as
 * inventory∥reviews@TP (Hive wave 2).
 */
function peelLeadingEntityFetches(
  node: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): StitchPlanNode {
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: peelLeadingEntityFetches(node.continue, stitchingInfo, planCtx),
        }
      : node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause
        ? peelLeadingEntityFetches(node.ifClause, stitchingInfo, planCtx)
        : undefined,
      elseClause: node.elseClause
        ? peelLeadingEntityFetches(node.elseClause, stitchingInfo, planCtx)
        : undefined,
    };
  }
  if (node.kind === 'Sequence') {
    return {
      kind: 'Sequence',
      nodes: node.nodes.map(c => peelLeadingEntityFetches(c, stitchingInfo, planCtx)),
    };
  }
  if (node.kind !== 'Parallel' || node.nodes.length < 2) {
    return node;
  }
  const children = node.nodes.map(c => peelLeadingEntityFetches(c, stitchingInfo, planCtx));

  const lifted: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> = [];
  const rests: StitchPlanNode[] = [];
  const kept: StitchPlanNode[] = [];
  let changed = false;
  for (const child of children) {
    if (child.kind !== 'Sequence' || child.nodes.length < 2) {
      kept.push(child);
      continue;
    }
    const head = child.nodes[0]!;
    if (head.kind !== 'Fetch' || !head.entityTypeName || head.rootField) {
      kept.push(child);
      continue;
    }
    // Never peel @requires-bearing hops - providers must stay ordered.
    if (collectRequiresDeps(stitchingInfo, head).length > 0) {
      kept.push(child);
      continue;
    }
    const siblings = children.filter(c => c !== child);
    const blocked = siblings.some(
      sib =>
        sequenceContainsFetchDependingOn(sib, head, stitchingInfo, planCtx) ||
        (sib.kind === 'Fetch'
          ? fetchDependsOn(stitchingInfo, head, sib, undefined, planCtx)
          : false) ||
        collectFetchesDeep(sib).some(f =>
          fetchDependsOn(stitchingInfo, head, f, undefined, planCtx),
        ),
    );
    if (blocked) {
      kept.push(child);
      continue;
    }
    lifted.push(head);
    rests.push(toSeqOrSingle(child.nodes.slice(1)));
    changed = true;
  }
  if (!changed) {
    return { kind: 'Parallel', nodes: children };
  }
  // Heads + untouched siblings run together; peeled rests continue after
  // (products@users must not race its reviews@users provider).
  // Unwrap Parallel-of-Fetches siblings so reviews@TP sits next to
  // reviews@users for BatchFetch - without flattening arbitrary nests.
  const wave: StitchPlanNode[] = [...lifted];
  for (const k of kept) {
    if (
      k.kind === 'Parallel' &&
      k.nodes.every(n => n.kind === 'Fetch' && Boolean(n.entityTypeName) && !n.rootField)
    ) {
      wave.push(...k.nodes);
    } else {
      wave.push(k);
    }
  }
  return toSeqOrSingle([
    { kind: 'Parallel', nodes: wave },
    ...(rests.length === 1
      ? rests
      : rests.length > 1
        ? [{ kind: 'Parallel' as const, nodes: rests }]
        : []),
  ]);
}

function collectFetchesDeep(
  node: StitchPlanNode,
): Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> {
  const out: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> = [];
  collectExecutableFetches(node, out);
  return out;
}

/**
 * Sequence(…, Fetch(products@users), Parallel(accounts, products_deep), …)
 * -> Sequence(…, Parallel(products@users, accounts, products_deep), …)
 * when products@users is independent of the Parallel children.
 */
function compressProductsIntoDeepWave(
  node: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): StitchPlanNode {
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: compressProductsIntoDeepWave(node.continue, stitchingInfo, planCtx),
        }
      : node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause
        ? compressProductsIntoDeepWave(node.ifClause, stitchingInfo, planCtx)
        : undefined,
      elseClause: node.elseClause
        ? compressProductsIntoDeepWave(node.elseClause, stitchingInfo, planCtx)
        : undefined,
    };
  }
  if (node.kind === 'Parallel') {
    return {
      kind: 'Parallel',
      nodes: node.nodes.map(c => compressProductsIntoDeepWave(c, stitchingInfo, planCtx)),
    };
  }
  if (node.kind !== 'Sequence') {
    return node;
  }
  const nodes = node.nodes.map(c => compressProductsIntoDeepWave(c, stitchingInfo, planCtx));
  const flat: StitchPlanNode[] = [];
  for (const n of nodes) {
    if (n.kind === 'Sequence') {
      flat.push(...n.nodes);
    } else {
      flat.push(n);
    }
  }
  for (let i = 0; i + 1 < flat.length; i++) {
    const cur = flat[i]!;
    const next = flat[i + 1]!;
    if (cur.kind !== 'Fetch' || !cur.entityTypeName || next.kind !== 'Parallel') {
      continue;
    }
    // Only fold into a deep wave that already has the same entity selection
    // (Hive products@users ∪ products_deep). Avoid lifting unrelated hops
    // into arbitrary Parallels (complex-entity-call).
    const curKey = `${cur.subschema.name}|${cur.entityTypeName}|${selectionSetKey(cur.selectionSet)}`;
    const hasMatch = next.nodes.some(
      n =>
        n.kind === 'Fetch' &&
        !n.rootField &&
        `${n.subschema.name}|${n.entityTypeName}|${selectionSetKey(n.selectionSet)}` === curKey,
    );
    if (!hasMatch) {
      continue;
    }
    const midFetches = collectFetchesDeep(next);
    if (
      midFetches.some(
        m =>
          fetchDependsOn(stitchingInfo, cur, m, undefined, planCtx) ||
          fetchDependsOn(stitchingInfo, m, cur, undefined, planCtx),
      )
    ) {
      continue;
    }
    // Merge same-type same-selection entity Fetches into multi-path (Hive
    // products wave) while keeping other Parallel children.
    const parallelNodes: StitchPlanNode[] = [cur, ...next.nodes];
    const byKey = new Map<string, Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>>();
    const others: StitchPlanNode[] = [];
    for (const n of parallelNodes) {
      if (n.kind === 'Fetch' && n.entityTypeName && !n.rootField) {
        const key = `${n.subschema.name}|${n.entityTypeName}|${selectionSetKey(n.selectionSet)}`;
        let list = byKey.get(key);
        if (!list) {
          list = [];
          byKey.set(key, list);
        }
        list.push(n);
      } else {
        others.push(n);
      }
    }
    const mergedParallel: StitchPlanNode[] = [...others];
    for (const group of byKey.values()) {
      mergedParallel.push(group.length > 1 ? mergeMultiPathFetches(group) : group[0]!);
    }
    flat.splice(i, 2, {
      kind: 'Parallel',
      nodes: mergedParallel,
    });
    return compressProductsIntoDeepWave(toSeqOrSingle(flat), stitchingInfo, planCtx);
  }
  return toSeqOrSingle(flat);
}

/**
 * Resolve a type from any known subschema (prefer object/interface/union).
 */
function resolveEntityGraphqlType(stitchingInfo: StitchingInfo, typeName: string) {
  for (const sub of allKnownSubschemas(stitchingInfo)) {
    const t = sub.schema.getType(typeName);
    if (t != null) {
      return t;
    }
  }
  return null;
}

/**
 * Possible runtime object type names for an entity hop type. Concrete → self;
 * interface/union → possible types from the first subschema that defines it.
 */
function possibleEntityTypeNames(stitchingInfo: StitchingInfo, typeName: string): Set<string> {
  const t = resolveEntityGraphqlType(stitchingInfo, typeName);
  if (t == null) {
    return new Set();
  }
  if (isObjectType(t)) {
    return new Set([t.name]);
  }
  if (isInterfaceType(t) || isUnionType(t)) {
    for (const sub of allKnownSubschemas(stitchingInfo)) {
      const local = sub.schema.getType(typeName);
      if (
        local &&
        (isInterfaceType(local) || isUnionType(local)) &&
        'getPossibleTypes' in sub.schema
      ) {
        try {
          const possibles = sub.schema.getPossibleTypes(local as any);
          if (possibles?.length) {
            return new Set(possibles.map((p: { name: string }) => p.name));
          }
        } catch {
          // fall through
        }
      }
    }
    // Fallback: collect object types implementing the interface name
    const out = new Set<string>();
    for (const sub of allKnownSubschemas(stitchingInfo)) {
      for (const typ of Object.values(sub.schema.getTypeMap())) {
        if (!isObjectType(typ)) continue;
        if (isInterfaceType(t) && typ.getInterfaces().some(i => i.name === typeName)) {
          out.add(typ.name);
        }
      }
    }
    return out;
  }
  return new Set();
}

/**
 * When entity types nest (Book possibles ⊆ Product possibles) under the same
 * flatten paths, merge into one Fetch on the covering type with inline
 * fragments for more-specific selections (Product||Book → one hop).
 *
 * Same concrete type twice (Post comments-bridge ‖ Post.author @requires) must
 * stay split — covering coalescence would wrap author in `... on Post` and
 * schedule it before nested requires providers.
 */
function tryCoalesceOverlappingEntityFetches(
  stitchingInfo: StitchingInfo,
  fetches: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>,
): Extract<StitchPlanNode, { kind: 'Fetch' }> | null {
  if (fetches.length < 2) {
    return null;
  }
  const distinctTypes = new Set(fetches.map(f => f.entityTypeName));
  if (distinctTypes.size < 2) {
    return null;
  }
  const annotated = fetches.map(f => ({
    f,
    set: possibleEntityTypeNames(stitchingInfo, f.entityTypeName!),
  }));
  if (annotated.some(a => a.set.size === 0)) {
    return null;
  }
  // Covering type: possibles ⊇ every other type's possibles (widest abstract).
  // Require a strict superset vs at least one peer so Post||Post never merges.
  let cover: (typeof annotated)[number] | null = null;
  for (const cand of annotated) {
    const coversAll = annotated.every(o => {
      for (const n of o.set) {
        if (!cand.set.has(n)) {
          return false;
        }
      }
      return true;
    });
    if (!coversAll) {
      continue;
    }
    // Wider when possibles are a strict superset, or when an abstract
    // (interface/union) covers a concrete with the same possible set —
    // Product possibles === Book possibles === {Book} still needs one
    // covering Product hop (fold-reuse). Same concrete twice (Post||Post)
    // stays split: neither side is abstract.
    const strictlyWider = annotated.some(o => {
      if (o === cand) {
        return false;
      }
      if (![...o.set].every(n => cand.set.has(n))) {
        return false;
      }
      if (cand.set.size > o.set.size) {
        return true;
      }
      const candAbstract = !cand.set.has(cand.f.entityTypeName!);
      const oConcrete = o.set.has(o.f.entityTypeName!);
      return (
        candAbstract &&
        oConcrete &&
        cand.f.entityTypeName !== o.f.entityTypeName &&
        cand.set.size === o.set.size
      );
    });
    if (!strictlyWider) {
      continue;
    }
    if (!cover || cand.set.size > cover.set.size) {
      cover = cand;
    }
  }
  if (!cover) {
    return null;
  }
  // Same flatten-path set (same-root Product||Book). Multi-path unions stay
  // on BatchFetch / mergeMultiPathFetches.
  const pathKey = (f: Extract<StitchPlanNode, { kind: 'Fetch' }>) =>
    fetchFlattenPaths(f)
      .map(p => p.join('\0'))
      .sort()
      .join('/');
  const pk0 = pathKey(fetches[0]!);
  if (!pk0 || fetches.some(f => pathKey(f) !== pk0)) {
    return null;
  }
  if (pathsHaveNesting(fetchFlattenPaths(cover.f))) {
    return null;
  }
  // Covering type must own a merge config on this subschema.
  if (!cover.f.subschema.merge?.[cover.f.entityTypeName!]) {
    return null;
  }

  let selectionSet = cover.f.selectionSet;
  for (const o of annotated) {
    if (o === cover) {
      continue;
    }
    const typeName = o.f.entityTypeName!;
    selectionSet = unionSelectionSets(selectionSet, {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: {
            kind: Kind.NAMED_TYPE,
            name: { kind: Kind.NAME, value: typeName },
          },
          selectionSet: o.f.selectionSet,
        },
      ],
    });
  }

  let runIf = cover.f.runIf;
  for (const o of annotated) {
    if (o === cover) continue;
    runIf = orRunIf(runIf, o.f.runIf);
  }

  return mergeHopScheduleMeta(
    {
      kind: 'Fetch',
      subschema: cover.f.subschema,
      entityTypeName: cover.f.entityTypeName,
      selectionSet,
      flattenPaths: fetchFlattenPaths(cover.f),
      runIf,
    },
    annotated.map(a => a.f),
  );
}

type EntityFetchHop = Extract<StitchPlanNode, { kind: 'Fetch' }> & {
  entityTypeName: string;
};
type FoldableEntityHop = EntityFetchHop | Extract<StitchPlanNode, { kind: 'BatchFetch' }>;

function isEntityFetchHop(n: StitchPlanNode): n is EntityFetchHop {
  return n.kind === 'Fetch' && Boolean(n.entityTypeName) && !n.rootField;
}

function isFoldableEntityHop(n: StitchPlanNode): n is FoldableEntityHop {
  // `@resolveTo` BatchFetch (resolveToBatch) is not an entity merge hop.
  return isEntityFetchHop(n) || (n.kind === 'BatchFetch' && !n.resolveToBatch);
}

/**
 * Subschema identity for BatchFetch grouping. Always object identity — not
 * `name` alone. Federation computed-isolation clones share a graph name
 * (`A`) but only expose their own @requires fields (shippingEstimate vs
 * shippingEstimateEUR); name-keyed BatchFetch filtered the second alias
 * against the first clone and stripped it to bare `upc`.
 */
function makeSubschemaKeyFn(): (s: Subschema) => string {
  const ids = new WeakMap<object, string>();
  let seq = 0;
  return (s: Subschema): string => {
    let id = ids.get(s);
    if (!id) {
      id = `${s.name ?? 'anon'}:${seq++}`;
      ids.set(s, id);
    }
    return id;
  };
}

/**
 * Collapse same-subschema entity Fetches into covering Fetch / multi-path /
 * BatchFetch. Shared by Parallel grouping and wave fold.
 */
function collapseSameSubschemaEntityFetches(
  stitchingInfo: StitchingInfo,
  group: EntityFetchHop[],
): StitchPlanNode {
  if (group.length === 0) {
    throw new Error('collapseSameSubschemaEntityFetches: empty group');
  }
  if (group.length === 1) {
    return group[0]!;
  }

  const byEntityType = new Map<string, EntityFetchHop[]>();
  for (const g of group) {
    const tk = g.entityTypeName;
    let list = byEntityType.get(tk);
    if (!list) {
      list = [];
      byEntityType.set(tk, list);
    }
    list.push(g);
  }
  const collapsed: EntityFetchHop[] = [];
  for (const typeGroup of byEntityType.values()) {
    const united = tryUnionEntityFetches(stitchingInfo, typeGroup);
    if (united) {
      collapsed.push(united as EntityFetchHop);
      continue;
    }
    if (typeGroup.length === 1) {
      collapsed.push(typeGroup[0]!);
      continue;
    }
    const sameSel =
      typeGroup.every(
        g => selectionSetKey(g.selectionSet) === selectionSetKey(typeGroup[0]!.selectionSet),
      ) && !pathsHaveNesting(typeGroup.flatMap(fetchFlattenPaths));
    if (sameSel) {
      collapsed.push(mergeMultiPathFetches(typeGroup) as EntityFetchHop);
    } else {
      collapsed.push(...typeGroup);
    }
  }

  if (collapsed.length === 1) {
    return collapsed[0]!;
  }

  const covering = tryCoalesceOverlappingEntityFetches(stitchingInfo, collapsed);
  if (covering) {
    return covering;
  }

  // Keep contextual hops out of shared BatchFetch (no arg injection there).
  const ordinary: EntityFetchHop[] = [];
  const contextual: EntityFetchHop[] = [];
  for (const g of collapsed) {
    if (
      selectionHasContextArguments(stitchingInfo, g.subschema, g.entityTypeName, g.selectionSet)
    ) {
      contextual.push(g);
    } else {
      ordinary.push(g);
    }
  }
  if (contextual.length && ordinary.length === 0) {
    return contextual.length === 1 ? contextual[0]! : { kind: 'Parallel', nodes: contextual };
  }
  if (contextual.length && ordinary.length) {
    // Ordinary BatchFetch must own only ordinary hops' completion IDs so
    // withFoldScheduleMeta does not give contextual completesIds to both
    // Parallel children.
    const ordinaryCompletesIds = [...new Set(ordinary.flatMap(hopCompletesIdList))];
    const batchOrdinary =
      ordinary.length === 1
        ? ordinary[0]!
        : ({
            kind: 'BatchFetch' as const,
            id: ordinaryCompletesIds[0],
            completesIds: ordinaryCompletesIds.length ? ordinaryCompletesIds : undefined,
            subschema: ordinary[0]!.subschema,
            aliases: ordinary.map((g, i) => batchAliasFromEntityHop(g, i)),
            runIf: ordinary.reduce(
              (acc: ReturnType<typeof orRunIf>, g) => orRunIf(acc, g.runIf),
              ordinary[0]!.runIf as ReturnType<typeof orRunIf>,
            ),
          } satisfies StitchPlanNode);
    return {
      kind: 'Parallel',
      nodes: [batchOrdinary, ...contextual],
    };
  }

  const batchCompletesIds = [...new Set(collapsed.flatMap(hopCompletesIdList))];
  return {
    kind: 'BatchFetch',
    id: batchCompletesIds[0],
    completesIds: batchCompletesIds.length ? batchCompletesIds : undefined,
    subschema: collapsed[0]!.subschema,
    aliases: collapsed.map((g, i) => batchAliasFromEntityHop(g, i)),
    runIf: collapsed.reduce(
      (acc: ReturnType<typeof orRunIf>, g) => orRunIf(acc, g.runIf),
      collapsed[0]!.runIf as ReturnType<typeof orRunIf>,
    ),
  };
}

function batchAliasFromEntityHop(
  g: EntityFetchHop,
  index: number,
): Extract<StitchPlanNode, { kind: 'BatchFetch' }>['aliases'][number] {
  const completesIds = hopCompletesIdList(g);
  return {
    alias: `_e${index}`,
    entityTypeName: g.entityTypeName,
    selectionSet: g.selectionSet,
    flattenPaths: fetchFlattenPaths(g),
    runIf: g.runIf,
    ...(completesIds.length ? { completesIds } : {}),
  };
}

/**
 * Resolve the completion IDs an expanded BatchFetch alias should carry.
 * Prefer per-alias `completesIds` (same-type coalesce folded into the batch).
 * Fall back to one node-level id per alias only when counts match.
 */
function completesIdsForBatchAlias(
  hop: Extract<StitchPlanNode, { kind: 'BatchFetch' }>,
  aliasIndex: number,
): string[] {
  const alias = hop.aliases[aliasIndex]!;
  if (alias.completesIds?.length) {
    return [...alias.completesIds];
  }
  const nodeIds = hop.completesIds?.length ? hop.completesIds : hop.id ? [hop.id] : [];
  if (nodeIds.length === hop.aliases.length) {
    const id = nodeIds[aliasIndex];
    return id ? [id] : [];
  }
  // Mismatched counts without per-alias sets: do not assign by position
  // (that would steal another alias's id). Leave empty; callers keep node id.
  return [];
}

function expandFoldableToEntityFetches(hop: FoldableEntityHop): EntityFetchHop[] {
  if (hop.kind === 'Fetch') {
    return [hop];
  }
  // Prefer each alias's own completesIds so a re-fold after same-type
  // multi-path coalesce does not drop extra IDs via positional mapping.
  return hop.aliases.map((a, i) => {
    const ids = completesIdsForBatchAlias(hop, i);
    return {
      kind: 'Fetch' as const,
      ...(ids.length ? { id: ids[0], completesIds: ids } : {}),
      ...(hop.dependsOn?.length ? { dependsOn: hop.dependsOn } : {}),
      subschema: hop.subschema,
      entityTypeName: a.entityTypeName,
      selectionSet: a.selectionSet,
      flattenPaths: a.flattenPaths,
      runIf: a.runIf,
      ...(a.contextArguments?.length ? { contextArguments: a.contextArguments } : {}),
    };
  });
}

function hopCompletesIdList(hop: { id?: string; completesIds?: string[] }): string[] {
  if (hop.completesIds?.length) {
    return [...hop.completesIds];
  }
  return hop.id ? [hop.id] : [];
}

/**
 * Copy union of source hops' id / completesIds / dependsOn onto a collapsed
 * Fetch (tryUnion / mergeMultiPath / covering coalesce). Without this, same-type
 * coalescing after BatchFetch expansion drops schedule meta and mixed
 * Parallel(ordinary, contextual) children can lack an `id`.
 */
function mergeHopScheduleMeta(
  hop: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  sources: ReadonlyArray<{ id?: string; completesIds?: string[]; dependsOn?: string[] }>,
): Extract<StitchPlanNode, { kind: 'Fetch' }> {
  const completesIds = [...new Set(sources.flatMap(hopCompletesIdList))];
  const dependsOn = new Set<string>();
  for (const h of sources) {
    for (const d of h.dependsOn ?? []) {
      dependsOn.add(d);
    }
  }
  for (const id of completesIds) {
    dependsOn.delete(id);
  }
  const depList = [...dependsOn];
  return {
    ...hop,
    id: hop.id ?? completesIds[0],
    completesIds: completesIds.length ? completesIds : hop.completesIds,
    dependsOn: depList.length ? depList : hop.dependsOn,
  };
}

type ExecutableHop =
  | Extract<StitchPlanNode, { kind: 'Fetch' }>
  | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
  | Extract<StitchPlanNode, { kind: 'Island' }>;

/** Flatten paths this hop writes into (Fetch / Island / BatchFetch aliases). */
function hopFlattenPaths(hop: ExecutableHop): PathSegment[][] {
  if (hop.kind === 'Fetch') {
    return fetchFlattenPaths(hop);
  }
  if (hop.kind === 'Island') {
    return islandFlattenPaths(hop);
  }
  return hop.aliases.flatMap(a => (a.flattenPaths?.length ? a.flattenPaths.map(p => [...p]) : []));
}

/**
 * Remove dependsOn edges that make the hop graph cyclic.
 * Among a cycle, drop edges where an earlier hop waits on a later hop
 * (annotate order); keep later→earlier so providers still gate consumers.
 * Prefer keeping key path-parent waits (exact parent flatten path, not also
 * at the consumer path) so strip does not strand nested leaves (many-plans f4).
 */
function attachContextArgumentsToPlan(
  node: StitchPlanNode,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  planCtx: {
    operation: OperationDefinitionNode;
    rootType: GraphQLObjectType | null | undefined;
    fragments?: Record<string, FragmentDefinitionNode>;
    reservedVariableNames?: ReadonlySet<string>;
  },
  variableCounter: { n: number } = { n: 0 },
): StitchPlanNode {
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    return {
      kind: node.kind,
      nodes: node.nodes.map(n =>
        attachContextArgumentsToPlan(n, schema, stitchingInfo, planCtx, variableCounter),
      ),
    };
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause
        ? attachContextArgumentsToPlan(
            node.ifClause,
            schema,
            stitchingInfo,
            planCtx,
            variableCounter,
          )
        : undefined,
      elseClause: node.elseClause
        ? attachContextArgumentsToPlan(
            node.elseClause,
            schema,
            stitchingInfo,
            planCtx,
            variableCounter,
          )
        : undefined,
    };
  }
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    (node.kind === 'Fetch' && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: attachContextArgumentsToPlan(
            node.continue,
            schema,
            stitchingInfo,
            planCtx,
            variableCounter,
          ),
        }
      : node;
  }
  if (node.kind === 'BatchFetch') {
    if (node.resolveToBatch) {
      return node.continue
        ? {
            ...node,
            continue: attachContextArgumentsToPlan(
              node.continue,
              schema,
              stitchingInfo,
              planCtx,
              variableCounter,
            ),
          }
        : node;
    }
    // Contextual aliases must not share the raw BatchFetch document (no arg
    // injection). Expand them to Fetch hops that carry contextArguments.
    // Use per-alias completesIds when present (same-type coalesce into batch).
    const ordinary: typeof node.aliases = [];
    const ordinaryIds: string[] = [];
    const contextual: StitchPlanNode[] = [];
    for (let i = 0; i < node.aliases.length; i++) {
      const alias = node.aliases[i]!;
      const aliasCompletes = completesIdsForBatchAlias(node, i);
      if (
        !selectionHasContextArguments(
          stitchingInfo,
          node.subschema,
          alias.entityTypeName,
          alias.selectionSet,
        )
      ) {
        ordinary.push(alias);
        ordinaryIds.push(...aliasCompletes);
        continue;
      }
      const path = alias.flattenPaths[0] ?? [];
      const contextArguments = buildContextArgumentsForFetch(
        schema,
        stitchingInfo,
        node.subschema,
        alias.entityTypeName,
        alias.selectionSet,
        path,
        variableCounter,
        {
          operation: planCtx.operation,
          rootType: planCtx.rootType,
          fragments: planCtx.fragments,
          reservedVariableNames: planCtx.reservedVariableNames,
        },
      );
      contextual.push({
        kind: 'Fetch',
        id: aliasCompletes[0] ?? node.id,
        completesIds: aliasCompletes.length
          ? aliasCompletes
          : (node.completesIds ?? (node.id ? [node.id] : undefined)),
        dependsOn: node.dependsOn,
        subschema: node.subschema,
        entityTypeName: alias.entityTypeName,
        selectionSet: alias.selectionSet,
        flattenPaths: alias.flattenPaths,
        runIf: alias.runIf,
        ...(contextArguments ? { contextArguments } : {}),
      });
    }
    if (!contextual.length) {
      return node;
    }
    if (!ordinary.length) {
      return contextual.length === 1 ? contextual[0]! : { kind: 'Parallel', nodes: contextual };
    }
    const batchRest: StitchPlanNode = {
      ...node,
      aliases: ordinary,
      id: ordinaryIds[0] ?? node.id,
      completesIds: ordinaryIds.length ? [...new Set(ordinaryIds)] : undefined,
    };
    return { kind: 'Parallel', nodes: [batchRest, ...contextual] };
  }
  if (node.kind === 'Fetch') {
    if (
      !node.entityTypeName ||
      !node.flattenPaths?.length ||
      !selectionHasContextArguments(
        stitchingInfo,
        node.subschema,
        node.entityTypeName,
        node.selectionSet,
      )
    ) {
      return node;
    }
    // Representative parentDepth from flattenPaths[0]; execute resolves the
    // nearest provider per entity via providerTypeNames (multi-path safe).
    const path = node.flattenPaths[0]!;
    const contextArguments = buildContextArgumentsForFetch(
      schema,
      stitchingInfo,
      node.subschema,
      node.entityTypeName,
      node.selectionSet,
      path,
      variableCounter,
      {
        operation: planCtx.operation,
        rootType: planCtx.rootType,
        fragments: planCtx.fragments,
        reservedVariableNames: planCtx.reservedVariableNames,
      },
    );
    return contextArguments ? { ...node, contextArguments } : node;
  }
  return node;
}

function stripDependsOnCycles(root: StitchPlanNode): StitchPlanNode {
  const hops: ExecutableHop[] = [];
  collectExecutableHops(root, hops, {});
  if (hops.length < 2) {
    return root;
  }
  const idOwner = new Map<string, number>();
  for (let i = 0; i < hops.length; i++) {
    for (const id of hopCompletesIdList(hops[i]! as FoldableEntityHop)) {
      if (!idOwner.has(id)) {
        idOwner.set(id, i);
      }
    }
    const hid = hops[i]!.id;
    if (hid && !idOwner.has(hid)) {
      idOwner.set(hid, i);
    }
  }

  // Mutable adjacency: i waits on j.
  const preds: number[][] = hops.map(() => []);
  for (let i = 0; i < hops.length; i++) {
    const deps = hops[i]!.dependsOn ?? [];
    const seen = new Set<number>();
    for (const d of deps) {
      const j = idOwner.get(d);
      if (j == null || j === i || seen.has(j)) {
        continue;
      }
      seen.add(j);
      preds[i]!.push(j);
    }
  }

  const dropForHop = new Map<number, Set<number>>();
  const markDrop = (from: number, to: number) => {
    let set = dropForHop.get(from);
    if (!set) {
      set = new Set();
      dropForHop.set(from, set);
    }
    set.add(to);
    preds[from] = preds[from]!.filter(j => j !== to);
  };

  const bestPrefixLen = (paths: PathSegment[][], cp: PathSegment[]): number => {
    let best = 0;
    for (const pp of paths) {
      if (pathIsPrefix(pp, cp) && pp.length > best) {
        best = pp.length;
      }
    }
    return best;
  };

  const maxPathLen = (idx: number): number => {
    let m = 0;
    for (const path of hopFlattenPaths(hops[idx]!)) {
      if (path.length > m) {
        m = path.length;
      }
    }
    return m;
  };

  /**
   * Pred owns the exact immediate parent flatten path of some consumer path
   * and does not also fetch at that consumer path. Multi-path hops include
   * shallow ancestors that must not count as key producers for peers —
   * otherwise A↔B both look like immediate parents.
   */
  const isKeyParentEdge = (i: number, j: number): boolean => {
    const consumerPaths = hopFlattenPaths(hops[i]!);
    const predPaths = hopFlattenPaths(hops[j]!);
    if (!consumerPaths.length || !predPaths.length) {
      return false;
    }
    for (const cp of consumerPaths) {
      if (cp.length < 1) {
        continue;
      }
      const parent = cp.slice(0, -1);
      if (
        predPaths.some(pp => pathsEqual(pp, parent)) &&
        !predPaths.some(pp => pathsEqual(pp, cp))
      ) {
        return true;
      }
    }
    return false;
  };

  /**
   * Keep this wait if `pred` uniquely supplies the deepest remaining path
   * prefix for any consumer flatten path. Shallower ancestors must not count
   * as substitutes — they do not create the child entity key.
   */
  const isLastPathParentEdge = (i: number, j: number): boolean => {
    if (isKeyParentEdge(i, j)) {
      // Peer key parents at the same depth are all needed until only one
      // remains; treat every remaining key parent as protected so step 4
      // cannot strand the sole producer of a nested leaf (many-plans f4).
      return true;
    }
    const consumerPaths = hopFlattenPaths(hops[i]!);
    const predPaths = hopFlattenPaths(hops[j]!);
    if (!consumerPaths.length || !predPaths.length) {
      return false;
    }
    for (const cp of consumerPaths) {
      const predBest = bestPrefixLen(predPaths, cp);
      if (predBest === 0) {
        continue;
      }
      let other = false;
      for (const k of preds[i]!) {
        if (k === j) {
          continue;
        }
        if (bestPrefixLen(hopFlattenPaths(hops[k]!), cp) >= predBest) {
          other = true;
          break;
        }
      }
      if (!other) {
        return true;
      }
    }
    return false;
  };

  const stuckOf = (): number[] => {
    const n = hops.length;
    const waits = preds.map(p => p.length);
    const dependents: number[][] = Array.from({ length: n }, () => []);
    for (let i = 0; i < n; i++) {
      for (const j of preds[i]!) {
        dependents[j]!.push(i);
      }
    }
    const queue: number[] = [];
    for (let i = 0; i < n; i++) {
      if (waits[i] === 0) {
        queue.push(i);
      }
    }
    let seen = 0;
    const remaining = waits.slice();
    while (queue.length) {
      const i = queue.pop()!;
      seen++;
      for (const d of dependents[i]!) {
        remaining[d]!--;
        if (remaining[d] === 0) {
          queue.push(d);
        }
      }
    }
    if (seen === n) {
      return [];
    }
    const stuck: number[] = [];
    for (let i = 0; i < n; i++) {
      if (remaining[i]! > 0) {
        stuck.push(i);
      }
    }
    return stuck;
  };

  /**
   * Cyclic SCC membership of the wait graph (hop → scc id). Downstream hops
   * that merely wait on a cycle (but are not in one) must keep their waits —
   * fallback edge drops only break real cycles, and only within the same SCC
   * (never cross-component waits between two separate cycles).
   */
  const hopCyclicScc = (): Map<number, number> => {
    const n = hops.length;
    const index = new Array<number>(n).fill(-1);
    const lowlink = new Array<number>(n).fill(0);
    const onStack = new Array<boolean>(n).fill(false);
    const stack: number[] = [];
    let idx = 0;
    let sccId = 0;
    const sccOf = new Map<number, number>();
    const strongConnect = (v: number) => {
      index[v] = idx;
      lowlink[v] = idx;
      idx++;
      stack.push(v);
      onStack[v] = true;
      for (const w of preds[v]!) {
        if (index[w] === -1) {
          strongConnect(w);
          lowlink[v] = Math.min(lowlink[v]!, lowlink[w]!);
        } else if (onStack[w]) {
          lowlink[v] = Math.min(lowlink[v]!, index[w]!);
        }
      }
      if (lowlink[v] === index[v]) {
        const component: number[] = [];
        let w: number;
        do {
          w = stack.pop()!;
          onStack[w] = false;
          component.push(w);
        } while (w !== v);
        const cyclic = component.length > 1 || (component.length === 1 && preds[v]!.includes(v));
        if (cyclic) {
          const id = sccId++;
          for (const c of component) {
            sccOf.set(c, id);
          }
        }
      }
    };
    for (let v = 0; v < n; v++) {
      if (index[v] === -1) {
        strongConnect(v);
      }
    }
    return sccOf;
  };

  // Break mutual waits toward deeper consumers / non-key-parent directions
  // before the iterative SCC strip so peer key parents stay intact.
  for (let i = 0; i < hops.length; i++) {
    for (const j of [...preds[i]!]) {
      if (j <= i || !preds[j]!.includes(i)) {
        continue;
      }
      const iNeedsJ = isKeyParentEdge(i, j);
      const jNeedsI = isKeyParentEdge(j, i);
      if (iNeedsJ && !jNeedsI) {
        markDrop(j, i);
      } else if (jNeedsI && !iNeedsJ) {
        markDrop(i, j);
      } else if (iNeedsJ && jNeedsI) {
        // Both are key-parent edges: do not drop by depth here — a depth tie
        // can remove the sole producer for a consumer flatten path. Leave the
        // mutual waits for the later protected SCC passes, which only break
        // cycles while preserving last path-parent / key edges.
      } else {
        // Neither is a key parent: drop the shallower→deeper wait.
        if (maxPathLen(i) >= maxPathLen(j)) {
          markDrop(j, i);
        } else {
          markDrop(i, j);
        }
      }
    }
  }

  // Iteratively break SCCs. Prefer dropping reuseFrom waits, then one
  // earlier→later edge at a time (never a key / last path-parent),
  // then any non-protected edge, then reverse parent→child, and only then
  // a protected path-parent.
  for (let guard = 0; guard < hops.length * hops.length; guard++) {
    const stuck = stuckOf();
    if (!stuck.length) {
      break;
    }
    // Only break waits whose endpoints share the same cyclic SCC — preserve
    // waits from non-cycle hops and cross-component waits between cycles.
    const sccOf = hopCyclicScc();
    const stuckCycle = stuck.filter(i => sccOf.has(i));
    if (!stuckCycle.length) {
      break;
    }
    const sameScc = (i: number, j: number): boolean => {
      const a = sccOf.get(i);
      const b = sccOf.get(j);
      return a != null && a === b;
    };
    let removed = false;
    // 1) Drop one reuseFrom edge inside the stuck cycle (annotation-added waits),
    //    unless it is a protected path-parent for a consumer path.
    reuseOuter: for (const i of stuckCycle) {
      const hop = hops[i]!;
      const reuse =
        hop.kind === 'Fetch' || hop.kind === 'BatchFetch'
          ? new Set(('reuseFrom' in hop && hop.reuseFrom) || [])
          : new Set<string>();
      if (!reuse.size) {
        continue;
      }
      for (const j of preds[i]!) {
        if (!sameScc(i, j) || isLastPathParentEdge(i, j)) {
          continue;
        }
        const pred = hops[j]!;
        const predIds = hopCompletesIdList(pred as FoldableEntityHop);
        const predId = pred.id;
        const isReuse = (predId != null && reuse.has(predId)) || predIds.some(id => reuse.has(id));
        if (isReuse) {
          markDrop(i, j);
          removed = true;
          break reuseOuter;
        }
      }
    }
    if (!removed) {
      // 2) Drop one earlier-waits-on-later edge (i < j), skipping protected parents.
      outer2: for (const i of stuckCycle) {
        for (const j of preds[i]!) {
          if (sameScc(i, j) && i < j && !isLastPathParentEdge(i, j)) {
            markDrop(i, j);
            removed = true;
            break outer2;
          }
        }
      }
    }
    if (!removed) {
      // 3) Drop any one non-protected edge inside the same stuck SCC.
      outer3: for (const i of stuckCycle) {
        for (const j of preds[i]!) {
          if (sameScc(i, j) && !isLastPathParentEdge(i, j)) {
            markDrop(i, j);
            removed = true;
            break outer3;
          }
        }
      }
    }
    if (!removed) {
      // 4) One-way reverse only: waiter is key parent of dep, but dep is NOT a
      //    key parent of the waiter. Mutual A↔B key-parents go to pass 5
      //    (sole-producer checks) — a blind drop strands nested leaves (f4).
      outer4: for (const i of stuckCycle) {
        for (const j of preds[i]!) {
          if (sameScc(i, j) && isKeyParentEdge(j, i) && !isKeyParentEdge(i, j)) {
            markDrop(i, j);
            removed = true;
            break outer4;
          }
        }
      }
    }
    if (!removed) {
      // 5) Prefer non-key-parent, then key-parents with an alternate still present.
      // Do NOT absolute-drop a remaining key-parent — that strands nested leaves (f4).
      const keyParentCount = (i: number, path: PathSegment[]): number => {
        let n = 0;
        for (const j of preds[i]!) {
          const predPaths = hopFlattenPaths(hops[j]!);
          const parent = path.slice(0, -1);
          if (
            predPaths.some(pp => pathsEqual(pp, parent)) &&
            !predPaths.some(pp => pathsEqual(pp, path))
          ) {
            n++;
          }
        }
        return n;
      };
      outer5a: for (const i of stuckCycle) {
        for (const j of preds[i]!) {
          if (sameScc(i, j) && !isKeyParentEdge(i, j)) {
            markDrop(i, j);
            removed = true;
            break outer5a;
          }
        }
      }
      /**
       * True when another stuck hop has exactly one flatten path that this hop
       * also fetches. Dropping key-parents from the multi-path peer lets it
       * race and clobber the single-path leaf (f112 vs f79 at n0.n4.n3 → f4).
       */
      const sharesPathWithSinglePathHop = (i: number): boolean => {
        const paths = hopFlattenPaths(hops[i]!);
        if (paths.length < 2) {
          return false;
        }
        for (const s of stuckCycle) {
          if (s === i) {
            continue;
          }
          const sp = hopFlattenPaths(hops[s]!);
          if (sp.length !== 1) {
            continue;
          }
          const only = sp[0]!;
          if (paths.some(p => pathsEqual(p, only))) {
            return true;
          }
        }
        return false;
      };
      // Never drop a key-parent wait onto a single-path pred (f79 at
      // n0.n4.n3). Child multi-path hops (f114 at n0.n4.n3.n2) must keep that
      // gate or they race and strand nested leaves (f4).
      const predIsSinglePath = (j: number): boolean => hopFlattenPaths(hops[j]!).length === 1;
      if (!removed) {
        outer5b: for (const i of stuckCycle) {
          if (hopFlattenPaths(hops[i]!).length < 2 || sharesPathWithSinglePathHop(i)) {
            continue;
          }
          for (const j of preds[i]!) {
            if (!sameScc(i, j) || !isKeyParentEdge(i, j) || predIsSinglePath(j)) {
              continue;
            }
            // markDrop removes the wait for every flatten path of i — only drop
            // when every path that depended on j still has another producer.
            const consumerPaths = hopFlattenPaths(hops[i]!);
            const predPaths = hopFlattenPaths(hops[j]!);
            let safeToDrop = true;
            let touched = false;
            for (const cp of consumerPaths) {
              if (cp.length < 1) continue;
              const parent = cp.slice(0, -1);
              const jSuppliesParent = predPaths.some(pp => pathsEqual(pp, parent));
              if (!jSuppliesParent || predPaths.some(pp => pathsEqual(pp, cp))) {
                continue;
              }
              touched = true;
              if (keyParentCount(i, cp) <= 1) {
                safeToDrop = false;
                break;
              }
            }
            if (touched && safeToDrop) {
              markDrop(i, j);
              removed = true;
              break outer5b;
            }
          }
        }
      }
      // 5c) Cycle of key-parents only. Prefer multi-path consumers that do NOT
      // share a flatten path with a single-path leaf gate, and never drop a
      // wait onto a single-path pred (f114→f79).
      if (!removed) {
        const consider = (requireNoSinglePathShare: boolean): boolean => {
          let bestI = -1;
          let bestJ = -1;
          let bestPaths = -1;
          let bestDepth = Infinity;
          for (const i of stuckCycle) {
            const pathCount = hopFlattenPaths(hops[i]!).length;
            if (pathCount < 2) {
              continue;
            }
            if (requireNoSinglePathShare && sharesPathWithSinglePathHop(i)) {
              continue;
            }
            for (const j of preds[i]!) {
              if (!sameScc(i, j) || !isKeyParentEdge(i, j) || predIsSinglePath(j)) {
                continue;
              }
              // Same safety as outer5b: every path that used j must keep another producer.
              const consumerPaths = hopFlattenPaths(hops[i]!);
              const predPaths = hopFlattenPaths(hops[j]!);
              let safeToDrop = true;
              let touched = false;
              for (const cp of consumerPaths) {
                if (cp.length < 1) continue;
                const parent = cp.slice(0, -1);
                const jSuppliesParent = predPaths.some(pp => pathsEqual(pp, parent));
                if (!jSuppliesParent || predPaths.some(pp => pathsEqual(pp, cp))) {
                  continue;
                }
                touched = true;
                if (keyParentCount(i, cp) <= 1) {
                  safeToDrop = false;
                  break;
                }
              }
              if (!touched || !safeToDrop) {
                continue;
              }
              const depth = maxPathLen(i);
              const better =
                pathCount > bestPaths ||
                (pathCount === bestPaths &&
                  (depth < bestDepth || (depth === bestDepth && i > bestI)));
              if (better) {
                bestPaths = pathCount;
                bestDepth = depth;
                bestI = i;
                bestJ = j;
              }
            }
          }
          if (bestI >= 0) {
            markDrop(bestI, bestJ);
            return true;
          }
          return false;
        };
        removed = consider(true) || consider(false);
      }
    }
    if (!removed) {
      // 6) Still stuck after sole-producer-safe passes: drop one reverse edge
      // even if mutual key-parent. Leaving the cycle overflows scheduling
      // (many-plans). Prefer reverse parent→child waits so consumer→producer
      // key edges remain whenever a reverse edge exists.
      outer6: for (const i of stuckCycle) {
        for (const j of preds[i]!) {
          if (sameScc(i, j) && isKeyParentEdge(j, i)) {
            markDrop(i, j);
            removed = true;
            break outer6;
          }
        }
      }
    }
    if (!removed) {
      break;
    }
  }

  if (!dropForHop.size) {
    return root;
  }

  const rewrite = (node: StitchPlanNode): StitchPlanNode => {
    if (node.kind === 'Fetch' || node.kind === 'BatchFetch' || node.kind === 'Island') {
      const idx = hops.indexOf(node as (typeof hops)[number]);
      const removePreds = idx >= 0 ? dropForHop.get(idx) : undefined;
      let next: StitchPlanNode = node;
      if (removePreds?.size && node.dependsOn?.length) {
        const filtered = node.dependsOn.filter(d => {
          const j = idOwner.get(d);
          return j == null || !removePreds.has(j);
        });
        if (filtered.length !== node.dependsOn.length) {
          next = { ...node, dependsOn: filtered };
        }
      }
      if (
        (next.kind === 'Island' || next.kind === 'Fetch' || next.kind === 'BatchFetch') &&
        next.continue
      ) {
        return { ...next, continue: rewrite(next.continue) };
      }
      return next;
    }
    if (node.kind === 'Subscription') {
      return node.continue ? { ...node, continue: rewrite(node.continue) } : node;
    }
    if (node.kind === 'Condition') {
      return {
        ...node,
        ifClause: node.ifClause ? rewrite(node.ifClause) : undefined,
        elseClause: node.elseClause ? rewrite(node.elseClause) : undefined,
      };
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { kind: node.kind, nodes: node.nodes.map(rewrite) };
    }
    return node;
  };
  return rewrite(root);
}

/**
 * Attach schedule metadata from a fold group onto the collapsed hop so
 * dependents still see every original completesId.
 */
function withFoldScheduleMeta(
  collapsed: StitchPlanNode,
  group: FoldableEntityHop[],
): StitchPlanNode {
  const completesIds = [...new Set(group.flatMap(hopCompletesIdList))];
  const dependsOn = new Set<string>();
  for (const h of group) {
    for (const d of h.dependsOn ?? []) {
      dependsOn.add(d);
    }
  }
  for (const id of completesIds) {
    dependsOn.delete(id);
  }
  const depList = [...dependsOn];
  if (collapsed.kind === 'Fetch') {
    return {
      ...collapsed,
      id: completesIds[0] ?? collapsed.id,
      completesIds: completesIds.length ? completesIds : collapsed.completesIds,
      dependsOn: depList.length ? depList : collapsed.dependsOn,
    };
  }
  if (collapsed.kind === 'BatchFetch') {
    return {
      ...collapsed,
      id: completesIds[0] ?? collapsed.id,
      completesIds: completesIds.length ? completesIds : collapsed.completesIds,
      dependsOn: depList.length ? depList : collapsed.dependsOn,
    };
  }
  if (collapsed.kind === 'Parallel') {
    // Late fold may return Parallel(ordinary BatchFetch, contextual Fetches).
    // Each child must keep its own completion IDs: never assign the full group
    // union to the first child when siblings already own distinct IDs.
    return {
      kind: 'Parallel',
      nodes: collapsed.nodes.map((child, i) => {
        if (child.kind !== 'Fetch' && child.kind !== 'BatchFetch') {
          return child;
        }
        const ownCompletes = hopCompletesIdList(child);
        const childCompletes = ownCompletes.length
          ? ownCompletes
          : collapsed.nodes.length === 1 && completesIds.length
            ? completesIds
            : undefined;
        return {
          ...child,
          id:
            child.id ??
            ownCompletes[0] ??
            (collapsed.nodes.length === 1 ? completesIds[0] : undefined),
          completesIds: childCompletes?.length ? childCompletes : child.completesIds,
          dependsOn: i === 0 && depList.length ? depList : child.dependsOn,
        };
      }),
    };
  }
  return collapsed;
}

/**
 * Inside each Parallel, collapse same-subschema entity Fetches:
 * - same type -> multi-path / selection union when safe
 * - overlapping abstract/concrete (Product||Book) -> covering Fetch when
 *   possibles nest; else BatchFetch (including same root)
 * - disjoint concretes (Book||Magazine) -> BatchFetch
 */
function groupParallelBatchFetches(
  node: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx?: PlanCtx,
): StitchPlanNode {
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return node.continue
      ? {
          ...node,
          continue: groupParallelBatchFetches(node.continue, stitchingInfo, planCtx),
        }
      : node;
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause
        ? groupParallelBatchFetches(node.ifClause, stitchingInfo, planCtx)
        : undefined,
      elseClause: node.elseClause
        ? groupParallelBatchFetches(node.elseClause, stitchingInfo, planCtx)
        : undefined,
    };
  }
  if (node.kind === 'Sequence') {
    const mapped = node.nodes.map(c => groupParallelBatchFetches(c, stitchingInfo, planCtx));
    // Consecutive independent entity Fetches can BatchFetch. Stop the run when
    // a hop depends on an earlier hop in the run (requires-with-argument:
    // D.comments → C.authorId → D.author must stay sequenced).
    const out: StitchPlanNode[] = [];
    let i = 0;
    while (i < mapped.length) {
      if (!isEntityFetchHop(mapped[i]!)) {
        out.push(mapped[i]!);
        i++;
        continue;
      }
      const run: EntityFetchHop[] = [];
      while (i < mapped.length) {
        const hop = mapped[i]!;
        if (!isEntityFetchHop(hop)) {
          break;
        }
        const blocked = run.some(
          earlier =>
            fetchDependsOn(stitchingInfo, hop, earlier, undefined, planCtx) ||
            fetchDependsOn(stitchingInfo, earlier, hop, undefined, planCtx),
        );
        if (blocked) {
          break;
        }
        run.push(hop);
        i++;
      }
      if (run.length < 2) {
        out.push(...run);
      } else {
        out.push(
          groupParallelBatchFetches({ kind: 'Parallel', nodes: run }, stitchingInfo, planCtx),
        );
      }
    }
    return out.length === 1 ? out[0]! : { kind: 'Sequence', nodes: out };
  }
  if (node.kind !== 'Parallel') {
    return node;
  }
  const children = node.nodes.map(c => groupParallelBatchFetches(c, stitchingInfo, planCtx));
  const entityFetches = children.filter(isEntityFetchHop);
  if (entityFetches.length < 2) {
    return { kind: 'Parallel', nodes: children };
  }

  const subKey = makeSubschemaKeyFn();
  const bySub = new Map<string, EntityFetchHop[]>();
  for (const f of entityFetches) {
    const key = subKey(f.subschema);
    let list = bySub.get(key);
    if (!list) {
      list = [];
      bySub.set(key, list);
    }
    list.push(f);
  }

  const consumed = new Set<StitchPlanNode>();
  const next: StitchPlanNode[] = [];

  for (const child of children) {
    if (consumed.has(child)) {
      continue;
    }
    if (!isEntityFetchHop(child)) {
      next.push(child);
      continue;
    }
    const group = bySub.get(subKey(child.subschema));
    if (!group || group.length < 2) {
      next.push(child);
      continue;
    }
    if (group[0] !== child) {
      // Emitted when we visited group[0].
      continue;
    }
    for (const g of group) {
      consumed.add(g);
    }
    next.push(collapseSameSubschemaEntityFetches(stitchingInfo, group));
  }
  return next.length === 1 ? next[0]! : { kind: 'Parallel', nodes: next };
}

/** True when every entity type in the group shares one merge field + arg. */
function groupCanTrueBatchHttp(group: FoldableEntityHop[]): boolean {
  const expanded = group.flatMap(expandFoldableToEntityFetches);
  if (!expanded.length) {
    return false;
  }
  const entries = expanded.map(f => getBatchedMergeEntry(f.subschema, f.entityTypeName));
  const first = entries[0];
  if (first == null) {
    return false;
  }
  const argName = inferMergeArgName(first.argsFromKeys);
  if (argName == null) {
    return false;
  }
  return entries.every(
    e =>
      e != null && e.fieldName === first.fieldName && inferMergeArgName(e.argsFromKeys) === argName,
  );
}

function earliestHopWave(hop: { dependsOn?: string[] }, waveById: Map<string, number>): number {
  const deps = hop.dependsOn ?? [];
  if (!deps.length) {
    return 0;
  }
  let w = 0;
  for (const d of deps) {
    w = Math.max(w, (waveById.get(d) ?? 0) + 1);
  }
  return w;
}

function buildCompletesWaveMap(root: StitchPlanNode): {
  waves: Map<string, number>;
  cyclic: boolean;
} {
  const hops: Array<
    | Extract<StitchPlanNode, { kind: 'Fetch' }>
    | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
    | Extract<StitchPlanNode, { kind: 'Island' }>
  > = [];
  collectExecutableHops(root, hops, {});
  const byId = new Map<string, (typeof hops)[number]>();
  for (const h of hops) {
    for (const id of h.completesIds?.length ? h.completesIds : h.id ? [h.id] : []) {
      byId.set(id, h);
    }
  }
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  let cyclic = false;
  const waveOf = (id: string): number => {
    if (memo.has(id)) {
      return memo.get(id)!;
    }
    if (visiting.has(id)) {
      cyclic = true;
      return 0;
    }
    visiting.add(id);
    const h = byId.get(id);
    let w = 0;
    if (h) {
      for (const d of h.dependsOn ?? []) {
        w = Math.max(w, waveOf(d) + 1);
      }
    }
    visiting.delete(id);
    memo.set(id, w);
    return w;
  };
  for (const id of byId.keys()) {
    waveOf(id);
  }
  return { waves: memo, cyclic };
}

function countFoldableEntityHops(root: StitchPlanNode): number {
  const hops: Array<
    | Extract<StitchPlanNode, { kind: 'Fetch' }>
    | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
    | Extract<StitchPlanNode, { kind: 'Island' }>
  > = [];
  collectExecutableHops(root, hops, {});
  return hops.filter(isFoldableEntityHop).length;
}

/**
 * True when unioning `group`'s dependsOn would create a cycle through a hop
 * outside the group (outside wait → … → group member). Folding would then
 * rely on stripDependsOnCycles to drop a wait and risk missing inputs.
 *
 * Walk every executable hop (entity Fetch / BatchFetch / Island / root Fetch):
 * Island wait + continue-plan fetch can still close a cycle even when neither
 * endpoint is a foldable entity hop.
 */
function foldGroupWouldCreateDependsOnCycle(
  group: FoldableEntityHop[],
  hopByCompletesId: Map<string, ExecutableHop>,
): boolean {
  const groupIds = new Set(group.flatMap(hopCompletesIdList));
  const outsideDeps = new Set<string>();
  for (const h of group) {
    for (const d of h.dependsOn ?? []) {
      if (!groupIds.has(d)) {
        outsideDeps.add(d);
      }
    }
  }
  if (!outsideDeps.size) {
    return false;
  }
  const seen = new Set<string>();
  const stack = [...outsideDeps];
  while (stack.length) {
    const id = stack.pop()!;
    if (groupIds.has(id)) {
      return true;
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const hop = hopByCompletesId.get(id);
    if (!hop) {
      continue;
    }
    for (const d of hop.dependsOn ?? []) {
      stack.push(d);
    }
  }
  return false;
}

/**
 * Fold foldable entity hops using `groupKey`. When `requireTrueBatchHttp` is
 * set, skip groups that cannot share one merge-field HTTP (avoids waiting on
 * a unioned dependsOn only to fall back to parallel Fetches).
 */
function foldEntityHopsByKey(
  root: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  groupKey: (hop: FoldableEntityHop) => string,
  opts: { requireTrueBatchHttp?: boolean } = {},
): StitchPlanNode {
  const allHops: Array<
    | Extract<StitchPlanNode, { kind: 'Fetch' }>
    | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
    | Extract<StitchPlanNode, { kind: 'Island' }>
  > = [];
  collectExecutableHops(root, allHops, {});
  const foldable = allHops.filter(isFoldableEntityHop);
  if (foldable.length < 2) {
    return root;
  }

  const groups = new Map<string, FoldableEntityHop[]>();
  for (const hop of foldable) {
    const key = groupKey(hop);
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(hop);
  }

  // completesId → hop for transitive wait walks outside a fold group.
  // Index every executable hop so Island / root Fetch waits stay reachable.
  const hopByCompletesId = new Map<string, ExecutableHop>();
  for (const hop of allHops) {
    for (const id of hopCompletesIdList(hop)) {
      hopByCompletesId.set(id, hop);
    }
  }

  const replacement = new Map<StitchPlanNode, StitchPlanNode>();
  const skip = new Set<StitchPlanNode>();
  for (const group of groups.values()) {
    if (group.length < 2) {
      continue;
    }
    if (opts.requireTrueBatchHttp && !groupCanTrueBatchHttp(group)) {
      continue;
    }
    // Reject groups whose combined waits reach a group member through an
    // outside hop — merging would create a cycle that stripDependsOnCycles
    // would later sever (missing inputs). Same spirit as groupParallelBatchFetches.
    if (foldGroupWouldCreateDependsOnCycle(group, hopByCompletesId)) {
      continue;
    }
    const expanded = group.flatMap(expandFoldableToEntityFetches);
    const collapsed = withFoldScheduleMeta(
      collapseSameSubschemaEntityFetches(stitchingInfo, expanded),
      group,
    );
    if (collapsed === group[0] && group.length === 1) {
      continue;
    }
    replacement.set(group[0]!, collapsed);
    for (let i = 1; i < group.length; i++) {
      skip.add(group[i]!);
    }
  }
  if (!replacement.size) {
    return root;
  }

  const rewrite = (node: StitchPlanNode): StitchPlanNode | null => {
    if (skip.has(node)) {
      return null;
    }
    const rep = replacement.get(node);
    if (rep) {
      return rep;
    }
    if (
      node.kind === 'Island' ||
      node.kind === 'Subscription' ||
      (node.kind === 'Fetch' && node.continue) ||
      (node.kind === 'BatchFetch' && node.continue)
    ) {
      const cont = node.continue ? rewrite(node.continue) : undefined;
      return cont === node.continue ? node : { ...node, continue: cont ?? undefined };
    }
    if (node.kind === 'Condition') {
      const ifClause = node.ifClause ? rewrite(node.ifClause) : undefined;
      const elseClause = node.elseClause ? rewrite(node.elseClause) : undefined;
      return {
        ...node,
        ifClause: ifClause ?? undefined,
        elseClause: elseClause ?? undefined,
      };
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      const nodes: StitchPlanNode[] = [];
      let changed = false;
      for (const c of node.nodes) {
        const next = rewrite(c);
        if (next == null) {
          changed = true;
          continue;
        }
        if (next !== c) {
          changed = true;
        }
        nodes.push(next);
      }
      if (!changed) {
        return node;
      }
      if (nodes.length === 0) {
        return null;
      }
      if (nodes.length === 1) {
        return nodes[0]!;
      }
      return { kind: node.kind, nodes };
    }
    return node;
  };

  return rewrite(root) ?? root;
}

/**
 * After dependsOn + entity-reuse annotation:
 * 1. Always fold hops that share the **exact same dependsOn** + subgraph
 *    (safe ready-set; no continuous-dispatch delay).
 * 2. When many entity hops remain (planning-large), also fold by earliest
 *    ready **wave** + subgraph. Gated so small plans like federation-example
 *    keep exact-deps-only scheduling. Wave groups must be able to share one
 *    merge-field HTTP.
 * 3. Cross-wave Fetch sink: leaf-only type unions for non-self-recursive
 *    entities (Brand/BundleProduct), plus identical nested-path-safe
 *    selections (entityBatchKey). Skips self-recursive types (many-plans Node).
 */
function foldSameWaveSubgraphFetches(
  root: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  planCtx: PlanCtx,
): StitchPlanNode {
  const subKey = makeSubschemaKeyFn();
  const depsKey = (hop: FoldableEntityHop): string => [...(hop.dependsOn ?? [])].sort().join('\0');

  // Pass 1: exact ready-set (never delays independent chains).
  const next = foldEntityHopsByKey(
    root,
    stitchingInfo,
    hop => `${depsKey(hop)}::${subKey(hop.subschema)}`,
  );

  // Pass 2: aggressive wave fold on large plans. Skip when dependsOn is already
  // cyclic — waveOf parks cycle members at 0 and BatchFetch densifies SCCs;
  // stripDependsOnCycles then cuts path edges (many-plans nulls). planning-large
  // stays non-cyclic so it still gets earliest-wave coalesce.
  if (countFoldableEntityHops(next) < AGGRESSIVE_WAVE_FOLD_MIN_ENTITY_HOPS) {
    return next;
  }
  const { waves: waveById, cyclic } = buildCompletesWaveMap(next);
  if (cyclic) {
    return next;
  }
  const waved = foldEntityHopsByKey(
    next,
    stitchingInfo,
    hop => `${earliestHopWave(hop, waveById)}::${subKey(hop.subschema)}`,
    { requireTrueBatchHttp: true },
  );

  // Pass 3: cross-wave sink for Fetch hops.
  // - Identical selections (entityBatchKey) when nested-path-safe.
  // - Leaf-only type unions (entityTypeKey) when the entity is not
  //   self-recursive (Brand/BundleProduct yes; many-plans Node no).
  // foldEntityHopsByKey refuses groups whose unioned dependsOn would cycle
  // through an outside hop (foldGroupWouldCreateDependsOnCycle).
  return foldEntityHopsByKey(waved, stitchingInfo, hop => {
    if (hop.kind === 'Fetch') {
      const tk = entityTypeKey(hop);
      const schema = planCtx.schema;
      // Prefer type-union for leaf-only non-recursive entities so differing
      // field sets (Brand±country) still share one hop. Do this before
      // entityBatchKey, which would isolate each selection into its own group.
      if (
        tk &&
        selectionIsLeafOnly(hop.selectionSet) &&
        schema &&
        hop.entityTypeName &&
        !entityTypeIsSelfRecursive(hop.entityTypeName, schema, stitchingInfo) &&
        !selectionHasSkipInclude(hop.selectionSet)
      ) {
        return `sinktypeleaf:${tk}`;
      }
      const bk = entityBatchKey(hop);
      if (bk && selectionSafeForNestedPathMerge(hop, stitchingInfo, planCtx)) {
        return `sink:${bk}`;
      }
    }
    return `keep:${depsKey(hop)}::${subKey(hop.subschema)}::${hop.id ?? ''}`;
  });
}

/**
 * Field response-key → nested selection (null = leaf). Inline fragments are
 * flattened into the map (union). Fragment spreads → null (unprovable).
 */
function collectFieldTrees(ss: SelectionSetNode): Map<string, SelectionSetNode | null> | null {
  const m = new Map<string, SelectionSetNode | null>();
  for (const sel of ss.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      const key = sel.alias?.value ?? sel.name.value;
      const nested = sel.selectionSet ?? null;
      const prior = m.get(key);
      if (nested != null && prior != null) {
        m.set(key, unionSelectionSets(prior, nested));
      } else if (nested != null && (prior === undefined || prior === null)) {
        m.set(key, nested);
      } else if (!m.has(key)) {
        m.set(key, nested);
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      const inner = collectFieldTrees(sel.selectionSet);
      if (!inner) {
        return null;
      }
      for (const [k, v] of inner) {
        const prior = m.get(k);
        if (v != null && prior != null) {
          m.set(k, unionSelectionSets(prior, v));
        } else if (v != null && (prior === undefined || prior === null)) {
          m.set(k, v);
        } else if (!m.has(k)) {
          m.set(k, v);
        }
      }
    } else {
      return null;
    }
  }
  return m;
}

/**
 * True when `source` selection covers every field (incl. nested trees) that
 * `needed` asks for. Inline fragments on `needed` are treated as always-needed
 * (plan-time; no runtime typename).
 */
function selectionCovers(source: SelectionSetNode, needed: SelectionSetNode): boolean {
  const have = collectFieldTrees(source);
  if (!have) {
    return false;
  }
  for (const sel of needed.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      const key = sel.alias?.value ?? sel.name.value;
      if (!have.has(key)) {
        return false;
      }
      if (sel.selectionSet) {
        const srcNested = have.get(key);
        if (!srcNested) {
          return false;
        }
        if (!selectionCovers(srcNested, sel.selectionSet)) {
          return false;
        }
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (!selectionCovers(source, sel.selectionSet)) {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

/**
 * Annotate entity hops that can copy fields from an earlier hop they already
 * wait on (same entity type, covering selection — nested trees included).
 * Always on for queries. Adds a same-subgraph wait when a covering predecessor
 * would otherwise race the copy.
 */
function annotateEntityReuse(root: StitchPlanNode): StitchPlanNode {
  const hops: Array<
    | Extract<StitchPlanNode, { kind: 'Fetch' }>
    | Extract<StitchPlanNode, { kind: 'BatchFetch' }>
    | Extract<StitchPlanNode, { kind: 'Island' }>
  > = [];
  collectExecutableHops(root, hops, {});
  const byId = new Map<string, (typeof hops)[number]>();
  for (const h of hops) {
    for (const id of h.completesIds?.length ? h.completesIds : h.id ? [h.id] : []) {
      byId.set(id, h);
    }
  }

  const coveringSources = (hop: Extract<StitchPlanNode, { kind: 'Fetch' }>): string[] => {
    if (!hop.entityTypeName || hop.rootField) {
      return [];
    }
    const needed = hop.selectionSet;
    const selfIds = new Set(hop.completesIds?.length ? hop.completesIds : hop.id ? [hop.id] : []);
    const seen = new Set<string>();
    const out: string[] = [];
    const stack = [...(hop.dependsOn ?? [])];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id) || selfIds.has(id)) continue;
      seen.add(id);
      const src = byId.get(id);
      if (!src || src === hop) continue;
      for (const d of src.dependsOn ?? []) {
        if (!selfIds.has(d)) {
          stack.push(d);
        }
      }
      if (src.kind === 'Fetch' && src.entityTypeName === hop.entityTypeName) {
        if (selectionCovers(src.selectionSet, needed)) {
          const srcId = src.id ?? id;
          if (!selfIds.has(srcId)) {
            out.push(srcId);
          }
        }
      } else if (src.kind === 'Fetch' && src.rootField) {
        // Root may embed entity fields under flatten path - leaf cover only
        // when root selectionSet matches entity type fields directly.
        if (src.selectionSet && selectionCovers(src.selectionSet, needed)) {
          const srcId = src.id ?? id;
          if (!selfIds.has(srcId)) {
            out.push(srcId);
          }
        }
      } else if (src.kind === 'BatchFetch') {
        // resolveToBatch selectionSet is the remote return type, not parent
        // entity fields — do not treat it as a reuse source.
        if (src.resolveToBatch) {
          continue;
        }
        for (const a of src.aliases) {
          if (a.entityTypeName === hop.entityTypeName && selectionCovers(a.selectionSet, needed)) {
            const srcId = src.id ?? id;
            if (!selfIds.has(srcId)) {
              out.push(srcId);
            }
            break;
          }
        }
      }
    }
    return out;
  };

  const rewrite = (node: StitchPlanNode): StitchPlanNode => {
    if (node.kind === 'Fetch' && node.entityTypeName && !node.rootField) {
      const reuseFrom = coveringSources(node);
      if (!reuseFrom.length) {
        return node;
      }
      const selfIds = new Set(
        node.completesIds?.length ? node.completesIds : node.id ? [node.id] : [],
      );
      const deps = new Set(node.dependsOn ?? []);
      for (const id of reuseFrom) {
        if (!selfIds.has(id)) {
          deps.add(id);
        }
      }
      return {
        ...node,
        reuseFrom: reuseFrom.filter(id => !selfIds.has(id)),
        dependsOn: [...deps].filter(id => !selfIds.has(id)),
      };
    }
    if (node.kind === 'BatchFetch') {
      return node.continue ? { ...node, continue: rewrite(node.continue) } : node;
    }
    if (
      node.kind === 'Island' ||
      node.kind === 'Subscription' ||
      (node.kind === 'Fetch' && node.continue)
    ) {
      return {
        ...node,
        continue: node.continue ? rewrite(node.continue) : undefined,
      };
    }
    if (node.kind === 'Condition') {
      return {
        ...node,
        ifClause: node.ifClause ? rewrite(node.ifClause) : undefined,
        elseClause: node.elseClause ? rewrite(node.elseClause) : undefined,
      };
    }
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { kind: node.kind, nodes: node.nodes.map(rewrite) };
    }
    return node;
  };
  return rewrite(root);
}

/**
 * Attach id/dependsOn for dataflow execute from `fetchDependsOn` (path /
 * @requires / keys). Final plans flatten Sequence/Parallel afterward.
 *
 * `serializeSequences`: mutations - later Sequence siblings wait on every hop
 * completed by earlier siblings (document order / shared subgraph state).
 * Islands always gate their `continue` subgraph.
 */
function annotateFetchDeps(
  root: StitchPlanNode,
  stitchingInfo: StitchingInfo,
  opts: {
    serializeSequences?: boolean;
    fragments?: Record<string, FragmentDefinitionNode>;
    planCtx?: PlanCtx;
  } = {},
): StitchPlanNode {
  const fetches: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> = [];
  collectExecutableFetches(root, fetches);
  if (!fetches.length) {
    // Still annotate Islands when the plan is Island-only.
    return assignDepsOnly(root, new Map(), {
      serializeSequences: opts.serializeSequences === true,
    });
  }
  const ids = fetches.map((_, i) => `f${i}`);
  const depIds: string[][] = fetches.map(() => []);
  const fragments = opts.fragments ?? opts.planCtx?.fragments;
  for (let i = 0; i < fetches.length; i++) {
    for (let j = 0; j < fetches.length; j++) {
      if (i === j) {
        continue;
      }
      if (fetchDependsOn(stitchingInfo, fetches[i]!, fetches[j]!, fragments, opts.planCtx)) {
        depIds[i]!.push(ids[j]!);
      }
    }
  }

  const fetchDepMap = new Map<number, { id: string; dependsOn: string[] }>();
  for (let i = 0; i < fetches.length; i++) {
    fetchDepMap.set(i, { id: ids[i]!, dependsOn: [...new Set(depIds[i]!)] });
  }
  return assignDepsOnly(root, fetchDepMap, {
    serializeSequences: opts.serializeSequences === true,
  });
}

function assignDepsOnly(
  root: StitchPlanNode,
  fetchDepMap: Map<number, { id: string; dependsOn: string[] }>,
  opts: { serializeSequences: boolean },
): StitchPlanNode {
  // First pass: materialize Fetch nodes with ids so Islands can depend on
  // path-producing hops (nested Island under books[] waits for books Fetch).
  type AnnotatedFetch = Extract<StitchPlanNode, { kind: 'Fetch' }> & {
    id: string;
  };
  const annotatedFetches: AnnotatedFetch[] = [];
  const annotatedIslands: Array<{ id: string; paths: PathSegment[][] }> = [];
  let counter = 0;
  let islandSeq = 0;

  const pathProducersFor = (paths: PathSegment[][] | undefined): string[] => {
    if (!paths?.length) {
      return [];
    }
    const ids: string[] = [];
    for (const fetch of annotatedFetches) {
      const fps = fetchFlattenPaths(fetch);
      for (const islandPath of paths) {
        for (const fp of fps) {
          // Fetch produces the Island parent when its path is a prefix of
          // (or equal to) the Island flatten path.
          if (pathIsPrefix(fp, islandPath) || pathsEqual(fp, islandPath)) {
            ids.push(fetch.id);
          }
        }
        // Root Fetch with response key matching Island path head.
        if (fetch.rootField) {
          const rk = fetch.rootField.alias?.value ?? fetch.rootField.name.value;
          if (islandPath[0] === rk) {
            ids.push(fetch.id);
          }
        }
      }
    }
    for (const island of annotatedIslands) {
      for (const islandPath of paths) {
        for (const wp of island.paths) {
          if (pathIsPrefix(wp, islandPath) || pathsEqual(wp, islandPath)) {
            ids.push(island.id);
          }
        }
      }
    }
    return [...new Set(ids)];
  };

  const assign = (node: StitchPlanNode, islandBarrier: string[]): StitchPlanNode => {
    if (node.kind === 'Fetch') {
      const meta = fetchDepMap.get(counter) ?? {
        id: `f${counter}`,
        dependsOn: [] as string[],
      };
      counter++;
      const annotated = {
        ...node,
        id: meta.id,
        dependsOn: [...new Set([...meta.dependsOn, ...islandBarrier])],
        completesIds: [meta.id],
        continue: node.continue ? assign(node.continue, [...islandBarrier, meta.id]) : undefined,
      };
      annotatedFetches.push(annotated as AnnotatedFetch);
      return annotated;
    }
    if (node.kind === 'BatchFetch') {
      const completesIds: string[] = [];
      const dependsOn = new Set<string>(islandBarrier);
      for (let aliasIndex = 0; aliasIndex < node.aliases.length; aliasIndex++) {
        const meta = fetchDepMap.get(counter) ?? {
          id: `f${counter}`,
          dependsOn: [] as string[],
        };
        completesIds.push(meta.id);
        for (const d of meta.dependsOn) {
          dependsOn.add(d);
        }
        counter++;
      }
      // resolveToBatch only: wait for parent-producing Fetches (Book.author
      // waits for books) and for descendant producers of keyField / `{root.*}`
      // paths (books waits for books.account when keyField is account.num).
      // Skip for entity-merge BatchFetch; path producers there inflate hops.
      if (node.resolveToBatch) {
        const batch = node.resolveToBatch;
        const inputSuffixes = resolveToBatchInputPathSuffixes(batch);
        for (const base of node.aliases.flatMap(a => a.flattenPaths)) {
          for (const id of pathProducersFor([base])) {
            dependsOn.add(id);
          }
          // Empty parent path: root batch key/args come from rootValue, not
          // sibling gateway writes (avoid mutation serialization cycles).
          if (!base.length) {
            continue;
          }
          for (const suffix of inputSuffixes) {
            const full = [...base, ...suffix];
            for (let len = base.length + 1; len <= full.length; len++) {
              for (const id of pathProducersFor([full.slice(0, len)])) {
                dependsOn.add(id);
              }
            }
          }
        }
      }
      for (const id of completesIds) {
        dependsOn.delete(id);
      }
      const batchId = completesIds[0];
      return {
        ...node,
        id: batchId,
        completesIds,
        dependsOn: [...dependsOn],
        continue: node.continue
          ? assign(node.continue, batchId ? [...islandBarrier, batchId] : islandBarrier)
          : undefined,
      };
    }
    if (node.kind === 'Island') {
      const islandId = `is${islandSeq++}`;
      const islandPaths = node.flattenPaths;
      const producers = pathProducersFor(islandPaths);
      const rk = node.fieldNode.alias?.value ?? node.fieldNode.name.value;
      annotatedIslands.push({
        id: islandId,
        paths: islandPaths?.length ? islandPaths.map(fp => [...fp, rk]) : [[rk]],
      });
      return {
        ...node,
        id: islandId,
        dependsOn: [...new Set([...islandBarrier, ...producers])],
        completesIds: [islandId],
        continue: node.continue ? assign(node.continue, [...islandBarrier, islandId]) : undefined,
      };
    }
    if (node.kind === 'Subscription') {
      // Subscribe itself is not a ScheduledHop; annotate continue Fetches only.
      return {
        ...node,
        continue: node.continue ? assign(node.continue, islandBarrier) : undefined,
      };
    }
    if (node.kind === 'Condition') {
      return {
        ...node,
        ifClause: node.ifClause ? assign(node.ifClause, islandBarrier) : undefined,
        elseClause: node.elseClause ? assign(node.elseClause, islandBarrier) : undefined,
      };
    }
    if (node.kind === 'Parallel') {
      return {
        kind: 'Parallel',
        nodes: node.nodes.map(c => assign(c, islandBarrier)),
      };
    }
    if (node.kind === 'Sequence') {
      if (!opts.serializeSequences) {
        return {
          kind: 'Sequence',
          nodes: node.nodes.map(c => assign(c, islandBarrier)),
        };
      }
      // Mutation document order: each sibling waits on prior siblings' hops.
      const next: StitchPlanNode[] = [];
      let barrier = islandBarrier;
      for (const child of node.nodes) {
        const assigned = assign(child, barrier);
        next.push(assigned);
        const completed: string[] = [];
        collectAnnotatedIds(assigned, completed);
        if (completed.length) {
          barrier = [...barrier, ...completed];
        }
      }
      return { kind: 'Sequence', nodes: next };
    }
    return node;
  };
  // Post-pass: index resolveTo BatchFetch/Fetch writes by gateway path and add
  // BatchFetch arg/keyField waits. pathProducersFor above only sees Fetches
  // visited so far (Parallel sibling order), so batch→batch deps need a full scan.
  return wireResolveToBatchArgDeps(assign(root, []));
}

function collectAnnotatedIds(node: StitchPlanNode, out: string[]): void {
  if (node.kind === 'Fetch' || node.kind === 'BatchFetch' || node.kind === 'Island') {
    if (node.completesIds?.length) {
      out.push(...node.completesIds);
    } else if (node.id) {
      out.push(node.id);
    }
    if (
      (node.kind === 'Island' || node.kind === 'Fetch' || node.kind === 'BatchFetch') &&
      node.continue
    ) {
      collectAnnotatedIds(node.continue, out);
    }
    return;
  }
  if (node.kind === 'Subscription') {
    if (node.continue) {
      collectAnnotatedIds(node.continue, out);
    }
    return;
  }
  if (node.kind === 'Condition') {
    if (node.ifClause) {
      collectAnnotatedIds(node.ifClause, out);
    }
    if (node.elseClause) {
      collectAnnotatedIds(node.elseClause, out);
    }
    return;
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      collectAnnotatedIds(child, out);
    }
  }
}
