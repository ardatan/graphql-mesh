import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isLeafType,
  isObjectType,
  isUnionType,
  Kind,
} from 'graphql';
import type {
  FieldNode,
  FragmentDefinitionNode,
  GraphQLObjectType,
  GraphQLSchema,
  OperationDefinitionNode,
  SelectionNode,
  SelectionSetNode,
} from 'graphql';
import { handleOverrideByDelegation } from '@graphql-tools/delegate';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import { injectContextBridgesIntoSelections } from '../../contextArguments.js';
import { isLocalField } from '../../localFields.js';
import { decodePubSubPublishKeyAlias } from '../../pubsub/publish/keys.js';
import { EMPTY_FRAGMENTS } from '../../types.js';
import type { StitchPlanNode } from '../../types.js';
import { expandAbstractSelectionsForSubschema } from '../abstract/expand.js';
import { canSpreadOnSubschema, concretesOnSubschema } from '../abstract/expandHelpers.js';
import { partitionSelectionsForSubschema } from '../abstract/partition.js';
import { expandFieldDependencies, mergeKeySelectionsForType } from '../depsExpand.js';
import { selectionSetFromFieldNodes } from '../depsExpandMore.js';
import { planMergedTypeFollowUps } from '../entity/followUps.js';
import { collectFieldsForConcreteType } from '../filterInject.js';
import { injectSelectionsIntoRootFetches, planParentEntityNestedHop } from '../filterInjectMore.js';
import { planContinueAfterSubscription } from '../local/continue.js';
import { isolateSubscriptionResolveToDeps } from '../local/continueHelpers.js';
import { planLocalFieldIsland } from '../local/island.js';
import {
  planLocalFieldIslandsFromSelections,
  planNestedRootTypeIslands,
} from '../local/islands.js';
import {
  fieldAvailableOnSubschema,
  findConcreteImplementerSubschema,
  isInterfaceObjectOwner,
  preferCanonicalRootOwners,
} from '../ownership.js';
import { findOwningSubschemasForRootField } from '../ownershipKeys.js';
import { fieldNamesFromProvidesSelectionSet } from '../provides.js';
import {
  fieldFetchableOnSubschema,
  getNestedProvidesSelectionSet,
  getProvidedFieldNames,
  refinePathCandidates,
} from '../providesAndAvailability.js';
import type { ProvidesOrigin } from '../providesAndAvailability.js';
import {
  ensureResolveToKeyFieldDeps,
  isolateResolveToDepAgainstSelection,
  planFieldNodesByField,
} from '../resolveTo/deps.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { readPubSubTopicConfig } from '../resolveTo/pubsubTopic.js';
import { fieldNodeKey } from '../selection/fieldNodeKey.js';
import { mergeFieldNodes } from '../selection/mergeFieldNodes.js';
import { stripCoveredRemnantField } from '../selection/mergeKeyInject.js';
import { availableSelectionsForConcrete, selectionsUnderFieldName } from '../selection/remnant.js';
import { flattenToFieldNodes } from '../selection/runIfGates.js';
import { ensureTypename, selectionSetOf, TYPENAME_FIELD } from '../selection/setBasics.js';
import { stampSkipIncludeOntoFields } from '../selection/skipIncludeStamp.js';

export function planRootField(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  operation: OperationDefinitionNode,
  fieldNode: FieldNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  planCtx: PlanCtx,
  incompleteReasons: Set<string>,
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
      const continuationReasons = new Set<string>();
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
    incompleteReasons.add(`No subschema owns root field ${fieldName}`);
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
    incompleteReasons.add(`No subschema could satisfy root field ${fieldName}`);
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
        incompleteReasons.add(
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
