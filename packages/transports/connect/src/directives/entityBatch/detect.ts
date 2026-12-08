import {
  batchFieldPathsFromJsonSelection,
  jsonSelectionReferencesOutsideQuotes,
} from '@graphql-mesh/json-selection';

const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

export type ConnectHttpMapping = {
  GET?: string;
  HEAD?: string;
  POST?: string;
  PUT?: string;
  PATCH?: string;
  DELETE?: string;
  headers?: Array<{ name: string; value?: string; from?: string }>;
  body?: string;
  queryParams?: string;
};

export type ConnectBatchArgs = {
  http?: ConnectHttpMapping;
  selection?: string;
  batch?: { maxSize?: number | null };
};

/** All string mappings under `@connect(http:)` that may reference `$batch` / `$this`. */
export function collectConnectHttpMappingStrings(http: ConnectHttpMapping | undefined): string[] {
  if (!http || typeof http !== 'object') {
    return [];
  }
  const out: string[] = [];
  for (const method of HTTP_METHODS) {
    const path = http[method];
    if (typeof path === 'string' && path.trim()) {
      out.push(path);
    }
  }
  if (typeof http.queryParams === 'string' && http.queryParams.trim()) {
    out.push(http.queryParams);
  }
  if (typeof http.body === 'string' && http.body.trim()) {
    out.push(http.body);
  }
  if (Array.isArray(http.headers)) {
    for (const h of http.headers) {
      if (typeof h?.value === 'string' && h.value.trim()) {
        out.push(h.value);
      }
    }
  }
  return out;
}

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
  return [...paths];
}

export function isConnectEntityBatchConnector(connectArgs: ConnectBatchArgs): boolean {
  return connectHttpUsesBatch(connectArgs.http);
}
