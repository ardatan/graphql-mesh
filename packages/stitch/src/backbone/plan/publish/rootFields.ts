import { isNullableType, type GraphQLObjectType, type GraphQLSchema } from 'graphql';
import { getDefinedRootType } from '@graphql-tools/utils';
import type { StitchPublishRootField } from '../../types.js';
import { buildProjectionPlan } from '../projection/build.js';
import { stampFragments, stampOperation, type PlanCtx } from '../resolveTo/deps.js';

/**
 * Mutation root fields publish uses to decide whether a failed non-null root
 * suppresses publication. Selection shape and fragment expansion are plan-time.
 */
export function stampPublishRootFields(planCtx: PlanCtx): StitchPublishRootField[] {
  const operation = stampOperation(planCtx);
  if (operation.operation !== 'mutation') {
    return [];
  }
  const schema = planCtx.schema as GraphQLSchema;
  const rootType = getDefinedRootType(schema, operation.operation) as GraphQLObjectType;
  const projection = buildProjectionPlan(schema, operation, stampFragments(planCtx));
  const fields: StitchPublishRootField[] = [];
  const seen = new Set<string>();
  const walk = (selections: typeof projection.root.selections): void => {
    for (const sel of selections) {
      if (sel.kind === 'fragment') {
        walk(sel.selections);
        continue;
      }
      if (sel.fieldName.startsWith('__') || seen.has(sel.responseKey)) {
        continue;
      }
      seen.add(sel.responseKey);
      const field = rootType.getFields()[sel.fieldName];
      if (!field) {
        continue;
      }
      fields.push({
        responseKey: sel.responseKey,
        nullable: isNullableType(field.type),
        gate: sel.gate,
      });
    }
  };
  walk(projection.root.selections);
  return fields;
}
