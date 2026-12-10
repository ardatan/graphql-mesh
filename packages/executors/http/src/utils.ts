import { GraphQLError } from 'graphql';
import { TextEncoder } from '@whatwg-node/fetch';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';

export function createAbortErrorReason() {
  return new Error('Executor was disposed.');
}

export function createGraphQLErrorForAbort(reason: any, extensions?: Record<string, any>) {
  if (reason instanceof GraphQLError) {
    return reason;
  }
  if (reason?.name === 'TimeoutError') {
    return new GraphQLError(reason.message, {
      extensions: {
        http: {
          status: 504,
          ...(extensions?.http || {}),
        },
        code: 'TIMEOUT_ERROR',
        ...(extensions || {}),
      },
      originalError: reason,
    });
  }
  const message =
    reason == null
      ? 'Aborted'
      : typeof reason === 'object' && typeof reason.message === 'string'
        ? reason.message
        : String(reason);
  return new GraphQLError(message, {
    extensions,
    originalError: reason instanceof Error ? reason : undefined,
  });
}

export function createResultForAbort(reason: any, extensions?: Record<string, any>) {
  return {
    errors: [createGraphQLErrorForAbort(reason, extensions)],
  };
}
