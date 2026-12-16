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
 * Returns undefined when there is nothing to bind (no empty-object allocate).
 */
function bindDelegatedVariables(
  stamp: StitchDelegatedDocument,
  args: Record<string, unknown>,
  ctx: BackboneExecutionContext,
): Record<string, unknown> | undefined {
  const binds = stamp.sourceVariableBinds;
  if (binds == null || binds.length === 0) {
    return undefined;
  }

  const variables: Record<string, unknown> = Object.create(null);
  let wrote = false;

  for (const bind of binds) {
    const { name, argName, clientVariableName } = bind;
    const fromArg =
      argName != null &&
      Object.prototype.hasOwnProperty.call(args, argName) &&
      args[argName] !== undefined;

    if (
      !fromArg &&
      !shouldForwardRawNodeVariable(ctx, name) &&
      (clientVariableName == null || !shouldForwardRawNodeVariable(ctx, clientVariableName))
    ) {
      continue;
    }

    let wireVal = nodeWireValue(ctx, name);
    // Only the stamped client variable is a wire fallback. Never use argName
    // alone: a generated hop var with argName "id" must not pick up unrelated
    // client `$id` when the argument was a literal. Require an own wire key so
    // inherited Object names (`constructor`, `toString`) are not read as input.
    if (
      wireVal === undefined &&
      clientVariableName != null &&
      clientVariableName !== name &&
      shouldForwardRawNodeVariable(ctx, clientVariableName)
    ) {
      wireVal = nodeWireValue(ctx, clientVariableName);
    }
    let runtimeVal: unknown;
    if (fromArg) {
      runtimeVal = args[argName!];
    } else if (
      Object.prototype.hasOwnProperty.call(ctx.variableValues, name) &&
      ctx.variableValues[name] !== undefined
    ) {
      runtimeVal = ctx.variableValues[name];
    } else if (
      clientVariableName != null &&
      Object.prototype.hasOwnProperty.call(ctx.variableValues, clientVariableName) &&
      ctx.variableValues[clientVariableName] !== undefined
    ) {
      runtimeVal = ctx.variableValues[clientVariableName];
    }

    const value = nodeVariableValue(wireVal, runtimeVal);
    if (value !== undefined) {
      variables[name] = value;
      wrote = true;
    }
  }
  return wrote ? variables : undefined;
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
  const hasTransforms = rawTransforms != null && rawTransforms.length > 0;
  // Non-empty: copy then reverse so the subschema array is not mutated.
  // Empty: skip reverse/slice; shared EMPTY_ARRAY only for the tools API field.
  const transforms = hasTransforms ? rawTransforms.slice().reverse() : undefined;
  const transformationContexts = hasTransforms
    ? transforms!.map(() => Object.create(null) as Record<string, unknown>)
    : undefined;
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
    transforms: hasTransforms ? rawTransforms : EMPTY_ARRAY,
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
  if (transforms != null) {
    for (let index = 0; index < transforms.length; index++) {
      const transform = transforms[index];
      if (transform?.transformRequest) {
        request = transform.transformRequest(
          request,
          delegationContext,
          transformationContexts![index]!,
        );
      }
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
        subgraphName: subschema.name,
      }),
    result => {
      let next = result as any;
      if (transforms != null) {
        for (let index = transforms.length - 1; index >= 0; index--) {
          const transform = transforms[index];
          if (transform?.transformResult) {
            next = transform.transformResult(
              next,
              delegationContext,
              transformationContexts![index]!,
            );
          }
        }
      }
      if (overlappingAliases) {
        next = removeOverlappingAliases(next);
      }
      return checkResultAndHandleErrors(next, delegationContext);
    },
  );
}
