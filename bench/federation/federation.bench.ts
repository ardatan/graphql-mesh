import { buildSchema, getOperationAST, GraphQLSchema, parse } from 'graphql';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { ApolloGateway, LocalGraphQLDataSource } from '@apollo/gateway';
import { createUnifiedGraphHandler } from '@graphql-hive/router-runtime';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { getStitchedSchemaFromSupergraphSdl } from '@graphql-tools/federation';
import { getBackboneExecutorBySchema } from '@graphql-tools/stitch';
import type { Executor } from '@graphql-tools/utils';
import { fakePromise, handleMaybePromise } from '@whatwg-node/promise-helpers';
import { benchConfig, ENTITY_REUSE_ENABLED } from '../benchConfig';
import { composeLocalSchemas } from './fixtures/composeLocalSchemas';
import { exampleOperation } from './fixtures/exampleOperation';
import { schema as accounts } from './fixtures/services/accounts/server';
import { schema as inventory } from './fixtures/services/inventory/server';
import { schema as products } from './fixtures/services/products/server';
import { schema as reviews } from './fixtures/services/reviews/server';
import monolith from './monolith';

function memoize1<T extends (...args: any) => any>(fn: T): T {
  const memoize1cache = new Map();
  return function memoized(a1: Parameters<T>[0]): ReturnType<T> {
    const cachedValue = memoize1cache.get(a1);
    if (cachedValue === undefined) {
      const newValue = fn(a1);
      memoize1cache.set(a1, newValue);
      return newValue;
    }

    return cachedValue;
  } as T;
}

