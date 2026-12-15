import type { GraphQLResolveInfo, GraphQLSchema } from 'graphql';
import {
  checkResultAndHandleErrors,
  finalizeGatewayRequest,
  type DelegationContext,
  type Subschema,
} from '@graphql-tools/delegate';
import type { ExecutionRequest } from '@graphql-tools/utils';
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
 * Execute a plan-time delegated document. The gateway document is prepared at
 * plan time. Request transforms run here with the real argument values and a
 * fresh transformationContexts array per call, then the subgraph executor runs
 * the transformed document. Result transforms stay at execute because they
 * depend on the response.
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
  for (const [argName, variableName] of Object.entries(stamp.sourceArgVariables)) {
    if (Object.prototype.hasOwnProperty.call(args, argName) && args[argName] !== undefined) {
      variables[variableName] = args[argName];
    }
  }
  const schema = (subschema.transformedSchema ?? subschema.schema) as GraphQLSchema;
  const transforms = (subschema.transforms ?? []).slice().reverse();
  // Fresh per call so concurrent resolveTo parents sharing a stamp cannot race.
  const transformationContexts = transforms.map(
    () => Object.create(null) as Record<string, unknown>,
  );
  const rootValue = subschema.rootValue ?? ctx.rootValue;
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
  let request: ExecutionRequest = {
    document: stamp.sourceDocument,
    variables,
    context: ctx.contextValue,
    info,
    rootValue,
    operationType: ctx.operation.operation,
  };
  for (let index = 0; index < transforms.length; index++) {
    const transform = transforms[index];
    if (transform?.transformRequest) {
      request = transform.transformRequest(
        request,
        delegationContext,
        transformationContexts[index]!,
      );
    }
  }
  // Same last step as Transformer.transformRequest.
  let overlappingAliases = false;
  request = finalizeGatewayRequest(request, delegationContext, () => {
    overlappingAliases = true;
  });
  const executor = getSubschemaExecutor(subschema, ctx.contextValue);
  return handleMaybePromise(
    () =>
      executor({
        document: request.document,
        variables: request.variables,
        context: ctx.contextValue,
        rootValue,
      }),
    result => {
      let next = result as any;
      for (let index = transforms.length - 1; index >= 0; index--) {
        const transform = transforms[index];
        if (transform?.transformResult) {
          next = transform.transformResult(
            next,
            delegationContext,
            transformationContexts[index]!,
          );
        }
      }
      if (overlappingAliases) {
        next = removeOverlappingAliases(next);
      }
      return checkResultAndHandleErrors(next, delegationContext);
    },
  );
}
