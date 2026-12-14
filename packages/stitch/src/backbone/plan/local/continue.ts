import { getNamedType, isAbstractType, isInterfaceType, isObjectType } from 'graphql';
import type { FieldNode, FragmentDefinitionNode, GraphQLSchema } from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import type { PathSegment, QueryPlanBuildNode } from '../../types.js';
import { nestedPlanners } from '../nestedPlanners.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { flattenToFieldNodes } from '../selection/runIfGates.js';
import { stampAncestorTypeGuardsOnLocalNodes } from '../typeGuards.js';
import type { LocalNodeGuardScope } from '../typeGuards.js';
import { mergeOverlappingLocalFieldNodes, planLocalFieldIslandsFromSelections } from './islands.js';

/**
 * Nested field names already present under `fieldName` in `available`
 * (optionally scoped to a concrete inline fragment). Used to strip
 * @provides-covered leaves from unavailable remnants so owner nodes fetch
 * keys only.
 */

export function planContinueAfterLocalField(
  field: { type: any },
  fieldNode: FieldNode,
  childPath: PathSegment[],
  planCtx: PlanCtx,
  /**
   * Preferred assumed source for merge follow-ups. `@resolveTo` Fetch nodes
   * must continue against the targeted subschema (skipTypeMerging: true);
   * Islands keep the first merged target when omitted.
   */
  preferredSource?: Subschema,
  guardScope?: LocalNodeGuardScope,
): QueryPlanBuildNode | undefined {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  const fragments = planCtx.fragments;
  const variableValues = planCtx.planVars;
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
      // Entity nodes from flattened fields; nested locals are planned from the
      // original selections below so `... on ProductEvent` guards survive.
      const mergedContinue = nestedPlanners.planMergedTypeFollowUps(
        returnType.name,
        someSource,
        nestedFields,
        childPath,
        planCtx,
        undefined,
        { omitLocalFields: true },
      );
      const localGuardScope = guardScope ?? { declaredTypeName: returnType.name };
      const guardedLocals = planLocalFieldIslandsFromSelections(
        returnType.name,
        fieldNode.selectionSet.selections,
        childPath,
        planCtx,
        { recurseIntoMergedTypes: true },
        localGuardScope,
      );
      const stampedEntity = mergedContinue
        ? stampAncestorTypeGuardsOnLocalNodes(mergedContinue, guardScope?.ancestorGuards)
        : undefined;
      const stampedLocals = guardedLocals.length
        ? guardedLocals.map(n => stampAncestorTypeGuardsOnLocalNodes(n, guardScope?.ancestorGuards))
        : [];
      if (stampedEntity != null || stampedLocals.length) {
        const combined = mergeOverlappingLocalFieldNodes(schema, [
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
      returnType.name,
      fieldNode.selectionSet.selections,
      childPath,
      planCtx,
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
 * Continue after a Subscription event payload. Missing entity fields on the
 * event payload (and nested merged objects) are hydrated at runtime by
 * `hydrateEventPayload` so event leaves win; this continuation holds nested
 * gateway-local nodes (`@resolveTo` / `Island`) and their own follow-ups.
 */
export function planContinueAfterSubscription(
  field: { type: any },
  fieldNode: FieldNode,
  childPath: PathSegment[],
  planCtx: PlanCtx,
): QueryPlanBuildNode | undefined {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  const fragments = planCtx.fragments;
  const variableValues = planCtx.planVars;
  if (!fieldNode.selectionSet) {
    return undefined;
  }
  const returnType = getNamedType(field.type);
  if (isObjectType(returnType) || isAbstractType(returnType)) {
    const nestedIslands = planLocalFieldIslandsFromSelections(
      returnType.name,
      fieldNode.selectionSet.selections,
      childPath,
      planCtx,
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
