import { Store, useRateLimiter, type Identity } from '@envelop/rate-limiter';
import { process } from '@graphql-mesh/cross-helpers';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import type { KeyValueCache, MeshPlugin, YamlConfig } from '@graphql-mesh/types';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';

class RateLimitMeshStore extends Store {
  constructor(private cache: KeyValueCache) {
    super();
  }

  getForIdentity(identity: Identity): Promise<number[]> | number[] {
    return handleMaybePromise(
      () => this.cache.get(`rate-limit:${identity.contextIdentity}:${identity.fieldIdentity}`),
      value => value || [],
    );
  }

  setForIdentity(identity: Identity, timestamps: number[], windowMs: number) {
    return this.cache.set(
      `rate-limit:${identity.contextIdentity}:${identity.fieldIdentity}`,
      timestamps,
      { ttl: windowMs / 1000 },
    ) as Promise<void>;
  }
}

function defaultIdentify(context: any): string {
  return (
    context.headers?.authorization ||
    context.request?.headers?.get?.('authorization') ||
    context.req?.socket?.remoteAddress ||
    context.req?.connection?.remoteAddress ||
    context.req?.ip ||
    context.request?.headers?.get?.('x-forwarded-for') ||
    context.headers?.['x-forwarded-for'] ||
    context.headers?.host ||
    'unknown'
  );
}

function buildInterpolatorData(
  context: any,
  args: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) {
  return {
    context,
    env: process.env,
    args,
    ...extra,
  };
}

export default function useMeshRateLimit({
  config,
  cache,
}: YamlConfig.RateLimitPluginConfig & {
  cache: KeyValueCache;
}): MeshPlugin<any> {
  return useRateLimiter({
    identifyFn: (context: any) => defaultIdentify(context),
    store: new RateLimitMeshStore(cache),
    interpolateMessage: (message, identifier, params) =>
      stringInterpolator.parse(
        message,
        buildInterpolatorData(params.context, params.args ?? {}, {
          ...params,
          id: identifier,
          $id: identifier,
          identifier,
        }),
      ),
    configByField: config.map(origConfig => {
      const message =
        origConfig.message ??
        `Rate limit of "${origConfig.type}.${origConfig.field}" exceeded for "{id}"`;
      return {
        type: origConfig.type,
        field: origConfig.field,
        max: origConfig.max,
        window: `${origConfig.ttl}ms`,
        message,
        // Prefer identifyFn + Mesh stringInterpolator over envelop's built-in
        // `{args.x}` / `{context.x}` template so `$`-prefixed forms, `$request.headers`,
        // and `??` / `?!` work the same as other Mesh templates.
        identifyFn: origConfig.identifier
          ? (context: any, args: Record<string, unknown>) =>
              String(
                stringInterpolator.parse(
                  origConfig.identifier,
                  buildInterpolatorData(context, args),
                ) ?? '',
              )
          : undefined,
      };
    }),
  });
}
