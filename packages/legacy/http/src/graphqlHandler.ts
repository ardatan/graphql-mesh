import type { CORSOptions, Plugin } from 'graphql-yoga';
import { createGatewayRuntime, type GatewayRuntime } from '@graphql-hive/gateway-runtime';
import { handleFederationSupergraph } from '@graphql-mesh/fusion-runtime';
import type { MeshInstance } from '@graphql-mesh/runtime';
import { memoize1, type Executor } from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';

type SubschemaConfig = Parameters<
  NonNullable<Parameters<typeof handleFederationSupergraph>[0]['onSubschemaConfig']>
>[0];

type UnderthehoodOnSubgraphExecute = (
  subgraphName: string,
  executionRequest: Parameters<Executor>[0],
) => ReturnType<Executor>;

export const graphqlHandler = ({
  getBuiltMesh,
  playgroundTitle,
  playgroundEnabled,
  playgroundOffline,
  graphqlEndpoint,
  corsConfig,
  batchingLimit,
  healthCheckEndpoint = '/healthcheck',
  extraParamNames,
  renderGraphiQL: renderGraphiQLFn,
}: {
  getBuiltMesh: () => Promise<MeshInstance>;
  playgroundTitle: string;
  playgroundEnabled: boolean;
  playgroundOffline?: boolean;
  graphqlEndpoint: string;
  corsConfig: CORSOptions;
  batchingLimit?: number;
  healthCheckEndpoint?: string;
  extraParamNames?: string[];
  renderGraphiQL?: (options?: any) => string | Promise<string>;
}) => {
  const getRuntimeForMesh = memoize1(function getRuntimeForMesh(mesh: MeshInstance) {
    const supergraphSdl = (mesh.schema.extensions as { supergraphSdl?: string } | undefined)
      ?.supergraphSdl;
    const onSubgraphExecute = (
      mesh.schema.extensions as { onSubgraphExecute?: UnderthehoodOnSubgraphExecute } | undefined
    )?.onSubgraphExecute;
    // Handler-provided `merge` overrides (function-valued settings) that the SDL cannot carry.
    const onSubschemaConfig = (
      mesh.schema.extensions as
        { onSubschemaConfig?: (subschemaConfig: SubschemaConfig) => void } | undefined
    )?.onSubschemaConfig;

    // Skip Supergraph planning when root transforms / additionalTypeDefs|Resolvers
    // changed the executable field set after compose — serve mesh.schema instead.
    const skipUnderthehoodGateway = Boolean(
      (mesh.schema.extensions as { skipUnderthehoodGateway?: boolean } | undefined)
        ?.skipUnderthehoodGateway,
    );
    const useSupergraph =
      typeof supergraphSdl === 'string' && supergraphSdl.length > 0 && !skipUnderthehoodGateway;

    const gateway = createGatewayRuntime({
      // Supergraph SDL when underthehood compose matches the served field set;
      // otherwise pass the executable Mesh schema and short-circuit planning.
      supergraph: useSupergraph ? supergraphSdl : mesh.schema,
      logging: mesh.log,
      maskedErrors: false,
      // Yoga parsed multipart (file upload) requests by default; Hive Gateway does not.
      multipart: true,
      graphiql: playgroundEnabled && {
        title: playgroundTitle,
      },
      cors: corsConfig,
      graphqlEndpoint,
      landingPage: false,
      batching: batchingLimit ? { limit: batchingLimit } : false,
      healthCheckEndpoint,
      fetchAPI: {
        crypto: globalThis.crypto,
      } as any,
      // Preserve Mesh plugins (context hooks, user plugins).
      // Allow-listed extra params must be exempted after Mesh plugins' `onParams` ran
      // (so they can read the values) and before Yoga's own parameter check.
      plugins: () =>
        [
          ...mesh.plugins,
          ...(extraParamNames?.length ? [useAllowExtraParamNames(extraParamNames)] : []),
        ] as any,
      ...(playgroundEnabled && playgroundOffline
        ? {
            renderGraphiQL: requireOfflineRenderGraphiQL(renderGraphiQLFn),
          }
        : {}),
      ...(useSupergraph && typeof onSubgraphExecute === 'function'
        ? {
            unifiedGraphHandler(opts) {
              return handleFederationSupergraph({
                ...opts,
                onSubgraphExecute,
                onSubschemaConfig,
                log: mesh.log,
              });
            },
          }
        : !useSupergraph
          ? {
              // Executable Mesh schema path (former createYoga fallback).
              unifiedGraphHandler() {
                return {
                  unifiedGraph: mesh.schema,
                  getSubgraphSchema: () => mesh.schema,
                };
              },
            }
          : {}),
    });
    mesh.deferDispose(() =>
      handleMaybePromise(
        () => (gateway as AsyncDisposable)[Symbol.asyncDispose](),
        () => undefined,
      ),
    );
    return gateway as GatewayRuntime;
  });
  return (request: Request, ctx: any) =>
    getBuiltMesh().then(mesh => getRuntimeForMesh(mesh).handleRequest(request, ctx));
};

/**
 * Hive Gateway's Yoga does not expose `extraParamNames`, and its parameter check
 * (a later `onParams` hook) skips non-enumerable keys. Mark the allow-listed
 * params non-enumerable so the check accepts them while they stay readable on
 * `params` (including every element of a batched request).
 */
function useAllowExtraParamNames(extraParamNames: string[]): Plugin {
  return {
    onParams({ params }) {
      if (params == null || typeof params !== 'object') {
        return;
      }
      const target = params as Record<string, unknown>;
      for (const name of extraParamNames) {
        if (Object.prototype.hasOwnProperty.call(target, name)) {
          Object.defineProperty(target, name, {
            value: target[name],
            enumerable: false,
            writable: true,
            configurable: true,
          });
        }
      }
    },
  };
}

function requireOfflineRenderGraphiQL(
  renderGraphiQLFn?: (options?: any) => string | Promise<string>,
) {
  if (!renderGraphiQLFn) {
    throw new Error(
      'serve.playground.offline is enabled but renderGraphiQL was not provided. Import `renderGraphiQL` from `@graphql-yoga/render-graphiql` and pass it to createMeshHTTPHandler (generated Mesh artifacts do this automatically).',
    );
  }
  return renderGraphiQLFn;
}