describe('Federation', () => {
  const { query, operationName, result } = exampleOperation;
  const services: Record<string, GraphQLSchema> = {
    accounts,
    inventory,
    products,
    reviews,
  };
  const memoizedParse = memoize1(parse);

  type ApolloGWExecutorOpts = Parameters<ApolloGateway['executor']>[0];
  let apolloGWExecutor: ApolloGateway['executor'];
  let apolloGWSchema: GraphQLSchema;
  let dummyLogger: ApolloGWExecutorOpts['logger'];
  let dummyCache: ApolloGWExecutorOpts['cache'];
  let parsedQuery: ReturnType<typeof parse>;
  let operationAST: NonNullable<ReturnType<typeof getOperationAST>>;
  let schemaHash: string & { __fauxpaque: 'SchemaHash' };
  let stitchedSchema: GraphQLSchema;
  let backboneExecutor: Executor;
  let routerQpExecutor: Executor;
  let routerQpNoReuseExecutor: Executor;

  beforeAll(async () => {
    const supergraphSdl = await composeLocalSchemas(services);
    dummyLogger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    };
    dummyCache = {
      get: () => fakePromise(undefined),
      set: () => fakePromise(undefined),
      delete: () => fakePromise(true),
    };
    parsedQuery = parse(query, { noLocation: true });
    const ast = getOperationAST(parsedQuery, operationName);
    if (!ast) {
      throw new Error(`Operation ${operationName} not found`);
    }
    operationAST = ast;

    const apolloGW = new ApolloGateway({
      logger: dummyLogger,
      supergraphSdl,
      buildService({ name }) {
        const lowercasedName = name.toLowerCase();
        const service = services[lowercasedName];
        if (!service) {
          throw new Error(`Service ${name} not found`);
        }
        return new LocalGraphQLDataSource(service);
      },
    });

    ({ schema: apolloGWSchema, executor: apolloGWExecutor } = await apolloGW.load());

    schemaHash = Object.assign(
      new String(supergraphSdl) as string,
      {
        __fauxpaque: 'SchemaHash',
      } as const,
    );

    stitchedSchema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        const lowercasedName = subschemaConfig.name.toLowerCase();
        const service = services[lowercasedName];
        if (!service) {
          throw new Error(`Service ${subschemaConfig.name} not found`);
        }
        subschemaConfig.executor = createDefaultExecutor(service);
      },
    });
    backboneExecutor = getBackboneExecutorBySchema(stitchedSchema);

    // In-process Hive Router query planner + execute (same local subgraphs /
    // same fixture as Stitching (backbone); no HTTP). Uses the workspace-pinned
    // @graphql-hive/router-runtime (-> @graphql-hive/router-query-planner).
    // Sticky fair-compare (`Router QP`) uses ENTITY_REUSE_ENABLED so reuse
    // matches Mesh stitch/backbone (Gateway #2816). A second lane without reuse
    // mirrors Gateway's plain Hive Router Runtime cell (not sticky-gated).
    const subgraphExecutors: Record<string, Executor> = Object.fromEntries(
      Object.entries(services).map(([name, schema]) => [name, createDefaultExecutor(schema)]),
    );
    const unifiedGraph = buildSchema(supergraphSdl, {
      assumeValid: true,
      assumeValidSDL: true,
    });
    async function loadRouterExecutor(entityReuse: boolean): Promise<Executor> {
      const handleUnifiedGraph = createUnifiedGraphHandler({ entityReuse });
      const { executor } = await handleUnifiedGraph({
        unifiedGraph,
        getUnifiedGraphSDL: () => supergraphSdl,
        onSubgraphExecute(subgraphName, executionRequest) {
          const run = subgraphExecutors[subgraphName.toLowerCase()];
          if (!run) {
            throw new Error(`Service ${subgraphName} not found`);
          }
          return run(executionRequest);
        },
      });
      if (!executor) {
        throw new Error('unifiedGraphHandler did not return an executor');
      }
      return executor;
    }
    routerQpNoReuseExecutor = await loadRouterExecutor(false);
    routerQpExecutor = await loadRouterExecutor(ENTITY_REUSE_ENABLED);
  });

  // Only if you want to see the latency that the gateway adds
  test.skip('Monolith', async ({ bench }) => {
    await bench(
      'Monolith',
      () =>
        normalizedExecutor({
          schema: monolith,
          document: memoizedParse(query),
          operationName,
          contextValue: {},
        }) as Promise<void>,
    ).run(benchConfig);
  });

  test('Apollo Gateway vs Stitching', async ({ bench }) => {
    await bench.compare(
      bench('Apollo Gateway', () =>
        handleMaybePromise(
          () =>
            apolloGWExecutor({
              document: parsedQuery,
              operationName,
              request: {
                query,
              },
              operation: operationAST,
              metrics: {},
              overallCachePolicy: {},
              schemaHash,
              queryHash: query,
              source: query,
              cache: dummyCache,
              schema: apolloGWSchema,
              logger: dummyLogger,
              context: {},
            }),
          response => {
            expect(response).toEqual(result);
          },
        ),
      ),
      // graphql-js execute + root proxies (outer completeValue walk)
      bench('Stitching (classic)', () =>
        handleMaybePromise(
          () =>
            normalizedExecutor({
              schema: stitchedSchema,
              document: parsedQuery,
              operationName,
              contextValue: {},
            }),
          response => {
            expect(response).toEqual(result);
          },
        ),
      ),
      // Direct backbone path (no outer normalizedExecutor completeValue walk).
      bench('Stitching (backbone)', () =>
        handleMaybePromise(
          () =>
            backboneExecutor({
              document: parsedQuery,
              operationName,
              context: {},
            }),
          response => {
            expect(response).toEqual(result);
          },
        ),
      ),
      // Hive Router QP without entity reuse (Gateway "Hive Router Runtime" peer).
      bench('Router QP (no entity reuse)', () =>
        handleMaybePromise(
          () =>
            routerQpNoReuseExecutor({
              document: parsedQuery,
              operationName,
              context: {},
            }),
          response => {
            expect(response).toEqual(result);
          },
        ),
      ),
      // Sticky fair-compare lane: entity reuse on (matches Mesh stitch/backbone).
      bench('Router QP', () =>
        handleMaybePromise(
          () =>
            routerQpExecutor({
              document: parsedQuery,
              operationName,
              context: {},
            }),
          response => {
            expect(response).toEqual(result);
          },
        ),
      ),
      benchConfig,
    );
  });
});
