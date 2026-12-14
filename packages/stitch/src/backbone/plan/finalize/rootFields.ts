import { isNullableType, Kind, type GraphQLObjectType } from 'graphql';
import { getDefinedRootType } from '@graphql-tools/utils';
import type { StitchFinalizeRootField } from '../../types.js';
import { stampOperation, type PlanCtx } from '../resolveTo/deps.js';

/** Top-level root fields finalize walks today. Fragment expansion stays off, matching execute. */
export function stampFinalizeRootFields(planCtx: PlanCtx): StitchFinalizeRootField[] {
  const operation = stampOperation(planCtx);
  const rootType = getDefinedRootType(planCtx.schema, operation.operation) as GraphQLObjectType;
  const fields: StitchFinalizeRootField[] = [];
  for (const sel of operation.selectionSet.selections) {
    if (sel.kind !== Kind.FIELD || sel.name.value.startsWith('__')) {
      continue;
    }
    const field = rootType.getFields()[sel.name.value];
    if (!field) {
      continue;
    }
    fields.push({
      responseKey: sel.alias?.value ?? sel.name.value,
      nullable: isNullableType(field.type),
    });
  }
  return fields;
}
