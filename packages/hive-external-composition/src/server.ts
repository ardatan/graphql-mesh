// eslint-disable-next-line import/no-nodejs-modules
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { composeSubgraphsForHive, type HiveSubgraphInput } from './compose.js';
import { SIGNATURE_HEADER_NAME, verifyHiveSignature } from './signature.js';

export const DEFAULT_PORT = 3069;
export const DEFAULT_HOST = '0.0.0.0';
export const DEFAULT_MAX_BODY_BYTES = 50 * 1024 * 1024;
export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

export interface ExternalCompositionLogger {
  info(message: string): void;
  error(message: string): void;
}

export interface ExternalCompositionServerOptions {
  /** Shared secret configured in Hive Console for `x-hive-signature-256`. */
  secret: string;
  /** Port to listen on. @default 3069 */
  port?: number;
  /** Host interface to bind. @default '0.0.0.0' */
  host?: string;
  /** Maximum request body size in bytes. @default 52428800 */
  maxBodyBytes?: number;
  /** Per-request timeout in milliseconds. @default 60000 */
  requestTimeoutMs?: number;
  /** Logger for startup and error messages. */
  logger?: ExternalCompositionLogger;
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
    if (!Number.isInteger(parsedMax) || parsedMax <= 0) {
      throw new Error(
        `Invalid MAX_BODY_BYTES "${env.MAX_BODY_BYTES}". Expected a positive integer.`,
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

function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(error);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) {
        return;
      }
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        req.pause();
        fail(new PayloadTooLargeError(maxBytes));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(Buffer.concat(chunks, totalBytes));
    });

    req.on('error', err => fail(err instanceof Error ? err : new Error(String(err))));
    req.on('aborted', () => fail(new Error('Request stream aborted.')));
  });
}

function sendText(
  res: ServerResponse,
  statusCode: number,
  body: string,
  extraHeaders?: Record<string, string>,
) {
  res.writeHead(statusCode, {
    'content-type': 'text/plain; charset=utf-8',
    ...extraHeaders,
  });
  res.end(body);
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body, 'utf8')),
  });
  res.end(body);
}

export function createExternalCompositionHandler(
  options: Pick<ExternalCompositionServerOptions, 'secret' | 'maxBodyBytes' | 'logger'>,
): (req: IncomingMessage, res: ServerResponse) => void {
  const { secret, maxBodyBytes = DEFAULT_MAX_BODY_BYTES, logger } = options;

  if (!secret) {
    throw new Error('External composition handler requires a non-empty secret.');
  }

  return (req: IncomingMessage, res: ServerResponse) => {
    handleRequest(req, res, { secret, maxBodyBytes, logger }).catch(error => {
      const message = error instanceof Error ? error.message : String(error);
      logger?.error(`Unhandled request error: ${message}`);
      if (!res.headersSent) {
        sendJson(res, 500, {
          type: 'failure',
          result: {
            errors: [{ message: 'Internal composition server error.', source: 'composition' }],
          },
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  };
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: {
    secret: string;
    maxBodyBytes: number;
    logger?: ExternalCompositionLogger;
  },
): Promise<void> {
  const method = (req.method ?? 'GET').toUpperCase();
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;

  if (pathname === '/health') {
    if (method === 'HEAD') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end();
      return;
    }
    if (method === 'GET') {
      sendJson(res, 200, { status: 'ok' });
      return;
    }
    sendText(res, 405, 'Method Not Allowed', { allow: 'GET, HEAD' });
    return;
  }

  if (pathname === '/compose') {
    if (method !== 'POST') {
      sendText(res, 405, 'Method Not Allowed', { allow: 'POST' });
      return;
    }

    const rawSignature = req.headers[SIGNATURE_HEADER_NAME];
    const signature = Array.isArray(rawSignature) ? rawSignature[0] : rawSignature;
    if (signature === undefined) {
      sendText(res, 401, `Missing signature header '${SIGNATURE_HEADER_NAME}'.`);
      return;
    }

    const contentLengthHeader = req.headers['content-length'];
    if (typeof contentLengthHeader === 'string') {
      const declaredLength = Number(contentLengthHeader);
      if (Number.isFinite(declaredLength) && declaredLength > options.maxBodyBytes) {
        sendText(res, 413, `Request body exceeds maximum size of ${options.maxBodyBytes} bytes.`, {
          connection: 'close',
        });
        return;
      }
    }

    let rawBody: Buffer;
    try {
      rawBody = await readRawBody(req, options.maxBodyBytes);
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        sendText(res, 413, error.message, { connection: 'close' });
        return;
      }
      throw error;
    }

    const verificationError = verifyHiveSignature({
      body: rawBody,
      signature,
      secret: options.secret,
    });
    if (verificationError === 'ERR_EMPTY_BODY') {
      sendText(res, 400, verificationError);
      return;
    }
    if (verificationError === 'ERR_INVALID_SIGNATURE') {
      sendText(res, 401, verificationError);
      return;
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawBody.toString('utf8'));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 400, {
        type: 'failure',
        result: {
          errors: [{ message: `Invalid JSON request body: ${message}`, source: 'composition' }],
        },
      });
      return;
    }

    if (!Array.isArray(parsedBody)) {
      sendJson(res, 400, {
        type: 'failure',
        result: {
          errors: [
            {
              message: 'Expected request body to be a JSON array of subgraphs.',
              source: 'composition',
            },
          ],
        },
      });
      return;
    }

    const result = composeSubgraphsForHive(parsedBody as HiveSubgraphInput[]);
    sendJson(res, 200, result);
    return;
  }

  sendText(res, 404, 'Not Found');
}

export function createExternalCompositionServer(options: ExternalCompositionServerOptions): Server {
  const server = createServer(createExternalCompositionHandler(options));
  server.requestTimeout = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  return server;
}
