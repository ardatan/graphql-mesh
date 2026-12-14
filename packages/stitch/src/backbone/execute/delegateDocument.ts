import type { GraphQLResolveInfo, GraphQLSchema } from 'graphql';
import {
  checkResultAndHandleErrors,
  type DelegationContext,
  type Subschema,
} from '@graphql-tools/delegate';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import type { BackboneExecutionContext, StitchDelegatedDocument } from '../types.js';
import { getSubschemaExecutor } from './executors.js';

function removeOverlappingAliases(result: any): any {
  if (result != null) {
    if (Array.isArray(result)) {
      return result.map(removeOverlappingAliases);
    }
    if (typeof result === 'object') {
      const newResult: Record<string, any> = {};
      for (const key in result) {
        if (key.startsWith('_nullable_') || key.startsWith('_nonNullable_')) {
          const newKey = key.replace(/^_nullable_/, '').replace(/^_nonNullable_/, '');
          newResult[newKey] = removeOverlappingAliases(result[key]);
        } else {
          newResult[key] = removeOverlappingAliases(result[key]);
        }
      }
      return newResult;
    }
  }
  return result;
}

/**
 * Execute a plan-time delegated document. Variable values and transform
 * result handling are runtime. The subgraph document is not rebuilt here.
 */
export function executeDelegatedDocument(
  stamp: StitchDelegatedDocument,
  subschema: Subschema,
  args: Record<string, unknown>,
  ctx: BackboneExecutionContext,
  info: GraphQLResolveInfo,
  returnType: unknown,
): MaybePromise<unknown> {
  const variables: Record<string, unknown> = { ...ctx.variableValues };
  for (const [argName, variableName] of Object.entries(stamp.argVariables)) {
    if (Object.prototype.hasOwnProperty.call(args, argName) && args[argName] !== undefined) {
      variables[variableName] = args[argName];
    }
  }
  const schema = (subschema.transformedSchema ?? subschema.schema) as GraphQLSchema;
  const transforms = (subschema.transforms ?? []).slice().reverse();
  const delegationContext = {
    subschema,
    subschemaConfig: subschema,
    targetSchema: subschema.schema,
    operation: ctx.operation.operation,
    fieldName: stamp.fieldName,
    context: ctx.contextValue,
    info,
    returnType,
    transforms: subschema.transforms ?? [],
    transformedSchema: schema,
    skipTypeMerging: true,
  } as DelegationContext<any>;
  const executor = getSubschemaExecutor(subschema, ctx.contextValue);
  return handleMaybePromise(
    () =>
      executor({
        document: stamp.document,
        variables,
        context: ctx.contextValue,
        rootValue: ctx.rootValue,
      }),
    result => {
      let next = result as any;
      for (let index = transforms.length - 1; index >= 0; index--) {
        const transform = transforms[index];
        if (transform?.transformResult) {
          next = transform.transformResult(
            next,
            delegationContext,
            stamp.transformationContexts[index] ?? {},
          );
        }
      }
      if (stamp.overlappingAliases) {
        next = removeOverlappingAliases(next);
      }
      return checkResultAndHandleErrors(next, delegationContext);
    },
  );
}
