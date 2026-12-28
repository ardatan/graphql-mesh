import { getNamedType, isAbstractType, isInterfaceType, isObjectType, Kind } from 'graphql';
import type {
  FieldNode,
  FragmentDefinitionNode,
  GraphQLObjectType,
  GraphQLSchema,
  SelectionNode,
  SelectionSetNode,
} from 'graphql';
import { leftOverByDelegationPlan } from '@graphql-tools/delegate';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { isLocalField } from '../../localFields.js';
import { neverRunIf } from '../../runIf.js';
import type { PlanDraftNode, StitchRunIf } from '../../types.js';
import { shallowMergedNestedSelections } from '../entityBoundary.js';
import { collectFieldsForConcreteType } from '../filterInject.js';
import { nestedPlanners } from '../nestedPlanners.js';
import { fieldAvailableOnSubschema } from '../ownership.js';
import { fieldFetchableOnSubschema, getProvidedFieldNames } from '../providesAndAvailability.js';
import { planFieldNodesByField } from '../resolveTo/deps.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { runIfForRestampedForeignFetch } from '../selection/gatedWrapMerge.js';
import { mergeFieldNodes, mergeFieldNodesByResponseKey } from '../selection/mergeFieldNodes.js';
import { restampSkipIncludeFromOriginals } from '../selection/mergeKeyInject.js';
import { flattenToFieldNodes } from '../selection/runIfGates.js';
import { ensureTypename, selectionSetOf } from '../selection/setBasics.js';
import { stripSkipIncludeDeep } from '../selection/skipIncludeDeep.js';

