import { getNamedType, isAbstractType, isInterfaceType, isObjectType } from 'graphql';
import type { FieldNode, FragmentDefinitionNode, GraphQLSchema } from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import type { PathSegment, StitchPlanNode } from '../../types.js';
import { nestedPlanners } from '../nestedPlanners.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { flattenToFieldNodes } from '../selection/runIfGates.js';
import { stampAncestorTypeGuardsOnLocalHops } from '../typeGuards.js';
import type { LocalHopGuardScope } from '../typeGuards.js';
import { mergeOverlappingLocalFieldHops, planLocalFieldIslandsFromSelections } from './islands.js';

/**
 * Nested field names already present under `fieldName` in `available`
 * (optionally scoped to a concrete inline fragment). Used to strip
 * @provides-covered leaves from unavailable remnants so owner hops fetch
 * keys only.
 */

export function planContinueAfterLocalField(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  field: { type: any },
  fieldNode: FieldNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  childPath: PathSegment[],
  planCtx: PlanCtx,
  incompleteReasons: Set<string>,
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
      const mergedContinue = nestedPlanners.planMergedTypeFollowUps(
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
 * Continue after a Subscription event payload. Missing entity fields on the
 * event payload (and nested merged objects) are hydrated at runtime by
 * `hydrateEventPayload` so event leaves win; this continuation holds nested
 * gateway-local hops (`@resolveTo` / `Island`) and their own follow-ups.
 */
export function planContinueAfterSubscription(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  field: { type: any },
  fieldNode: FieldNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  childPath: PathSegment[],
  planCtx: PlanCtx,
  incompleteReasons: Set<string>,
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
