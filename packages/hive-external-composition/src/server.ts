import {
  createRouter,
  Response as FetsResponse,
  HTTPError,
  Type,
  type RouterPlugin,
  type Static,
} from 'fets';
import type { ServerAdapter, ServerAdapterBaseObject } from '@whatwg-node/server';
import { composeSubgraphsForHive, type CompositionFailure } from './compose.js';
import { createSignatureVerifier, SIGNATURE_HEADER_NAME } from './signature.js';

export const DEFAULT_PORT = 3069;
export const DEFAULT_HOST = '0.0.0.0';
export const DEFAULT_MAX_BODY_BYTES = 50 * 1024 * 1024;
export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

export interface ExternalCompositionLogger {
  info(message: string): void;
  error(message: string): void;
}

export interface ExternalCompositionHandlerOptions {
  /** Shared secret configured in Hive Console for `x-hive-signature-256`. */
  secret: string;
  /** Maximum request body size in bytes. @default 52428800 */
  maxBodyBytes?: number;
  /** Logger for startup and error messages. */
  logger?: ExternalCompositionLogger;
}

export interface ExternalCompositionServerOptions extends ExternalCompositionHandlerOptions {
  /** Port to listen on. @default 3069 */
  port?: number;
  /** Host interface to bind. @default '0.0.0.0' */
  host?: string;
  /**
   * Maximum time in milliseconds Node's `server.requestTimeout` allows for
   * receiving the incoming HTTP request (headers and body upload). Does not
   * abort synchronous composition after the request body is received.
   *
   * @default 60000
   */
  requestTimeoutMs?: number;
}

