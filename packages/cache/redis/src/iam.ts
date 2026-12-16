// inspired by https://github.com/redis/ioredis/issues/1738#issuecomment-1969925020

import * as ioredis from 'ioredis';
import type {
  AbstractConnector,
  Cluster,
  Redis,
  RedisOptions,
  StandaloneConnectionOptions,
} from 'ioredis';
import { type Logger } from '@graphql-hive/logger';
import type { YamlConfig } from '@graphql-mesh/types';

const AbstractConnectorClass =
  // @ts-expect-error ioredis is CJS-only and reassigns module.exports, which breaks Node.js static
  // named export analysis for ESM interop - AbstractConnector named import resolves to undefined
  // at runtime; access it via the default import (which is the CJS module.exports object) instead
  (ioredis.AbstractConnector ?? ioredis.default.AbstractConnector) as typeof AbstractConnector;

export type IamAuthConfig = NonNullable<YamlConfig.RedisIamAuthConfig>;

type ErrorEmitter = (type: string, err: Error) => void;
type ConnectResult = ReturnType<AbstractConnector['connect']>;

// options shape passed through ioredis to our connector
interface IamTokenConnectorOptions extends StandaloneConnectionOptions {
  tokenConnector: {
    redisRef: { current: Redis | null };
    getToken: () => Promise<string>;
  };
}

// ioredis passes the entire options object to `new Connector(options)` (Redis.js line 57),
// so we smuggle tokenConnector through RedisOptions to make it available inside IamTokenConnector
export interface IamRedisOptions extends RedisOptions {
  tokenConnector: IamTokenConnectorOptions['tokenConnector'];
}

// IamTokenConnector extends the public AbstractConnector and replicates StandaloneConnector's
// TCP/TLS connection logic so we avoid importing the non-exported deep internal path
// ioredis/built/connectors/StandaloneConnector which is not resolvable in strict ESM.
class IamTokenConnector extends AbstractConnectorClass {
  private redisRef: { current: Redis | null };
  private getToken: () => Promise<string>;
  private options: IamTokenConnectorOptions;

  // ioredis calls Connector as `new (options: unknown)` so the parameter must be unknown here
  constructor(options: unknown) {
    const opts = options as IamTokenConnectorOptions;
    super(opts.disconnectTimeout ?? 2000);
    this.options = opts;
    this.redisRef = opts.tokenConnector.redisRef;
    this.getToken = opts.tokenConnector.getToken;
  }

  override async connect(emitter: ErrorEmitter): ConnectResult {
    const token = await this.getToken();

    const condition = this.redisRef.current?.condition;
    if (!condition) throw new Error('expected redis.condition to be set at this point');

    if (condition.auth === undefined || typeof condition.auth === 'string') {
      condition.auth = token;
    } else if (Array.isArray(condition.auth)) {
      condition.auth = [condition.auth[0], token];
    }

    return this.createStream(emitter);
  }

  // replicates StandaloneConnector.connect() TCP/TLS stream creation
  private createStream(_emitter: ErrorEmitter): ConnectResult {
    const { options } = this;
    this.connecting = true;

    const { promise, resolve, reject } = Promise.withResolvers<Awaited<ConnectResult>>();
    globalThis.process?.nextTick(async () => {
      if (!this.connecting) {
        reject(new Error('Connection is closed.'));
        return;
      }
      try {
        if (options.tls) {
          // eslint-disable-next-line import/no-nodejs-modules
          const { connect } = await import('node:tls');
          // ioredis 6.1 widened tls to TLSProfileName | ConnectionOptions; Redis.resolveTLSProfile
          // runs before Connector construction so the value is an object at runtime. Narrow for
          // spreads (TS2698) when the union still includes the profile string.
          const tlsOptions = typeof options.tls === 'string' ? {} : options.tls;
          if (options.path) {
            this.stream = connect({ ...tlsOptions, path: options.path });
          } else {
            this.stream = connect({
              ...tlsOptions,
              port: options.port ?? 6380,
              host: options.host,
            });
          }
        } else {
          // eslint-disable-next-line import/no-nodejs-modules
          const { createConnection } = await import('node:net');
          if (options.path) {
            this.stream = createConnection({ path: options.path });
          } else {
            this.stream = createConnection({
              port: options.port ?? 6379,
              host: options.host,
              family: options.family,
            });
          }
        }
      } catch (err) {
        reject(err);
        return;
      }
      this.stream.once('error', err => {
        this.firstError = err;
      });
      resolve(this.stream);
    });
    return promise;
  }
}

