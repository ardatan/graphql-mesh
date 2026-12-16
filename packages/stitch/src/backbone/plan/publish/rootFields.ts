import { isNullableType, type GraphQLObjectType, type GraphQLSchema } from 'graphql';
import { getDefinedRootType } from '@graphql-tools/utils';
import { orRunIf } from '../../runIf.js';
import type { StitchPublishRootField, StitchRunIf } from '../../types.js';
import { buildProjectionPlan } from '../projection/build.js';
import { andGates, asSelGate } from '../projection/gates.js';
import { stampFragments, stampOperation, type PlanCtx } from '../resolveTo/deps.js';

/**
 * Mutation root fields publish uses to decide whether a failed non-null root
 * suppresses publication. Selection shape and fragment expansion are plan-time.
 * Duplicate response keys OR their gates; fragment gates AND into nested fields.
 */
export function stampPublishRootFields(planCtx: PlanCtx): StitchPublishRootField[] {
  const operation = stampOperation(planCtx);
  if (operation.operation !== 'mutation') {
    return [];
  }
  const schema = planCtx.schema as GraphQLSchema;
  const rootType = getDefinedRootType(schema, operation.operation) as GraphQLObjectType;
  const projection = buildProjectionPlan(schema, operation, stampFragments(planCtx));
  const byKey = new Map<string, StitchPublishRootField>();
  const walk = (
    selections: typeof projection.root.selections,
    inheritedGate?: StitchRunIf,
  ): void => {
    for (const sel of selections) {
      if (sel.kind === 'fragment') {
        const fragGate = andGates(inheritedGate, sel.gate);
        if (fragGate === 'omit') {
          continue;
        }
        walk(sel.selections, asSelGate(fragGate));
        continue;
      }
      if (sel.fieldName.startsWith('__')) {
        continue;
      }
      const combined = andGates(inheritedGate, sel.gate);
      if (combined === 'omit') {
        continue;
      }
      const gate = asSelGate(combined);
      const existing = byKey.get(sel.responseKey);
      if (existing) {
        existing.gate = orRunIf(existing.gate, gate);
        continue;
      }
      const field = rootType.getFields()[sel.fieldName];
      if (!field) {
        continue;
      }
      byKey.set(sel.responseKey, {
        responseKey: sel.responseKey,
        nullable: isNullableType(field.type),
        gate,
      });
    }
  };
  walk(projection.root.selections);
  return [...byKey.values()];
}
