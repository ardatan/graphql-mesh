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
import { nodeVariableValue } from './nodeVariableValue.js';
import { nodeWireValue, shouldForwardRawNodeVariable } from './variables.js';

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
 * Bind only the source-document variables this hop needs. Each name is written
 * once: runtime arg bindings prefer wire, then remaining client names take
 * wire over coerced (Upload-like fallback via {@link nodeVariableValue}).
 */
function bindDelegatedVariables(
  stamp: StitchDelegatedDocument,
  args: Record<string, unknown>,
  ctx: BackboneExecutionContext,
): Record<string, unknown> {
  const variables: Record<string, unknown> = Object.create(null);
  const argNameByVariable = new Map<string, string>();
  for (const [argName, variableName] of Object.entries(stamp.sourceArgVariables)) {
    argNameByVariable.set(variableName, argName);
  }

  for (const name of stamp.sourceVariableNames) {
    const argName = argNameByVariable.get(name);
    if (
      argName != null &&
      Object.prototype.hasOwnProperty.call(args, argName) &&
      args[argName] !== undefined
    ) {
      const wireForName = nodeWireValue(ctx, name);
      const wireVal = wireForName !== undefined ? wireForName : nodeWireValue(ctx, argName);
      variables[name] = nodeVariableValue(wireVal, args[argName]);
      continue;
    }
    if (!shouldForwardRawNodeVariable(ctx, name)) {
      continue;
    }
    if (
      Object.prototype.hasOwnProperty.call(ctx.variableValues, name) &&
      ctx.variableValues[name] !== undefined
    ) {
      variables[name] = nodeVariableValue(nodeWireValue(ctx, name), ctx.variableValues[name]);
      continue;
    }
    const wireOnly = nodeWireValue(ctx, name);
    if (wireOnly !== undefined) {
      variables[name] = wireOnly;
    }
  }
  return variables;
}

/**
 * Execute a plan-time delegated document. The gateway document is prepared at
 * plan time. Request transforms run here with the real argument values, then
 * the subgraph executor runs the transformed document. Result transforms stay
 * at execute because they depend on the response.
 */
export function executeDelegatedDocument(
  stamp: StitchDelegatedDocument,
  subschema: Subschema,
  args: Record<string, unknown>,
  ctx: BackboneExecutionContext,
  info: GraphQLResolveInfo,
  returnType: unknown,
): MaybePromise<unknown> {
  const variables = bindDelegatedVariables(stamp, args, ctx);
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
  let request: ExecutionRequest = {
    document: stamp.sourceDocument,
    variables,
  };
  for (let index = 0; index < transforms.length; index++) {
    const transform = transforms[index];
    if (transform?.transformRequest) {
      request = transform.transformRequest(
        request,
        delegationContext,
        stamp.transformationContexts[index] ?? {},
      );
    }
  }
  // Same last step as Transformer.transformRequest. Plan-time finalize ran with
  // placeholder args, so the subgraph document is filtered again here.
  let overlappingAliases = stamp.overlappingAliases;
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
      if (overlappingAliases) {
        next = removeOverlappingAliases(next);
      }
      return checkResultAndHandleErrors(next, delegationContext);
    },
  );
}
