import { getNamedType, isAbstractType, isInterfaceType, isObjectType, Kind } from 'graphql';
import type { FieldNode, FragmentDefinitionNode, GraphQLSchema, SelectionNode } from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { isLocalField } from '../../localFields.js';
import { orRunIf, stampRunIf } from '../../runIf.js';
import type { PathSegment, StitchPlanNode } from '../../types.js';
import { planMergedTypeFollowUps } from '../entity/followUps.js';
import { hopCompletesIdList } from '../optimize/foldHelpers.js';
import {
  resolveToBatchSourceSelection,
  resolveToHopSourceSchema,
  resolveToSourceSelection,
} from '../resolveTo/config.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import {
  batchClientWithOccurrenceRunIfGates,
  clientFieldWithOccurrenceRunIfGates,
} from '../selection/gatedMore.js';
import { fieldNodeWithOccurrenceRunIfGates } from '../selection/gatedWrapMerge.js';
import { mergeFieldNodes, mergeFieldNodesByResponseKey } from '../selection/mergeFieldNodes.js';
import { flattenToFieldNodes } from '../selection/runIfGates.js';
import {
  ancestorTypeGuardsCanOverlap,
  ancestorTypeGuardsImpliedBy,
  concreteMatchesParentTypeGuard,
  descendGuardScope,
  narrowGuardScope,
} from '../typeGuards.js';
import type { LocalHopGuardScope } from '../typeGuards.js';
import {
  localFieldHopParentTypeName,
  parentTypeNamesCanShareRuntimeParent,
  preferParentTypeName,
} from './hopMeta.js';
import {
  indexHopsByCompletesId,
  localFieldHopContractKey,
  localFieldHopMergeWouldCreateDependsOnCycle,
  skipIncludeGateFromDirectives,
} from './hopMetaMore.js';
import { planLocalFieldIsland } from './island.js';
import { hopHasAssignedScheduleIds, mergeLocalFieldHopScheduleMeta } from './mergeHopsMeta.js';

/**
 * Cross-schema nested Query/Mutation fields (nestedRootTypes): entity merge has
 * no entry points for root types, so planMergedTypeFollowUps returns null.
 * Emit Islands that re-delegate each uncovered root field via the wrap proxy
 * (possiblyNestedProxyingResolver) onto the parent object at `flattenPath`.
 */
export function planNestedRootTypeIslands(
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

export function mergeLocalFieldHops(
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
export function coalesceOverlappingParallelHops(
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

export function mergeOverlappingLocalFieldHops(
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

export function planLocalFieldIslandsFromSelections(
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
export function unionAbstractResolveToSelectionsOntoConcrete(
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
export function planLocalFieldIslands(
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