// generates a short-lived SigV4 presigned token for ElastiCache/MemoryDB IAM auth.
// returns the signed URL without protocol prefix - that's the auth password.
export async function generateIamToken(cfg: IamAuthConfig): Promise<string> {
  const { SignatureV4 } = await import('@smithy/signature-v4').catch(() => {
    throw new Error(
      'Missing dependency: install @smithy/signature-v4 to use Redis IAM authentication',
    );
  });

  const { fromNodeProviderChain } = await import('@aws-sdk/credential-providers').catch(() => {
    throw new Error(
      'Missing dependency: install @aws-sdk/credential-providers to use Redis IAM authentication',
    );
  });

  // @aws-crypto/sha256-js is required - the hand-rolled node:crypto impl produces
  // tokens that fail AUTH on subsequent connections (WRONGPASS) due to subtle
  // differences in how Smithy feeds HMAC keys as Uint8Array vs Buffer
  const { Sha256 } = await import('@aws-crypto/sha256-js').catch(() => {
    throw new Error(
      'Missing dependency: install @aws-crypto/sha256-js to use Redis IAM authentication',
    );
  });

  const { formatUrl } = await import('@aws-sdk/util-format-url').catch(() => {
    throw new Error(
      'Missing dependency: install @aws-sdk/util-format-url to use Redis IAM authentication',
    );
  });

  const { HttpRequest } = await import('@smithy/protocol-http').catch(() => {
    throw new Error(
      'Missing dependency: install @smithy/protocol-http to use Redis IAM authentication',
    );
  });

  const service = cfg.serviceName ?? 'elasticache';
  const expirySeconds = cfg.tokenExpirySeconds ?? 900;

  const signer = new SignatureV4({
    credentials: fromNodeProviderChain(),
    region: cfg.region,
    service,
    sha256: Sha256,
  });

  const request = new HttpRequest({
    method: 'GET',
    protocol: 'http:',
    hostname: cfg.clusterName,
    path: '/',
    headers: { host: cfg.clusterName },
    query: {
      Action: 'connect',
      User: cfg.userId,
    },
  });

  const signed = await signer.presign(request, {
    expiresIn: expirySeconds,
    signingDate: new Date(),
  });

  // formatUrl encodes query values exactly once (important for X-Amz-Security-Token)
  return formatUrl(signed).replace(/^https?:\/\//, '');
}

export function buildIamRedisOptions(
  base: RedisOptions,
  cfg: IamAuthConfig,
  redisRef: { current: Redis | null },
): IamRedisOptions {
  return {
    ...base,
    tokenConnector: {
      redisRef,
      getToken: () => generateIamToken(cfg),
    },
    Connector: IamTokenConnector,
  };
}

// standalone mode has no periodic refresh like the cluster path below, so condition.auth can
// go stale (>tokenExpirySeconds old) across a long idle period and get replayed verbatim on the
// next reconnect before IamTokenConnector.connect() regenerates it, causing a one-time WRONGPASS.
// mirror the cluster strategy: refresh on an interval and push the new token onto the live
// connection's condition.auth so a stale token is never sitting there waiting to be reused.
export function setupIamAuthRefreshForStandalone(
  redisRef: { current: Redis | null },
  cfg: IamAuthConfig,
  username: string | undefined,
  log?: Logger,
): ReturnType<typeof setInterval> {
  const expiryMs = (cfg.tokenExpirySeconds ?? 900) * 1000;
  const refreshIntervalMs = expiryMs * 0.8;

  return setInterval(() => {
    generateIamToken(cfg)
      .then(token => {
        const condition = redisRef.current?.condition;
        if (condition != null) {
          condition.auth = username ? [username, token] : token;
        }
      })
      .catch(err => {
        log?.error('Failed to refresh IAM token for Redis:', err);
      });
  }, refreshIntervalMs);
}

// cluster mode: ioredis does not support per-node credential providers, so we use a different
// strategy. we install a password getter on redisOptions so every new node connection reads
// the latest token. we also refresh via setInterval at 80% of token expiry.
//
// lazyConnect on a Redis.Cluster only defers user commands - ioredis still performs slot
// discovery (connects to startup nodes) immediately on construction. the token must therefore
// be ready before cluster.connect() is called, which is why this function is async and the
// caller must await it before issuing any commands.
export async function setupIamAuthForCluster(
  cluster: Cluster,
  redisOptions: RedisOptions,
  cfg: IamAuthConfig,
  username: string | undefined,
  log?: Logger,
): Promise<ReturnType<typeof setInterval>> {
  const expiryMs = (cfg.tokenExpirySeconds ?? 900) * 1000;
  const refreshIntervalMs = expiryMs * 0.8;
  let currentToken = '';

  // since ioredis 6 the connection pool creates node connections from its own copy of
  // redisOptions, so the getter must go on that copy too. connectionPool is ts-private only
  const poolOptions = (cluster as unknown as { connectionPool?: { redisOptions?: RedisOptions } })
    .connectionPool?.redisOptions;
  // password getter - called each time ioredis sets condition.auth on a new node connection
  for (const target of new Set([redisOptions, poolOptions].filter(Boolean))) {
    Object.defineProperty(target, 'password', {
      get: () => currentToken,
      set: (v: string) => {
        currentToken = v;
      },
      enumerable: true,
      configurable: true,
    });
  }

  const refreshToken = async () => {
    currentToken = await generateIamToken(cfg);
    // also update existing nodes because ioredis rebuilds condition.auth from options.password
    // before reconnecting
    for (const node of cluster.nodes()) {
      node.options.password = currentToken;
      if (node.condition != null) {
        node.condition.auth = username ? [username, currentToken] : currentToken;
      }
    }
  };

  // await the initial token so it is set before cluster.connect() triggers slot discovery
  // a failed first token must not prevent the refresh timer from starting, otherwise the
  // cluster would never get a token and never recover
  await refreshToken().catch(err => {
    log?.error('Failed to get the first IAM token for Redis cluster:', err);
  });

  const timer = setInterval(() => {
    refreshToken().catch(err => {
      log?.error('Failed to refresh IAM token for Redis cluster:', err);
    });
  }, refreshIntervalMs);

  return timer;
}
