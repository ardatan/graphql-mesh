import DataLoader from 'dataloader';
import { GraphQLError } from 'graphql';
import { parseResponse } from 'http-string-parser';
import { joinUrlPreservingPathAmpersands } from 'json-machete';
import { abortSignalAll } from '@graphql-hive/signal';
import type { MeshFetch } from '@graphql-mesh/types';
import { getHeadersObj } from '@graphql-mesh/utils';
import { memoize1 } from '@graphql-tools/utils';
import { Response } from '@whatwg-node/fetch';

export type ODataBatchMode = 'none' | 'json' | 'multipart';

type BatchableFetch = (url: string, init?: RequestInit, context?: any) => Promise<Response>;

/** Microsoft Graph JSON batch limit; safe default for other OData JSON `$batch` endpoints. */
const JSON_BATCH_MAX_REQUESTS = 20;

/**
 * Per-GraphQL-context DataLoader that coalesces Connectors HTTP calls into a single
 * OData `POST /$batch` (json or multipart). Mirrors the legacy `@omnigraph/odata`
 * `getDataloaderFactory` behavior for the transport-connect Connectors path.
 */
/** Default + configurable names that must not cross tenants on outer `/$batch`. */
export function isODataBatchSecurityHeader(
  key: string,
  extraSecurityHeaderNames?: readonly string[],
): boolean {
  const lower = key.toLowerCase();
  if (extraSecurityHeaderNames?.some(n => n.toLowerCase() === lower)) {
    return true;
  }
  if (
    lower === 'authorization' ||
    lower === 'proxy-authorization' ||
    lower === 'cookie' ||
    lower === 'cookie2' ||
    lower === 'api-key' ||
    lower === 'x-api-key' ||
    lower === 'x-auth-token' ||
    lower === 'ocp-apim-subscription-key' ||
    lower === 'ocp-apim-trace'
  ) {
    return true;
  }
  // Gateway / SaaS custom auth headers (subscription keys, tokens, secrets).
  return /(?:^|-)(auth|api-?key|subscription-?key|access-?token|secret|credential)(?:-|$)/i.test(
    lower,
  );
}

