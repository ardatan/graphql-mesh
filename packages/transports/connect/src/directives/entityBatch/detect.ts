import {
  batchFieldPathsFromConnectHttp,
  connectHttpMappingReferencesVar,
  preferBatchLeafPaths,
  type ConnectHttpMapping,
} from '@graphql-mesh/json-selection';

export type ConnectBatchArgs = {
  http?: ConnectHttpMapping;
  selection?: string;
  batch?: { maxSize?: number | null };
};

export function connectHttpUsesBatch(http: ConnectHttpMapping | undefined): boolean {
  return connectHttpMappingReferencesVar(http, '$batch');
}

export function connectHttpUsesThis(http: ConnectHttpMapping | undefined): boolean {
  return connectHttpMappingReferencesVar(http, '$this');
}

/** Key field paths read from `$batch` across path / queryParams / body / headers. */
export function collectConnectBatchKeyPaths(connectArgs: ConnectBatchArgs): string[] {
  // Rematch compares key leaves only; prefixes break object identity (`author` vs `author.id`).
  return preferBatchLeafPaths(batchFieldPathsFromConnectHttp(connectArgs.http));
}

export function isConnectEntityBatchConnector(connectArgs: ConnectBatchArgs): boolean {
  return connectHttpUsesBatch(connectArgs.http);
}
