#!/usr/bin/env node
import { createExternalCompositionServer } from './node.js';
import { resolveConfigFromEnv } from './server.js';

const logger = {
  info(message: string) {
    console.log(message);
  },
  error(message: string) {
    console.error(message);
  },
};

let config: ReturnType<typeof resolveConfigFromEnv>;
try {
  config = resolveConfigFromEnv(globalThis.process?.env);
} catch (error) {
  logger.error(error instanceof Error ? error.message : String(error));
  globalThis.process?.exit(1);
}

const server = createExternalCompositionServer({
  ...config,
  logger,
});

server.on('error', error => {
  logger.error(`Server error: ${error.message}`);
  globalThis.process?.exit(1);
});

server.listen(config.port, config.host, () => {
  const address = server.address();
  const displayPort = typeof address === 'object' && address ? address.port : config.port;
  const displayHost = config.host.includes(':') ? `[${config.host}]` : config.host;
  logger.info(
    `Mesh Hive external composition service listening on http://${displayHost}:${displayPort}`,
  );
});

function shutdown(signal: string) {
  logger.info(`Received ${signal}, shutting down...`);
  server.close(err => {
    if (err) {
      logger.error(`Error while closing server: ${err.message}`);
      globalThis.process?.exit(1);
    }
    globalThis.process?.exit(0);
  });
}

globalThis.process?.on('SIGINT', () => shutdown('SIGINT'));
globalThis.process?.on('SIGTERM', () => shutdown('SIGTERM'));