export interface ResolvedEnvConfig {
  secret: string;
  port: number;
  host: string;
  maxBodyBytes: number;
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds maximum size of ${maxBytes} bytes.`);
    this.name = 'PayloadTooLargeError';
  }
}

const textDecoder = new TextDecoder();

const HEALTH_RESPONSE_SCHEMA = Type.Object(
  {
    status: Type.Literal('ok'),
  },
  { additionalProperties: false },
);

const SUBGRAPH_LIST_SCHEMA = Type.Array(
  Type.Object({
    sdl: Type.String({ minLength: 1 }),
    name: Type.String({ minLength: 1 }),
    url: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  }),
  { minItems: 1 },
);

const COMPOSITION_FAILURE_SCHEMA = Type.Object({
  type: Type.Literal('failure'),
  result: Type.Object({
    errors: Type.Array(
      Type.Object({
        message: Type.String(),
        source: Type.Union([Type.Literal('composition'), Type.Literal('graphql')]),
      }),
    ),
  }),
});

const COMPOSITION_SUCCESS_SCHEMA = Type.Object({
  type: Type.Literal('success'),
  result: Type.Object({
    supergraph: Type.String(),
    sdl: Type.String(),
  }),
});

const COMPOSITION_RESPONSE_SCHEMA = Type.Union([
  COMPOSITION_SUCCESS_SCHEMA,
  COMPOSITION_FAILURE_SCHEMA,
]);

export function resolveConfigFromEnv(
  env: Record<string, string | undefined> = globalThis.process?.env ?? {},
): ResolvedEnvConfig {
  const secret = env.SECRET;
  if (!secret || secret.trim().length === 0) {
    throw new Error(
      'Missing required environment variable SECRET. Set SECRET to the shared secret configured in Hive Console.',
    );
  }

  let port = DEFAULT_PORT;
  if (env.PORT !== undefined && env.PORT.trim() !== '') {
    const parsedPort = Number(env.PORT);
    if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
      throw new Error(`Invalid PORT "${env.PORT}". Expected an integer between 0 and 65535.`);
    }
    port = parsedPort;
  }

  const host = env.HOST && env.HOST.trim() !== '' ? env.HOST.trim() : DEFAULT_HOST;

  let maxBodyBytes = DEFAULT_MAX_BODY_BYTES;
  if (env.MAX_BODY_BYTES !== undefined && env.MAX_BODY_BYTES.trim() !== '') {
    const parsedMax = Number(env.MAX_BODY_BYTES);
    if (!Number.isSafeInteger(parsedMax) || parsedMax <= 0) {
      throw new Error(
        `Invalid MAX_BODY_BYTES "${env.MAX_BODY_BYTES}". Expected a positive safe integer.`,
      );
    }
    maxBodyBytes = parsedMax;
  }

  return {
    secret,
    port,
    host,
    maxBodyBytes,
  };
}

async function readRawRequestBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  const body = request.body;
  if (!body) {
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
    return new Uint8Array(buffer);
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new PayloadTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (chunks.length === 0) {
    return new Uint8Array(0);
  }
  if (chunks.length === 1) {
    return chunks[0];
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function formatRequestValidationFailure(error: unknown): CompositionFailure {
  if (error instanceof HTTPError && error.details && typeof error.details === 'object') {
    const details = error.details as {
      errors?: Array<{ path?: string; message?: string }>;
    };
    if (Array.isArray(details.errors) && details.errors.length > 0) {
      return {
        type: 'failure',
        result: {
          errors: details.errors.map(item => {
            const pathPrefix = item.path ? `${item.path}: ` : '';
            const message = item.message || 'Invalid request payload.';
            return {
              message: `Invalid request body (${pathPrefix}${message})`,
              source: 'composition' as const,
            };
          }),
        },
      };
    }
  }

  if (error instanceof SyntaxError) {
    return {
      type: 'failure',
      result: {
        errors: [
          {
            message: `Invalid JSON request body: ${error.message}`,
            source: 'composition',
          },
        ],
      },
    };
  }

  const message = error instanceof Error ? error.message : String(error);
  return {
    type: 'failure',
    result: {
      errors: [{ message, source: 'composition' }],
    },
  };
}

export type ExternalCompositionHandler = ServerAdapter<
  Record<string, unknown>,
  ServerAdapterBaseObject<Record<string, unknown>>
>;

/**
 * Create a portable Fetch API (`@whatwg-node/server` + `fets`) handler for Hive
 * Console external composition. Runs on Node.js, Bun, Deno, Cloudflare Workers,
 * Azure Functions, Google Cloud Functions, and any other Fetch-compatible runtime.
 */
export function createExternalCompositionHandler(
  options: ExternalCompositionHandlerOptions,
): ExternalCompositionHandler {
  const { secret, maxBodyBytes = DEFAULT_MAX_BODY_BYTES, logger } = options;

  if (!secret || secret.trim().length === 0) {
    throw new Error('External composition handler requires a non-empty secret.');
  }

  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0) {
    throw new Error(`Invalid maxBodyBytes "${maxBodyBytes}". Expected a positive safe integer.`);
  }

  const verifySignature = createSignatureVerifier(secret);

  const hmacAndMethodGuardPlugin: RouterPlugin<any, any> = {
    async onRequest({ request, url, fetchAPI, endResponse }) {
      const method = request.method.toUpperCase();
      const pathname = url.pathname;

      if (pathname === '/health') {
        if (method !== 'GET' && method !== 'HEAD') {
          endResponse(
            new fetchAPI.Response('Method Not Allowed', {
              status: 405,
              headers: {
                'content-type': 'text/plain; charset=utf-8',
                allow: 'GET, HEAD',
              },
            }),
          );
        }
        return;
      }

      if (pathname !== '/compose') {
        endResponse(
          new fetchAPI.Response('Not Found', {
            status: 404,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          }),
        );
        return;
      }

      if (method !== 'POST') {
        endResponse(
          new fetchAPI.Response('Method Not Allowed', {
            status: 405,
            headers: {
              'content-type': 'text/plain; charset=utf-8',
              allow: 'POST',
            },
          }),
        );
        return;
      }

      const signature = request.headers.get(SIGNATURE_HEADER_NAME);
      if (signature === null) {
        endResponse(
          new fetchAPI.Response(`Missing signature header '${SIGNATURE_HEADER_NAME}'.`, {
            status: 401,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          }),
        );
        return;
      }

      const contentLengthHeader = request.headers.get('content-length');
      if (contentLengthHeader !== null) {
        const declaredLength = Number(contentLengthHeader);
        if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
          endResponse(
            new fetchAPI.Response(`Request body exceeds maximum size of ${maxBodyBytes} bytes.`, {
              status: 413,
              headers: {
                'content-type': 'text/plain; charset=utf-8',
                connection: 'close',
              },
            }),
          );
          return;
        }
      }

      let rawBytes: Uint8Array;
      try {
        rawBytes = await readRawRequestBytes(request, maxBodyBytes);
      } catch (error) {
        if (error instanceof PayloadTooLargeError) {
          endResponse(
            new fetchAPI.Response(error.message, {
              status: 413,
              headers: {
                'content-type': 'text/plain; charset=utf-8',
                connection: 'close',
              },
            }),
          );
          return;
        }
        throw error;
      }

      const verificationError = await verifySignature(rawBytes, signature);
      if (verificationError === 'ERR_EMPTY_BODY') {
        endResponse(
          new fetchAPI.Response(verificationError, {
            status: 400,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          }),
        );
        return;
      }
      if (verificationError === 'ERR_INVALID_SIGNATURE') {
        endResponse(
          new fetchAPI.Response(verificationError, {
            status: 401,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          }),
        );
        return;
      }

      // Expose the verified raw bytes to feTS's TypeBox JSON validator and route
      // handler without re-reading the already-consumed body stream.
      Object.defineProperty(request, 'json', {
        value: async () => JSON.parse(textDecoder.decode(rawBytes)),
        configurable: true,
      });
    },
  };

  return createRouter<Record<string, unknown>>({
    landingPage: false,
    openAPI: { endpoint: '' },
    swaggerUI: { endpoint: '' },
    plugins: [hmacAndMethodGuardPlugin],
    onError(error) {
      if (error instanceof HTTPError) {
        return FetsResponse.json(formatRequestValidationFailure(error), {
          status: error.status as 400,
          headers: error.headers,
        });
      }
      const message = error instanceof Error ? error.message : String(error);
      logger?.error(`Unhandled request error: ${message}`);
      return FetsResponse.json(
        {
          type: 'failure' as const,
          result: {
            errors: [
              {
                message: 'Internal composition server error.',
                source: 'composition' as const,
              },
            ],
          },
        },
        { status: 500 },
      );
    },
  })
    .route({
      method: 'GET',
      path: '/health',
      schemas: {
        responses: {
          200: HEALTH_RESPONSE_SCHEMA,
        },
      },
      handler: () => FetsResponse.json({ status: 'ok' as const }),
    })
    .route({
      method: 'HEAD',
      path: '/health',
      handler: () =>
        new FetsResponse(null, {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }),
    })
    .route({
      method: 'POST',
      path: '/compose',
      schemas: {
        request: {
          json: SUBGRAPH_LIST_SCHEMA,
        },
        responses: {
          200: COMPOSITION_RESPONSE_SCHEMA,
          400: COMPOSITION_FAILURE_SCHEMA,
        },
      },
      async handler(request) {
        let subgraphs: Static<typeof SUBGRAPH_LIST_SCHEMA>;
        try {
          subgraphs = await request.json();
        } catch (error) {
          return FetsResponse.json(formatRequestValidationFailure(error), { status: 400 });
        }

        const result = composeSubgraphsForHive(subgraphs);
        return FetsResponse.json(result);
      },
    });
}