export function createODataBatchFetch(opts: {
  fetchFn: MeshFetch;
  endpoint: string;
  batchMode: ODataBatchMode;
  /** Extra header names treated like credentials for batch partitioning / outer forward. */
  securityHeaderNames?: readonly string[];
}): BatchableFetch {
  const { fetchFn, endpoint, batchMode, securityHeaderNames } = opts;
  if (!batchMode || batchMode === 'none' || !endpoint) {
    return (url, init, context) => fetchFn(url, init as any, context) as Promise<Response>;
  }

  const endpointNormalized = endpoint.replace(/\/+$/, '');

  const forwardSingle = async (request: Request, context: any) =>
    fetchFn(
      request.url,
      {
        method: request.method,
        body: request.body ? await request.text() : undefined,
        headers: getHeadersObj(request.headers),
        signal: request.signal,
      },
      context,
    ) as Promise<Response>;

  const isSecuritySensitiveHeader = (key: string): boolean =>
    isODataBatchSecurityHeader(key, securityHeaderNames);

  const authHeadersFromRequest = (request: Request): Record<string, string> => {
    const headers: Record<string, string> = {};
    request.headers?.forEach((value, key) => {
      if (isSecuritySensitiveHeader(key)) {
        headers[key] = value;
      }
    });
    return headers;
  };

  /** Stable fingerprint so requests with different credentials never share one batch. */
  const securityHeaderFingerprint = (request: Request): string => {
    const pairs: string[] = [];
    request.headers?.forEach((value, key) => {
      if (isSecuritySensitiveHeader(key)) {
        pairs.push(`${key.toLowerCase()}=${value}`);
      }
    });
    pairs.sort();
    return pairs.join('\n');
  };

  // Same as batch-execute mergeRequests: abortSignalAll handles [] / single-signal.
  const batchSignal = (requests: readonly Request[]): AbortSignal | undefined =>
    abortSignalAll(requests.map(r => r.signal));

  /**
   * DataLoader keys only by GraphQL context, so partition by security headers before
   * POSTing `/$batch`. Outer batch auth comes from that partition's requests only.
   */
  async function mapBySecurityGroup(
    requests: readonly Request[],
    runGroup: (group: readonly Request[]) => Promise<Response[]>,
  ): Promise<Response[]> {
    if (requests.length <= 1) {
      return runGroup(requests);
    }
    const groups = new Map<string, { indices: number[]; reqs: Request[] }>();
    for (let i = 0; i < requests.length; i++) {
      const key = securityHeaderFingerprint(requests[i]);
      let group = groups.get(key);
      if (!group) {
        group = { indices: [], reqs: [] };
        groups.set(key, group);
      }
      group.indices.push(i);
      group.reqs.push(requests[i]);
    }
    if (groups.size === 1) {
      return runGroup(requests);
    }
    // Run partitions independently so one auth group's failure does not skip others.
    const results: Array<Response | Error> = new Array(requests.length);
    await Promise.all(
      [...groups.values()].map(async group => {
        try {
          const groupResults = await runGroup(group.reqs);
          for (let j = 0; j < group.indices.length; j++) {
            results[group.indices[j]] = groupResults[j];
          }
        } catch (err) {
          const error = err instanceof Error ? err : new Error(String(err));
          for (const idx of group.indices) {
            results[idx] = error;
          }
        }
      }),
    );
    return results as Response[];
  }

  /**
   * Relative request-target vs the `/$batch` URL (OData 4.0 / SAP multipart `$batch`).
   * Must NOT start with `/`: RFC 3986 absolute-path refs resolve at the host root
   * (`/Product('x')` → `http://host/Product('x')`), not under the service root.
   */
  const relativeRequestUrl = (absoluteUrl: string): string => {
    let relative = absoluteUrl.startsWith(endpointNormalized)
      ? absoluteUrl.slice(endpointNormalized.length)
      : absoluteUrl.replace(endpoint, '');
    if (/^https?:\/\//i.test(relative)) {
      return relative;
    }
    relative = relative.replace(/^\/+/, '');
    return relative || '.';
  };

  async function sendMultipartBatch(
    requests: readonly Request[],
    context: any,
  ): Promise<Response[]> {
    // Skip /$batch for a lone request - cheaper and keeps simple mocks working.
    if (requests.length === 1) {
      return [await forwardSingle(requests[0], context)];
    }
    // OData multipart MIME uses CRLF (SAP S/4 rejects LF-only batch bodies).
    const crlf = '\r\n';
    let requestBody = '';
    const requestBoundary = 'batch_' + Date.now();
    for (const requestIndex in requests) {
      requestBody += `--${requestBoundary}${crlf}`;
      const request = requests[requestIndex];
      requestBody += `Content-Type: application/http${crlf}`;
      requestBody += `Content-Transfer-Encoding: binary${crlf}`;
      requestBody += `Content-ID: ${requestIndex}${crlf}${crlf}`;
      const requestTarget = relativeRequestUrl(request.url);
      requestBody += `${request.method} ${requestTarget} HTTP/1.1${crlf}`;
      let hasHost = false;
      request.headers?.forEach((_value, key) => {
        if (key.toLowerCase() === 'host') hasHost = true;
      });
      if (!hasHost) {
        try {
          requestBody += `Host: ${new URL(request.url).host}${crlf}`;
        } catch {
          // Ignore malformed absolute URLs; relative targets still go out.
        }
      }
      request.headers?.forEach((value, key) => {
        requestBody += `${key}: ${value}${crlf}`;
      });
      if (request.body) {
        const bodyAsStr = await request.text();
        requestBody += `Content-Length: ${bodyAsStr.length}${crlf}`;
        // Empty line terminates embedded HTTP headers before the body (RFC 9112).
        requestBody += crlf;
        requestBody += bodyAsStr;
      } else {
        // Empty line terminates embedded HTTP headers for bodiless GET/HEAD.
        // Required: RFC 2046 treats the CRLF before the next `--boundary` as part of
        // the MIME delimiter, not the part body. Without this extra blank line, a
        // standards-compliant parser (SAP Gateway) sees no header terminator and
        // returns 400; lenient mocks that keep the boundary preamble CRLF hide it.
        requestBody += crlf;
      }
      // CRLF that precedes the next MIME boundary (delimiter framing, not part body).
      requestBody += crlf;
    }
    requestBody += `--${requestBoundary}--${crlf}`;
    const batchHeaders: Record<string, string> = {
      'content-type': `multipart/mixed;boundary=${requestBoundary}`,
      ...authHeadersFromRequest(requests[0]),
    };
    const batchResponse = await fetchFn(
      joinUrlPreservingPathAmpersands(endpointNormalized, '$batch'),
      {
        method: 'POST',
        body: requestBody,
        headers: batchHeaders,
        signal: batchSignal(requests),
      },
      context,
    );
    const contentType = batchResponse.headers.get('content-type') || '';
    if (contentType.includes('json')) {
      const batchResponseJson = await batchResponse.json();
      return handleBatchJsonResults(batchResponseJson, requests);
    }
    const batchResponseText = await batchResponse.text();
    const responseLines = batchResponseText.split('\n');
    // Trim CR left by CRLF splitting so boundary matching stays exact.
    const responseBoundary = (responseLines[0] || '').replace(/\r$/, '');
    const actualResponse = responseLines.slice(1, responseLines.length - 2).join('\n');
    const responseTextArr = actualResponse.split(responseBoundary);
    return responseTextArr.map(responseTextWithContentHeader => {
      // MIME part headers end at the first blank line; keep the embedded HTTP response intact.
      const normalized = responseTextWithContentHeader.replace(/^\r?\n/, '');
      const headerEnd = normalized.search(/\r?\n\r?\n/);
      const responseText =
        headerEnd === -1 ? normalized : normalized.slice(headerEnd).replace(/^\r?\n\r?\n/, '');
      const { body, headers, statusCode, statusMessage } = parseResponse(responseText);
      return new Response(body, {
        headers,
        status: parseInt(statusCode, 10),
        statusText: statusMessage,
      });
    });
  }

  async function sendJsonBatch(requests: readonly Request[], context: any): Promise<Response[]> {
    // Skip /$batch for a lone request - cheaper and keeps simple mocks working.
    if (requests.length === 1) {
      return [await forwardSingle(requests[0], context)];
    }
    // Microsoft Graph caps JSON batch at 20 requests - split larger queues.
    if (requests.length > JSON_BATCH_MAX_REQUESTS) {
      const results: Response[] = [];
      for (let i = 0; i < requests.length; i += JSON_BATCH_MAX_REQUESTS) {
        const chunk = requests.slice(i, i + JSON_BATCH_MAX_REQUESTS);
        results.push(...(await sendJsonBatch(chunk, context)));
      }
      return results;
    }
    const batchResponse = await fetchFn(
      joinUrlPreservingPathAmpersands(endpointNormalized, '$batch'),
      {
        method: 'POST',
        body: JSON.stringify({
          requests: await Promise.all(
            requests.map(async (request, index) => {
              const id = index.toString();
              const url = request.url.startsWith(endpointNormalized)
                ? request.url.slice(endpointNormalized.length) || '/'
                : request.url.replace(endpoint, '');
              const method = request.method;
              const headers: Record<string, string> = {};
              request.headers?.forEach((value, key) => {
                headers[key] = value;
              });
              let body: unknown;
              if (request.body) {
                try {
                  body = await request.json();
                } catch {
                  body = await request.text();
                }
              }
              return { id, url, method, body, headers };
            }),
          ),
        }),
        headers: {
          'content-type': 'application/json',
          ...authHeadersFromRequest(requests[0]),
        },
        signal: batchSignal(requests),
      },
      context,
    );
    const batchResponseJson = await batchResponse.json();
    return handleBatchJsonResults(batchResponseJson, requests);
  }

  // `cache: false` — each `load()` uses a new Request object as the key; caching
  // those keys forever would leak memory for the process-lifetime noContext loader.
  const multipartFactory = (context: any) =>
    new DataLoader<Request, Response>(
      async requests => mapBySecurityGroup(requests, group => sendMultipartBatch(group, context)),
      { cache: false },
    );

  const jsonFactory = (context: any) =>
    new DataLoader<Request, Response>(
      async requests => mapBySecurityGroup(requests, group => sendJsonBatch(group, context)),
      { cache: false },
    );

  const factory = batchMode === 'multipart' ? multipartFactory : jsonFactory;
  const getLoader = memoize1(factory);
  // Stable fallback - `context ?? {}` would allocate a new object per call and
  // defeat DataLoader coalescing across sibling @connect resolvers.
  const noContextKey = Object.freeze({});

  return async (url, init, context) => {
    const request = new Request(url, init);
    return getLoader(context ?? noContextKey).load(request);
  };
}

function handleBatchJsonResults(batchResponseJson: any, requests: readonly Request[]) {
  if (batchResponseJson && typeof batchResponseJson === 'object' && 'error' in batchResponseJson) {
    throw new GraphQLError(batchResponseJson.error.message, {
      extensions: batchResponseJson.error,
    });
  }
  if (!batchResponseJson || !('responses' in batchResponseJson)) {
    throw new GraphQLError(
      batchResponseJson?.ExceptionMessage ||
        batchResponseJson?.Message ||
        `Batch Request didn't return a valid response.`,
      {
        extensions: batchResponseJson,
      },
    );
  }
  return requests.map((_req, index) => {
    const responseObj = batchResponseJson.responses.find((res: any) => res.id === index.toString());
    return Response.json(responseObj?.body ?? null, {
      status: responseObj?.status ?? 500,
      headers: responseObj?.headers,
    });
  });
}
