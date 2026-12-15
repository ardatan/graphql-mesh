import type { GraphQLResolveInfo, GraphQLSchema } from 'graphql';
import {
  checkResultAndHandleErrors,
  finalizeGatewayRequest,
  type DelegationContext,
  type Subschema,
} from '@graphql-tools/delegate';
import type { ExecutionRequest } from '@graphql-tools/utils';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import {
  EMPTY_ARRAY,
  EMPTY_OBJECT,
  type BackboneExecutionContext,
  type StitchDelegatedDocument,
} from '../types.js';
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
 * Bind only the plan-stamped source-document variables. Priority is resolved
 * into one wire + one runtime value, then {@link nodeVariableValue} writes
 * `variables[name]` once (wire preferred; Upload-like falls back to runtime).
 */
function bindDelegatedVariables(
  stamp: StitchDelegatedDocument,
  args: Record<string, unknown>,
  ctx: BackboneExecutionContext,
): Record<string, unknown> {
  const binds = stamp.sourceVariableBinds;
  if (binds.length === 0) {
    return EMPTY_OBJECT;
  }

  const variables: Record<string, unknown> = Object.create(null);
  let wrote = false;

  for (const bind of binds) {
    const { name, argName } = bind;
    const fromArg =
      argName != null &&
      Object.prototype.hasOwnProperty.call(args, argName) &&
      args[argName] !== undefined;

    if (!fromArg && !shouldForwardRawNodeVariable(ctx, name)) {
      continue;
    }

    let wireVal = nodeWireValue(ctx, name);
    let runtimeVal: unknown;
    if (fromArg) {
      if (wireVal === undefined) {
        wireVal = nodeWireValue(ctx, argName!);
      }
      runtimeVal = args[argName!];
    } else if (
      Object.prototype.hasOwnProperty.call(ctx.variableValues, name) &&
      ctx.variableValues[name] !== undefined
    ) {
      runtimeVal = ctx.variableValues[name];
    }

    const value = nodeVariableValue(wireVal, runtimeVal);
    if (value !== undefined) {
      variables[name] = value;
      wrote = true;
    }
  }
  return wrote ? variables : EMPTY_OBJECT;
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
  const rawTransforms = subschema.transforms;
  // Empty: shared frozen list (no slice). Non-empty: copy then reverse so the
  // subschema array is not mutated.
  const transforms =
    rawTransforms == null || rawTransforms.length === 0
      ? EMPTY_ARRAY
      : rawTransforms.slice().reverse();
  const delegationContext = {
    subschema,
    subschemaConfig: subschema,
    targetSchema: subschema.schema,
    operation: ctx.operation.operation,
    fieldName: stamp.fieldName,
    context: ctx.contextValue,
    info,
    returnType,
    transforms: rawTransforms == null || rawTransforms.length === 0 ? EMPTY_ARRAY : rawTransforms,
    transformedSchema: schema,
    skipTypeMerging: true,
  } as DelegationContext<any>;
  let request: ExecutionRequest = {
    document: stamp.sourceDocument,
    variables,
  };
  const transformContexts = stamp.transformationContexts;
  for (let index = 0; index < transforms.length; index++) {
    const transform = transforms[index];
    if (transform?.transformRequest) {
      request = transform.transformRequest(
        request,
        delegationContext,
        transformContexts[index] ?? EMPTY_OBJECT,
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
            transformContexts[index] ?? EMPTY_OBJECT,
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