export function planMergedTypeFollowUps(
  typeName: string,
  sourceSubschema: Subschema,
  fieldNodes: FieldNode[],
  flattenPath: Array<string | number>,
  planCtx: PlanCtx,
  /** Extra selections (e.g. `... on User { age }` for @interfaceObject). */
  extraSelections: readonly SelectionNode[] = [],
  opts?: {
    /**
     * Skip nested gateway-local nodes here when the caller plans them from
     * original selections (preserving fragment type conditions).
     */
    omitLocalFields?: boolean;
  },
): PlanDraftNode | null {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  const fragments = planCtx.fragments;
  const variableValues = planCtx.planVars;
  const mergedTypeInfo = stitchingInfo.mergedTypes[typeName];
  if (!mergedTypeInfo?.delegationPlanBuilder) {
    return null;
  }
  // Collapse overlapping-fragment FieldNodes (bookings { id } + bookings
  // { customer }) before Islands / entity nodes so selections are not lost when
  // optimizeQueryPlanNode would otherwise keep only the first Island.
  fieldNodes = mergeFieldNodesByResponseKey(fieldNodes);

  // Router omits __typename on concrete entity hops when the gateway already
  // knows the type from representations (e.g. Product inventory). Keep it when
  // the type is abstract or a possible type of a union/interface — otherwise
  // abstract discrimination breaks.
  const entityTypeForTypename = schema.getType(typeName);
  let entityNeedsSubgraphTypename =
    entityTypeForTypename != null && isAbstractType(entityTypeForTypename);
  if (
    !entityNeedsSubgraphTypename &&
    entityTypeForTypename != null &&
    isObjectType(entityTypeForTypename)
  ) {
    for (const t of Object.values(schema.getTypeMap())) {
      if (isAbstractType(t) && schema.isSubType(t, entityTypeForTypename)) {
        entityNeedsSubgraphTypename = true;
        break;
      }
    }
  }
  const withEntityTypename = (ss: ReturnType<typeof selectionSetOf>) =>
    entityNeedsSubgraphTypename ? ensureTypename(ss) : ss;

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
  // A later stage may need fields of an earlier one, so gate below a field only when there is
  // a single stage.
  const singleStage =
    delegationMaps.length === 1 &&
    !leftOverByDelegationPlan.get(delegationMaps)?.unproxiableFieldNodes?.length;
  // A field another one requires is needed under the gates of both.
  const gateOriginals =
    singleStage || !fieldNodes.some(field => field.directives?.length)
      ? fieldNodes
      : [...fieldNodes, ...requiredFieldsWithGates(typeName, fieldNodes, delegationMaps, planCtx)];
  const runIfBelow = singleStage
    ? (field: FieldNode, original: FieldNode, originals: readonly FieldNode[]) =>
        runIfForPartOfField(typeName, field, original, originals, sourceSubschema, planCtx)
    : undefined;
  const stages: PlanDraftNode[] = [];
  for (const delegationMap of delegationMaps) {
    const parallel: PlanDraftNode[] = [];
    for (const [targetSubschema, selectionSet] of delegationMap) {
      // Shallow nested merged/computed selections: a computed `next { value
      // next { id } }` node must not ask the owning subgraph to resolve nested
      // `value` (other subgraph) or nested `next` (needs its own value dep).
      // Those are planned as separate entity nodes by appendNestedForFields.
      const shallowed = shallowMergedNestedSelections(
        selectionSet,
        targetSubschema,
        typeName,
        planCtx,
      );
      // collectSubFields may evaluate @include/@skip and return fields without
      // those directives — re-stamp from the originals so `$a` vs `$b` absorb
      // keys stay distinct after DPB.
      const restamped = restampSkipIncludeFromOriginals(
        shallowed,
        gateOriginals,
        singleStage
          ? (field, original) =>
              restampPartOfField(typeName, field, original, sourceSubschema, planCtx)
          : undefined,
      );
      const entitySelectionSet = withEntityTypename(restamped);
      parallel.push({
        kind: 'Fetch',
        subschema: targetSubschema,
        entityTypeName: typeName,
        selectionSet: entitySelectionSet,
        flattenPaths: [flattenPath],
        // Multi-gate restamp leaves fields ungated — OR originals onto runIf
        // so both-false skips the foreign resolver (not only projection).
        runIf: runIfForRestampedForeignFetch(entitySelectionSet, gateOriginals, runIfBelow),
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
  // Nested object and abstract concrete fan-out (Product -> Book|Toy): track
  // field names. A shallowed first pass may drop computed leaves
  // (`OrderItem.refundableCents`) or keep only `... on Toy { price }`; the later
  // client-field pass must still plan omitted fields without re-planning fields
  // already covered.
  const plannedNestedKeys = new Set<string>();
  const plannedNestedFields = new Map<string, Set<string>>();
  const nestedKey = (nodeType: string, path: Array<string | number>): string =>
    `${nodeType}::${path.join('\0')}`;
  const unplannedNestedFields = (key: string, fields: readonly FieldNode[]): FieldNode[] => {
    const prev = plannedNestedFields.get(key);
    const meaningful = fields.filter(f => f.name.value !== '__typename');
    if (!prev) {
      return meaningful;
    }
    return meaningful.filter(f => !prev.has(f.name.value));
  };
  const markNestedFields = (key: string, fields: readonly FieldNode[]): void => {
    let set = plannedNestedFields.get(key);
    if (!set) {
      set = new Set();
      plannedNestedFields.set(key, set);
    }
    for (const field of fields) {
      if (field.name.value !== '__typename') {
        set.add(field.name.value);
      }
    }
  };
  // Leaf fields a producer node already returns under a nested merged path
  // (same-subgraph `parent { name slug }`, or `@provides` externals such as
  // Review.author.displayName). Later nested planning must not re-fetch them.
  const servedByProducer = new Map<string, Set<string>>();
  const leafFieldsServedByProducer = (
    producedBy: Subschema,
    parentFieldName: string,
    childTypeName: string,
    nested: readonly FieldNode[],
  ): Set<string> => {
    const provided = getProvidedFieldNames(
      stitchingInfo,
      typeName,
      parentFieldName,
      producedBy,
      childTypeName,
      schema,
    );
    const served = new Set<string>();
    for (const f of nested) {
      if (
        f.selectionSet ||
        f.name.value === '__typename' ||
        !fieldFetchableOnSubschema(stitchingInfo, producedBy, childTypeName, f.name.value, provided)
      ) {
        continue;
      }
      // Computed / @requires / @fromContext leaves are stripped from the
      // producer selection by entityBoundary. They are fetchable in principle
      // once a resolvable key exists, but this node did not return them.
      const mergeField = producedBy.merge?.[childTypeName]?.fields?.[f.name.value];
      if (
        mergeField?.computed === true ||
        mergeField?.selectionSet != null ||
        (mergeField?.contextArguments?.length ?? 0) > 0
      ) {
        continue;
      }
      served.add(f.name.value);
    }
    return served;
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
    const isLocal = (field: FieldNode) =>
      isLocalField(stitchingInfo.localFields, typeName, field.name.value);
    for (const fieldNode of joinObjectOccurrences(fields, isLocal)) {
      if (fieldNode.name.value === '__typename') {
        continue;
      }
      // Gateway-local (@resolveTo / additionalResolvers) before entity nodes.
      if (isLocal(fieldNode)) {
        if (!opts?.omitLocalFields) {
          stages.push(
            nestedPlanners.planLocalFieldIsland(typeName, fieldNode, flattenPath, planCtx),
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

      // Nested abstract (Review.product -> Product): fan out Book/Magazine nodes.
      // Unions/interfaces with their own merge entry points (Major @merge): node
      // on the abstract type and pass `... on Member` as extraSelections —
      // concrete-only fan-out fails when members lack targetSubschemas from the
      // stub source (StubMajor) while the union's delegationPlanBuilder nodes.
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
            let childPlan: PlanDraftNode | null = null;
            for (const candidate of sourcesToTry) {
              childPlan = planMergedTypeFollowUps(
                namedReturn.name,
                candidate,
                interfaceFields,
                childPath,
                planCtx,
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

        const nestedFollowUps: PlanDraftNode[] = [];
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
          const toPlan = unplannedNestedFields(key, forConcrete);
          if (!toPlan.length) {
            continue;
          }
          let childPlan: PlanDraftNode | null = null;
          for (const candidate of sourcesToTry) {
            childPlan = planMergedTypeFollowUps(
              concrete.name,
              candidate,
              toPlan,
              childPath,
              planCtx,
              undefined,
              opts,
            );
            if (childPlan) {
              break;
            }
          }
          if (childPlan) {
            markNestedFields(key, toPlan);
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
          const localIslands = nestedPlanners.planLocalFieldIslands(
            childTypeName,
            nestedFieldNodes,
            childPath,
            planCtx,
          );
          for (const island of localIslands) {
            stages.push(island);
          }
        }
        continue;
      }
      const key = nestedKey(childTypeName, childPath);
      const nestedToPlan = unplannedNestedFields(key, nestedFieldNodes);
      if (!nestedToPlan.length) {
        continue;
      }
      // The subgraph that uniquely owns `fieldNode` already returned its nested
      // leaves in its own node (delegation-map target, or the source node in the
      // client-field pass). Shareable parents (many-plans Node.n0) stay planned
      // because their resolving subgraph is a planner choice.
      const producer =
        uniqueOwner[fieldNode.name.value] === (producedBy ?? sourceSubschema)
          ? (producedBy ?? sourceSubschema)
          : undefined;
      if (producer) {
        const served = leafFieldsServedByProducer(
          producer,
          fieldNode.name.value,
          childTypeName,
          nestedToPlan,
        );
        if (served.size) {
          const prev = servedByProducer.get(key);
          if (prev) {
            for (const name of served) {
              prev.add(name);
            }
          } else {
            servedByProducer.set(key, served);
          }
        }
      }
      const alreadyServed = servedByProducer.get(key);
      const remainingNested = alreadyServed
        ? nestedToPlan.filter(f => f.selectionSet || !alreadyServed.has(f.name.value))
        : nestedToPlan;
      if (!remainingNested.some(f => f.name.value !== '__typename')) {
        markNestedFields(key, nestedToPlan);
        continue;
      }
      let childPlan: PlanDraftNode | null = null;
      for (const candidate of sourcesToTry) {
        childPlan = planMergedTypeFollowUps(
          childTypeName,
          candidate,
          remainingNested,
          childPath,
          planCtx,
          undefined,
          opts,
        );
        if (childPlan) {
          break;
        }
      }
      if (childPlan) {
        markNestedFields(key, nestedToPlan);
        stages.push(childPlan);
      }
    }
  };

  // Nested merges for fields fetched in requires-dep stages (e.g. Comment.authorId
  // after Post fetches `_comments: comments { authorId }`) - must run before the
  // leftover client-field node that depends on those keys.
  for (const delegationMap of delegationMaps) {
    const requested = [...delegationMap].map(
      ([target, selectionSet]) =>
        [target, flattenToFieldNodes(selectionSet.selections, fragments)] as const,
    );
    for (const [target, fields] of requested) {
      const shared = new Set(
        requested
          .filter(([other]) => other !== target)
          .flatMap(([, others]) => others.map(field => field.name.value)),
      );
      appendNestedForFields(
        fields.map(field =>
          shared.has(field.name.value) ? partOfField(typeName, field, target, planCtx) : field,
        ),
        target,
      );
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
      const deps = planFieldNodesByField(planCtx)?.[typeName]?.[fieldName];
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
          selectionSet: withEntityTypename(selectionSetOf(fields)),
          flattenPaths: [flattenPath],
        });
      } else if (leftoverByTarget.size > 1) {
        stages.push({
          kind: 'Parallel',
          nodes: leftoverEntries.map(([target, fields]) => ({
            kind: 'Fetch' as const,
            subschema: target,
            entityTypeName: typeName,
            selectionSet: withEntityTypename(selectionSetOf(fields)),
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
      const batchNodes: PlanDraftNode[] = orderedBatches.map(batch => {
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
            selectionSet: withEntityTypename(selectionSetOf(fields)),
            flattenPaths: [flattenPath],
          };
        }
        return {
          kind: 'Parallel' as const,
          nodes: [...byTarget.entries()].map(([target, fields]) => ({
            kind: 'Fetch' as const,
            subschema: target,
            entityTypeName: typeName,
            selectionSet: withEntityTypename(selectionSetOf(fields)),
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

/**
 * One node per object field. `twin @include(if: $a) { depot { zone } } twin { depot { dock } }`
 * selects one object, so what is missing below it has to be planned for both together.
 */
function joinObjectOccurrences(
  fields: readonly FieldNode[],
  isLocal: (field: FieldNode) => boolean,
): readonly FieldNode[] {
  if (fields.length < 2) {
    return fields;
  }
  const byKey = new Map<string, FieldNode>();
  let repeated = false;
  for (const field of fields) {
    const key = field.alias?.value ?? field.name.value;
    const existing = byKey.get(key);
    if (!field.selectionSet || isLocal(field)) {
      continue;
    }
    repeated ||= existing != null;
    byKey.set(key, existing ? { ...mergeFieldNodes(existing, field), directives: [] } : field);
  }
  if (!repeated) {
    return fields;
  }
  const seen = new Set<string>();
  return fields.flatMap(field => {
    if (!field.selectionSet || isLocal(field)) {
      return field;
    }
    const key = field.alias?.value ?? field.name.value;
    if (seen.has(key)) {
      return [];
    }
    seen.add(key);
    return byKey.get(key)!;
  });
}

/**
 * Selected fields that a later stage reads from an earlier one, each with the
 * `@skip`/`@include` of the field that requires it. A required field the client does not
 * select has no gate of its own.
 */
function requiredFieldsWithGates(
  typeName: string,
  fieldNodes: readonly FieldNode[],
  delegationMaps: readonly Map<Subschema, SelectionSetNode>[],
  planCtx: PlanCtx,
): FieldNode[] {
  const later = new Set(
    leftOverByDelegationPlan
      .get(delegationMaps as Map<Subschema, SelectionSetNode>[])
      ?.unproxiableFieldNodes?.map(field => field.name.value),
  );
  for (const delegationMap of delegationMaps.slice(1)) {
    for (const selectionSet of delegationMap.values()) {
      for (const field of flattenToFieldNodes(selectionSet.selections, planCtx.fragments)) {
        later.add(field.name.value);
      }
    }
  }
  const selected = new Set(fieldNodes.map(field => field.alias?.value ?? field.name.value));
  return fieldNodes
    .filter(field => later.has(field.name.value))
    .flatMap(field =>
      (planFieldNodesByField(planCtx)?.[typeName]?.[field.name.value] ?? [])
        .filter(required => selected.has(required.name.value))
        .map(required => ({ ...required, directives: field.directives })),
    );
}

/**
 * The object type of `field` when `sourceSubschema` returns the field itself, so a fetch
 * from another subschema only adds sub-fields to it.
 */
function typeOfFieldInSource(
  parentTypeName: string,
  field: FieldNode,
  sourceSubschema: Subschema,
  planCtx: PlanCtx,
): GraphQLObjectType | undefined {
  const parentType = planCtx.schema.getType(parentTypeName);
  if (
    !field.selectionSet ||
    !isObjectType(parentType) ||
    !fieldAvailableOnSubschema(sourceSubschema, parentTypeName, field.name.value)
  ) {
    return undefined;
  }
  const fieldDef = parentType.getFields()[field.name.value];
  const type = fieldDef && getNamedType(fieldDef.type);
  return isObjectType(type) ? type : undefined;
}

/**
 * The sub-fields of `field` that `subschema` returns. In `depot { dock boss { name } }`,
 * two subschemas can each return a part of `depot`, and only the one with `boss` leads to
 * its `name`.
 */
function partOfField(
  parentTypeName: string,
  field: FieldNode,
  subschema: Subschema,
  planCtx: PlanCtx,
): FieldNode {
  const type = typeOfFieldInSource(parentTypeName, field, subschema, planCtx);
  if (!type || subschema.merge?.[type.name]) {
    return field;
  }
  const selections = flattenToFieldNodes(field.selectionSet!.selections, planCtx.fragments)
    .filter(
      sub =>
        sub.name.value === '__typename' ||
        fieldAvailableOnSubschema(subschema, type.name, sub.name.value) ||
        isLocalField(planCtx.stitchingInfo.localFields, type.name, sub.name.value),
    )
    .map(sub => partOfField(type.name, sub, subschema, planCtx));
  return { ...field, selectionSet: selectionSetOf(selections) };
}

/**
 * When a fetch adds only sub-fields to an object the source already returns, the gates of
 * those sub-fields decide whether it has to run.
 */
function runIfForPartOfField(
  parentTypeName: string,
  field: FieldNode,
  original: FieldNode,
  /** Every occurrence of the field, `original` included. */
  originals: readonly FieldNode[],
  sourceSubschema: Subschema,
  planCtx: PlanCtx,
): StitchRunIf | undefined {
  const type = typeOfFieldInSource(parentTypeName, field, sourceSubschema, planCtx);
  if (!type || !original.selectionSet) {
    return undefined;
  }
  const added = flattenToFieldNodes(field.selectionSet!.selections, planCtx.fragments).filter(
    sub =>
      sub.selectionSet || !fieldAvailableOnSubschema(sourceSubschema, type.name, sub.name.value),
  );
  const subFieldsOf = (node: FieldNode) =>
    flattenToFieldNodes(node.selectionSet?.selections ?? [], planCtx.fragments);
  const own = subFieldsOf(original);
  const selects = (fields: readonly FieldNode[], sub: FieldNode) =>
    fields.some(f => (f.alias?.value ?? f.name.value) === (sub.alias?.value ?? sub.name.value));
  // A sub-field only another occurrence selects is loaded under the gates of that one.
  const others = originals.filter(o => o !== original).flatMap(subFieldsOf);
  const ownAdded = added.filter(sub => selects(own, sub) || !selects(others, sub));
  if (added.length && !ownAdded.length) {
    return neverRunIf();
  }
  return runIfForRestampedForeignFetch(selectionSetOf(ownAdded), own, (sub, originalSub, subs) =>
    runIfForPartOfField(type.name, sub, originalSub, subs, sourceSubschema, planCtx),
  );
}

/**
 * Puts the gates back on the sub-fields such a fetch adds. A sub-field the source has too
 * stays without one, because it can be part of a key.
 */
function restampPartOfField(
  parentTypeName: string,
  field: FieldNode,
  original: FieldNode,
  sourceSubschema: Subschema,
  planCtx: PlanCtx,
): FieldNode {
  const type = typeOfFieldInSource(parentTypeName, field, sourceSubschema, planCtx);
  if (!type || !original.selectionSet) {
    return field;
  }
  const selectionSet = restampSkipIncludeFromOriginals(
    field.selectionSet!,
    flattenToFieldNodes(original.selectionSet.selections, planCtx.fragments).filter(
      sub => !fieldAvailableOnSubschema(sourceSubschema, type.name, sub.name.value),
    ),
  );
  return selectionSet === field.selectionSet ? field : { ...field, selectionSet };
}
