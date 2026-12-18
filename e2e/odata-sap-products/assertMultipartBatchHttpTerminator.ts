import type { GatewayPlugin } from '@graphql-hive/gateway';

/**
 * Hive Gateway `onFetch` guard that mirrors SAP Gateway multipart `$batch` parsing:
 * RFC 2046 treats the CRLF before `--boundary` as part of the delimiter, so each
 * bodiless GET `application/http` part must carry its own trailing blank line or the
 * embedded HTTP headers have no terminator (real SAP returns 400; lenient mocks hide it).
 */
export function useAssertMultipartBatchHttpTerminator(): GatewayPlugin {
  return {
    onFetch({ url, options, endResponse }) {
      if (!String(url).includes('/$batch')) return;
      const contentType = headerValue(options?.headers, 'content-type') || '';
      if (!contentType.toLowerCase().includes('multipart/')) return;
      const body = typeof options?.body === 'string' ? options.body : null;
      if (body == null) return;

      const boundary = boundaryOf(contentType);
      if (!boundary) {
        endResponse(
          new Response(
            JSON.stringify({
              error: {
                message: 'multipart $batch Content-Type is missing a boundary',
                code: 'ODATA_BATCH_MIME',
              },
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          ),
        );
        return;
      }

      const failure = findMissingHttpHeaderTerminator(body, boundary);
      if (!failure) return;

      endResponse(
        new Response(
          JSON.stringify({
            error: {
              message: failure,
              code: 'ODATA_BATCH_HTTP_TERMINATOR',
            },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
      );
    },
  };
}

function headerValue(headers: HeadersInit | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return headers.get(name) || undefined;
  }
  if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      if (String(k).toLowerCase() === lower) return String(v);
    }
    return undefined;
  }
  for (const [k, v] of Object.entries(headers as Record<string, string>)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function boundaryOf(contentType: string): string | undefined {
  const m = /boundary="?([^";]+)"?/i.exec(contentType);
  return m?.[1]?.trim();
}

/** Returns an error message when a GET/HEAD part lacks an HTTP header blank line. */
export function findMissingHttpHeaderTerminator(
  body: string,
  boundary: string,
): string | undefined {
  const delim = `--${boundary}`;
  const chunks = body.split(delim).slice(1);
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (chunk.startsWith('--')) break;
    let part = chunk.replace(/^\r\n/, '');
    // RFC 2046: CRLF before the next boundary is delimiter framing, not part body.
    if (part.endsWith('\r\n')) part = part.slice(0, -2);

    const mimeHeaderEnd = part.search(/\r\n\r\n/);
    if (mimeHeaderEnd < 0) {
      return `multipart $batch part ${i} is missing a blank line after MIME headers`;
    }
    const http = part.slice(mimeHeaderEnd + 4);
    const requestLineEnd = http.search(/\r\n/);
    if (requestLineEnd < 0) {
      return `multipart $batch part ${i} has a malformed embedded HTTP request line`;
    }
    const requestLine = http.slice(0, requestLineEnd);
    if (!/^(GET|HEAD)\s/i.test(requestLine)) {
      continue;
    }
    const afterRequestLine = http.slice(requestLineEnd + 2);
    if (!afterRequestLine.includes('\r\n\r\n') && !http.endsWith('\r\n\r\n')) {
      return (
        `multipart $batch GET part ${i} is missing a blank line after HTTP headers ` +
        `(SAP Gateway returns 400; RFC 2046 consumes the CRLF before --boundary)`
      );
    }
  }
  return undefined;
}
