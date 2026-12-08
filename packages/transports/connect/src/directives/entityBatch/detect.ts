import {
  batchFieldPathsFromJsonSelection,
  collectConnectHttpMappingStrings,
  jsonSelectionReferencesOutsideQuotes,
  preferBatchLeafPaths,
  type ConnectHttpMapping,
} from '@graphql-mesh/json-selection';

export type ConnectBatchArgs = {
  http?: ConnectHttpMapping;
  selection?: string;
  batch?: { maxSize?: number | null };
};

export function connectHttpUsesBatch(http: ConnectHttpMapping | undefined): boolean {
  return collectConnectHttpMappingStrings(http).some(s =>
    jsonSelectionReferencesOutsideQuotes(s, '$batch'),
  );
}

export function connectHttpUsesThis(http: ConnectHttpMapping | undefined): boolean {
  return collectConnectHttpMappingStrings(http).some(s =>
    jsonSelectionReferencesOutsideQuotes(s, '$this'),
  );
}

/** Key field paths read from `$batch` across path / queryParams / body / headers. */
export function collectConnectBatchKeyPaths(connectArgs: ConnectBatchArgs): string[] {
  const paths = new Set<string>();
  for (const mapping of collectConnectHttpMappingStrings(connectArgs.http)) {
    for (const path of batchFieldPathsFromJsonSelection(mapping)) {
      paths.add(path);
    }
  }
  // Rematch compares key leaves only; prefixes break object identity (`author` vs `author.id`).
  return preferBatchLeafPaths([...paths]);
}

export function isConnectEntityBatchConnector(connectArgs: ConnectBatchArgs): boolean {
  return connectHttpUsesBatch(connectArgs.http);
}
