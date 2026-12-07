import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import {
  STITCH_PUBLISH_DONE,
  STITCH_PUBLISH_RESULT,
  type StitchPublishResultFn,
} from '../plan/pubsubPublishPlan.js';
import type { BackboneExecutionContext, StitchPlan } from '../types.js';
import { stripInjectedPubSubKeys } from './stripInjectedPubsubKeys.js';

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

  const publishFn = (ctx.contextValue as Record<symbol, unknown> | null | undefined)?.[
    STITCH_PUBLISH_RESULT
  ] as StitchPublishResultFn | undefined;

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

  if (typeof publishFn !== 'function' || Object.keys(ctx.data).length === 0) {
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

/** Mark an ExecutionResult so fusion wrap skips legacy publish/strip. */
export function markStitchPublishDone(result: ExecutionResult): ExecutionResult {
  Object.defineProperty(result, STITCH_PUBLISH_DONE, {
    value: true,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return result;
}

export function isStitchPublishDone(result: unknown): boolean {
  return (
    result != null &&
    typeof result === 'object' &&
    STITCH_PUBLISH_DONE in (result as object) &&
    (result as Record<symbol, unknown>)[STITCH_PUBLISH_DONE] === true
  );
}
