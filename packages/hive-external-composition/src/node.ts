// eslint-disable-next-line import/no-nodejs-modules
import { createServer, type Server } from 'node:http';
import {
  createExternalCompositionHandler,
  DEFAULT_REQUEST_TIMEOUT_MS,
  type ExternalCompositionServerOptions,
} from './server.js';

/**
 * Create a Node.js `http.Server` serving the feTS / `@whatwg-node/server`
 * external composition handler.
 */
export function createExternalCompositionServer(options: ExternalCompositionServerOptions): Server {
  const handler = createExternalCompositionHandler(options);
  const server = createServer(handler);
  server.requestTimeout = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  return server;
}
