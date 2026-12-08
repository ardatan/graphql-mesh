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

/** All string mappings under `@connect(http:)` that may reference `$batch` / `$this`. */
export function collectConnectHttpMappingStrings(
  http: ConnectHttpMapping | Record<string, unknown> | undefined,
): string[] {
  if (!http || typeof http !== 'object') {
    return [];
  }
  const out: string[] = [];
  for (const method of HTTP_METHODS) {
    const path = (http as Record<string, unknown>)[method];
    if (typeof path === 'string' && path.trim()) {
      out.push(path);
    }
  }
  const queryParams = (http as ConnectHttpMapping).queryParams;
  if (typeof queryParams === 'string' && queryParams.trim()) {
    out.push(queryParams);
  }
  const body = (http as ConnectHttpMapping).body;
  if (typeof body === 'string' && body.trim()) {
    out.push(body);
  }
  const headers = (http as ConnectHttpMapping).headers;
  if (Array.isArray(headers)) {
    for (const h of headers) {
      if (h && typeof h === 'object' && typeof h.value === 'string' && h.value.trim()) {
        out.push(h.value);
      }
    }
  }
  return out;
}
