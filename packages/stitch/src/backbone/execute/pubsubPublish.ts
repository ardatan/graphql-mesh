import { isNullableType, Kind, type GraphQLError, type GraphQLObjectType } from 'graphql';
import { getDefinedRootType, type ExecutionRequest } from '@graphql-tools/utils';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { getStitchPublishResult } from '../plan/pubsubPublishPlan.js';
import type { BackboneExecutionContext, StitchPlan } from '../types.js';
import { stripInjectedPubSubKeys } from './stripInjectedPubsubKeys.js';

/**
 * True when finalizeRootResult would set `data: null` for a failed non-null
 * mutation root. Publish must not fire in that case (matches pre-plan behavior
 * where Fusion saw the finalized null result and skipped publication).
 */
export function mutationRootWouldNullWhole(ctx: BackboneExecutionContext): boolean {
  if (ctx.operation.operation !== 'mutation') {
    return false;
  }
  const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation) as GraphQLObjectType;
  for (const sel of ctx.operation.selectionSet.selections) {
    if (sel.kind !== Kind.FIELD) {
      continue;
    }
    const fieldName = sel.name.value;
    if (fieldName.startsWith('__')) {
      continue;
    }
    const field = rootType.getFields()[fieldName];
    if (!field) {
      continue;
    }
    const responseKey = sel.alias?.value ?? fieldName;
    const hasFieldError = ctx.errors.some(e => {
      const path = (e as GraphQLError).path;
      return !path?.length || path[0] === responseKey;
    });
    const missing = !(responseKey in ctx.data) || ctx.data[responseKey] === undefined;
    if (missing && hasFieldError && !isNullableType(field.type)) {
      return true;
    }
    if (ctx.data[responseKey] === null && !isNullableType(field.type)) {
      return true;
    }
  }
  return false;
}

/**
 * After mutation dataflow: invoke the injected publisher callback (if any),
 * then strip gateway key aliases from `ctx.data` so finalize/projection never
 * leak them to clients.
 */
export function runStitchPlanPublish(
  plan: StitchPlan,
  ctx: BackboneExecutionContext,
  request: ExecutionRequest,
): MaybePromise<void> {
  const publish = plan.publish;
  if (!publish || plan.operation.operation !== 'mutation') {
    return;
  }

  const publishFn = getStitchPublishResult(ctx.contextValue);

  const afterPublish = () => {
    if (!publish.didInjectKeys) {
      return;
    }
    ctx.data = stripInjectedPubSubKeys(ctx.data, {
      didInject: true,
      keyAliasPrefix: publish.keyAliasPrefix,
      typenameAlias: publish.typenameAlias,
      schema: ctx.schema,
      document: request.document,
      operationName: request.operationName,
    }) as Record<string, any>;
  };

  // Failed non-null roots: strip only; do not publish null stubs.
  if (
    typeof publishFn !== 'function' ||
    Object.keys(ctx.data).length === 0 ||
    mutationRootWouldNullWhole(ctx)
  ) {
    afterPublish();
    return;
  }

  return handleMaybePromise(
    () =>
      publishFn({
        schema: ctx.schema,
        data: ctx.data as Record<string, unknown>,
        publish,
        requestDocument: request.document,
        operationName: request.operationName,
        context: ctx.contextValue,
        variableValues: ctx.variableValues as Record<string, unknown>,
      }),
    afterPublish,
    afterPublish,
  );
}
