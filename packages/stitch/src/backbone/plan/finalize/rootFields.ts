import { isNullableType, Kind, type GraphQLObjectType } from 'graphql';
import { getDefinedRootType } from '@graphql-tools/utils';
import type { StitchFinalizeRootField } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';

/** Top-level root fields finalize walks today. Fragment expansion stays off, matching execute. */
export function stampFinalizeRootFields(planCtx: PlanCtx): StitchFinalizeRootField[] {
  const rootType = getDefinedRootType(
    planCtx.schema,
    planCtx.operation.operation,
  ) as GraphQLObjectType;
  const fields: StitchFinalizeRootField[] = [];
  for (const sel of planCtx.operation.selectionSet.selections) {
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
