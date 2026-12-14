import { getNamedType, isAbstractType, isInterfaceType, isObjectType, Kind } from 'graphql';
import type { FieldNode, FragmentDefinitionNode, GraphQLSchema, SelectionNode } from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { isLocalField } from '../../localFields.js';
import { stampRunIf } from '../../runIf.js';
import type { PathSegment, QueryPlanBuildNode } from '../../types.js';
import { nestedPlanners } from '../nestedPlanners.js';
import {
  resolveToBatchSourceSelection,
  resolveToNodeSourceSchema,
  resolveToSourceSelection,
} from '../resolveTo/config.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import {
  batchClientWithOccurrenceRunIfGates,
  clientFieldWithOccurrenceRunIfGates,
} from '../selection/gatedMore.js';
import { mergeFieldNodes, mergeFieldNodesByResponseKey } from '../selection/mergeFieldNodes.js';
import { flattenToFieldNodes } from '../selection/runIfGates.js';
import {
  ancestorTypeGuardsCanOverlap,
  ancestorTypeGuardsImpliedBy,
  concreteMatchesParentTypeGuard,
  descendGuardScope,
  narrowGuardScope,
} from '../typeGuards.js';
import type { LocalNodeGuardScope } from '../typeGuards.js';
import { mergeOverlappingLocalFieldNodes } from './coalesce.js';
import { planLocalFieldIsland } from './island.js';
import { localFieldNodeContractKey, skipIncludeGateFromDirectives } from './nodeMetaMore.js';

/**
 * Cross-schema nested Query/Mutation fields (nestedRootTypes): entity merge has
 * no entry points for root types, so planMergedTypeFollowUps returns null.
 * Emit Islands that re-delegate each uncovered root field via the wrap proxy
 * (possiblyNestedProxyingResolver) onto the parent object at `flattenPath`.
 */
export function planNestedRootTypeIslands(
  parentTypeName: string,
  fieldNodes: readonly FieldNode[],
  flattenPath: PathSegment[],
  planCtx: PlanCtx,
): QueryPlanBuildNode[] {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  const fragments = planCtx.fragments;
  const variableValues = planCtx.planVars;
  const parentType = schema.getType(parentTypeName);
  if (!isObjectType(parentType)) {
    return [];
  }
  const queryType = schema.getQueryType();
  const mutationType = schema.getMutationType();
  if (parentType !== queryType && parentType !== mutationType) {
    return [];
  }
  const islands: QueryPlanBuildNode[] = [];
  for (const fieldNode of mergeFieldNodesByResponseKey(fieldNodes)) {
    if (fieldNode.name.value === '__typename') {
      continue;
    }
    if (!parentType.getFields()[fieldNode.name.value]) {
      continue;
    }
    let continuePlan: QueryPlanBuildNode | undefined;
    if (fieldNode.selectionSet) {
      const field = parentType.getFields()[fieldNode.name.value]!;
      const returnType = getNamedType(field.type);
      const responseKey = fieldNode.alias?.value ?? fieldNode.name.value;
      const childPath = [...flattenPath, responseKey];
      const nestedFields = flattenToFieldNodes(fieldNode.selectionSet.selections, fragments);
      if (isObjectType(returnType) && (returnType === queryType || returnType === mutationType)) {
        // Nested root again (schema2Query { schema1Boolean }): recurse so
        // cross-schema leaves under the nested root also get Islands.
        const nested = planNestedRootTypeIslands(returnType.name, nestedFields, childPath, planCtx);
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
            nestedPlanners.planMergedTypeFollowUps(
              returnType.name,
              someSource,
              nestedFields,
              childPath,
              planCtx,
            ) ?? undefined;
        }
      }
      if (!continuePlan && (isObjectType(returnType) || isInterfaceType(returnType))) {
        const localIslands = planLocalFieldIslandsFromSelections(
          returnType.name,
          fieldNode.selectionSet.selections,
          childPath,
          planCtx,
        );
        if (localIslands.length === 1) {
          continuePlan = localIslands[0];
        } else if (localIslands.length > 1) {
          continuePlan = { kind: 'Sequence', nodes: localIslands };
        }
      }
    }
    islands.push({
      kind: 'IslandNode',
      parentTypeName,
      fieldNode,
      flattenPaths: [flattenPath],
      continue: continuePlan,
    });
  }
  return islands;
}

export {
  coalesceOverlappingParallelNodes,
  mergeLocalFieldNodes,
  mergeLocalFieldNodesForTest,
  mergeOverlappingLocalFieldNodes,
} from './coalesce.js';

/**
 * Like `planLocalFieldIslands`, but walks original selections so inline /
 * named fragment type conditions are preserved. Needed when a local Island
 * returns an abstract type (e.g. Query.node → Node) and gateway-local link
 * fields live on concrete implementors (`Properties_Property.bookings`).
 * `flattenToFieldNodes` drops those conditions and planning against the
 * interface/union never sees the concrete locals.
 */
export function planLocalFieldIslandsFromSelections(
  parentTypeName: string,
  selections: readonly SelectionNode[],
  flattenPath: PathSegment[],
  planCtx: PlanCtx,
  opts?: { recurseIntoMergedTypes?: boolean },
  guardScope?: LocalNodeGuardScope,
): QueryPlanBuildNode[] {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  const fragments = planCtx.fragments;
  const variableValues = planCtx.planVars;
  const fieldNodes: FieldNode[] = [];
  const islands: QueryPlanBuildNode[] = [];
  const effectiveScope: LocalNodeGuardScope = guardScope ?? { declaredTypeName: parentTypeName };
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
        cond,
        selection.selectionSet.selections,
        flattenPath,
        planCtx,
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
          typeCond,
          fragment.selectionSet.selections,
          flattenPath,
          planCtx,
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
        parentTypeName,
        fieldNodes,
        flattenPath,
        planCtx,
        opts,
        effectiveScope,
      ),
    );
  }
  return unionAbstractResolveToSelectionsOntoConcrete(
    schema,
    mergeOverlappingLocalFieldNodes(schema, islands),
  );
}

