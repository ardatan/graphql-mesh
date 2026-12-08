import { GraphQLError } from 'graphql';
import { selectionIncludesOutputPath, validateBatchMaxSize } from '@graphql-mesh/json-selection';
import {
  collectConnectBatchKeyPaths,
  connectHttpUsesBatch,
  connectHttpUsesThis,
  type ConnectBatchArgs,
} from './detect.js';

/**
 * Process-time checks for type-level `@connect` entity batch mappings.
 * Field-level `$batch` is rejected (Connectors: `$batch` only on types).
 */
export function validateConnectEntityBatchArgs(
  connectArgs: ConnectBatchArgs,
  locationLabel: string,
  opts: { onType: boolean },
): void {
  const usesBatch = connectHttpUsesBatch(connectArgs.http);
  if (!usesBatch) {
    if (connectArgs.batch != null && connectArgs.batch.maxSize != null) {
      throw new GraphQLError(
        `@connect on ${locationLabel} sets batch.maxSize without using $batch in http mappings`,
        { extensions: { code: 'CONNECT_BATCH_WITHOUT_BATCH_VAR' } },
      );
    }
    return;
  }

  if (!opts.onType) {
    throw new GraphQLError(
      `@connect on ${locationLabel} uses $batch but $batch is only valid on type-level @connect`,
      { extensions: { code: 'CONNECT_BATCH_ON_FIELD' } },
    );
  }

  if (connectHttpUsesThis(connectArgs.http)) {
    throw new GraphQLError(
      `@connect on ${locationLabel} uses both $batch and $this, which is not allowed`,
      { extensions: { code: 'CONNECT_BATCH_AND_THIS' } },
    );
  }

  const keyPaths = collectConnectBatchKeyPaths(connectArgs);
  if (!keyPaths.length) {
    throw new GraphQLError(
      `@connect on ${locationLabel} uses $batch without a scalar key path (e.g. $batch.id)`,
      { extensions: { code: 'CONNECT_BATCH_KEY_MISSING' } },
    );
  }

  const selection = connectArgs.selection ?? '';
  for (const path of keyPaths) {
    // Require the selected *output* path (aliases / nesting), not a source-side name hit.
    if (!selectionIncludesOutputPath(selection, path)) {
      throw new GraphQLError(
        `@connect on ${locationLabel} batch key "${path}" is not reflected in selection`,
        { extensions: { code: 'CONNECT_BATCH_KEY_NOT_IN_SELECTION' } },
      );
    }
  }

  const maxSizeError = validateBatchMaxSize(connectArgs.batch?.maxSize);
  if (maxSizeError) {
    throw new GraphQLError(`@connect on ${locationLabel} ${maxSizeError}`, {
      extensions: { code: 'CONNECT_BATCH_MAX_SIZE_INVALID' },
    });
  }
}