/**
 * Different-source abstract/concrete resolveToWrite nodes stay separate (Book
 * keeps bookAuthor; Node keeps nodeAuthor). Execute suppresses the abstract
 * node for concrete parents — so the concrete node must already carry the union
 * of both selections (Node `author { id }` + Book `author { name }` → Book
 * requests both via bookAuthor). Same-source / same-selection stays a no-op.
 */
export function unionAbstractResolveToSelectionsOntoConcrete(
  schema: GraphQLSchema,
  nodes: QueryPlanBuildNode[],
): QueryPlanBuildNode[] {
  type ResolveToFetch = Extract<QueryPlanBuildNode, { kind: 'FetchNode' }> & {
    resolveToWrite: NonNullable<
      Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>['resolveToWrite']
    >;
  };
  const abstracts = nodes.filter((n): n is ResolveToFetch => {
    if (n.kind !== 'FetchNode' || !n.resolveToWrite) {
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
      concrete.kind === 'FetchNode' && concrete.resolveToWrite?.clientFieldNode ? concrete : null;
    const batchConcrete =
      concrete.kind === 'BatchFetchNode' && concrete.resolveToBatch?.clientFieldNode
        ? concrete
        : null;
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
    let absorbed: QueryPlanBuildNode = concrete;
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
          absorbed.kind === 'FetchNode' || absorbed.kind === 'BatchFetchNode'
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
      const aKey = localFieldNodeContractKey(abstract);
      const cKey = localFieldNodeContractKey(absorbed);
      if (aKey != null && aKey === cKey) {
        continue;
      }
      if (!abstract.resolveToWrite.clientFieldNode) {
        continue;
      }
      if (absorbed.kind === 'FetchNode' && absorbed.resolveToWrite) {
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
      if (absorbed.kind === 'BatchFetchNode' && absorbed.resolveToBatch) {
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
                  sourceSchema: resolveToNodeSourceSchema(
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
  parentTypeName: string,
  fieldNodes: readonly FieldNode[],
  flattenPath: PathSegment[],
  planCtx: PlanCtx,
  opts?: { recurseIntoMergedTypes?: boolean },
  guardScope?: LocalNodeGuardScope,
): QueryPlanBuildNode[] {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  const fragments = planCtx.fragments;
  const variableValues = planCtx.planVars;
  const islands: QueryPlanBuildNode[] = [];
  const parentType = schema.getType(parentTypeName);
  // Overlapping fragments yield multiple FieldNodes for the same response key;
  // merge before emitting Islands so delegateToSchema sees the full selection.
  for (const fieldNode of mergeFieldNodesByResponseKey(fieldNodes)) {
    if (fieldNode.name.value === '__typename') {
      continue;
    }
    if (isLocalField(stitchingInfo.localFields, parentTypeName, fieldNode.name.value)) {
      islands.push(
        planLocalFieldIsland(parentTypeName, fieldNode, flattenPath, planCtx, guardScope),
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
        islands.push(planLocalFieldIsland(owner.name, fieldNode, flattenPath, planCtx, guardScope));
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
    const applyFieldGate = (nodes: QueryPlanBuildNode[]) =>
      fieldGate.clauses.length ? nodes.map(n => stampRunIf(n, fieldGate.clauses)) : nodes;
    // Preserve fragment type conditions (abstract returns) so concrete
    // gateway-local fields under `... on Concrete` are still planned.
    if (isAbstractType(namedReturn)) {
      islands.push(
        ...applyFieldGate(
          planLocalFieldIslandsFromSelections(
            namedReturn.name,
            fieldNode.selectionSet.selections,
            childPath,
            planCtx,
            opts,
            childGuardScope,
          ),
        ),
      );
      continue;
    }
    // Merged return types: for queries/mutations only emit Islands for
    // gateway-local fields on that type (entity nodes stay with
    // planMergedTypeFollowUps / appendNestedForFields). Subscriptions hydrate
    // all merged depths on the event payload, so recurse through merged types.
    if (stitchingInfo.mergedTypes[namedReturn.name] && !opts?.recurseIntoMergedTypes) {
      const nestedFieldNodes = flattenToFieldNodes(fieldNode.selectionSet.selections, fragments);
      const nestedNodes: QueryPlanBuildNode[] = [];
      for (const nested of nestedFieldNodes) {
        if (nested.name.value === '__typename') {
          continue;
        }
        if (isLocalField(stitchingInfo.localFields, namedReturn.name, nested.name.value)) {
          nestedNodes.push(
            planLocalFieldIsland(namedReturn.name, nested, childPath, planCtx, childGuardScope),
          );
        }
      }
      islands.push(...applyFieldGate(nestedNodes));
      continue;
    }
    // Non-merged object (or subscription walking through merged types):
    // preserve fragment scopes so nested
    // `... @include(if:$outer) { field @include(if:$inner) }` keeps both gates.
    islands.push(
      ...applyFieldGate(
        planLocalFieldIslandsFromSelections(
          namedReturn.name,
          fieldNode.selectionSet.selections,
          childPath,
          planCtx,
          opts,
          childGuardScope,
        ),
      ),
    );
  }
  return islands;
}
