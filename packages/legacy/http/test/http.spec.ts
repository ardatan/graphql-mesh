import type { IncomingMessage } from 'http';
import { request } from 'http';
import { gunzipSync, gzipSync } from 'zlib';
import type { ExecutionResult } from 'graphql';
import { parse } from 'graphql';
import { createMeshHTTPHandler } from '@graphql-mesh/http';
import type { MeshResolvedSource } from '@graphql-mesh/runtime';
import type { MeshPlugin } from '@graphql-mesh/types';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { RenameRootFields } from '@graphql-tools/wrap';
import { useContentEncoding } from '@whatwg-node/server';
import { createDisposableServer } from '../../../testing/createDisposableServer.js';
import { getTestMesh } from '../../testing/getTestMesh.js';

describe('http', () => {
  it('should not allow upper directory access when `staticFiles` is set', async () => {
    await using mesh = await getTestMesh();
    const httpHandler = createMeshHTTPHandler({
      baseDir: __dirname,
      getBuiltMesh: async () => mesh,
      rawServeConfig: {
        staticFiles: './fixtures/static-files',
      },
    });
    const response = await httpHandler.fetch(
      'http://localhost:4000/..%2f/..%2f/..%2f/package.json',
    );
    expect(response.status).toBe(404);
  });
  describe('health check', () => {
    it('should return 200', async () => {
      await using mesh = await getTestMesh();
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => mesh,
      });
      const response = await httpHandler.fetch('http://localhost:4000/healthcheck');
      expect(response.status).toBe(200);
    });
    it('should return 503 when not ready', async () => {
      await using mesh = await getTestMesh();
      const { promise: readyPromise, resolve } = Promise.withResolvers<void>();
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => {
          await readyPromise;
          return mesh;
        },
      });
      const response = await httpHandler.fetch('http://localhost:4000/readiness');
      expect(response.status).toBe(503);
      resolve();
    });
    it('should be able to customize health check endpoint', async () => {
      await using mesh = await getTestMesh();
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => mesh,
        rawServeConfig: {
          healthCheckEndpoint: '/custom-health-check',
        },
      });
      const response = await httpHandler.fetch('http://localhost:4000/custom-health-check');
      expect(response.status).toBe(200);
    });
    it('throws when unprovided extra parameters are given in the request', async () => {
      await using mesh = await getTestMesh();
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => mesh,
      });
      const response = await httpHandler.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: `query { __typename }`,
          extraParam: 'extraParamValue',
        }),
      });
      expect(response.status).toBe(400);
      const result: ExecutionResult = await response.json();
      expect(result.errors[0].message).toBe(
        'Unexpected parameter "extraParam" in the request body.',
      );
    });
    it('respects the extra parameters given in the config', async () => {
      await using mesh = await getTestMesh();
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => mesh,
        rawServeConfig: {
          extraParamNames: ['extraParam'],
        },
      });
      const response = await httpHandler.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: `query { __typename }`,
          extraParam: 'extraParamValue',
        }),
      });
      expect(response.status).toBe(200);
      const result: ExecutionResult = await response.json();
      expect(result.data.__typename).toBe('Query');
    });
    it('throws when unprovided extra parameters are given in the request while there are provided some', async () => {
      await using mesh = await getTestMesh();
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => mesh,
        rawServeConfig: {
          extraParamNames: ['extraParam'],
        },
      });
      const response = await httpHandler.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: `query { __typename }`,
          extraParam1: 'extraParamValue',
        }),
      });
      expect(response.status).toBe(400);
      const result: ExecutionResult = await response.json();
      expect(result.errors[0].message).toBe(
        'Unexpected parameter "extraParam1" in the request body.',
      );
    });
  });
  describe('extra parameters and multipart', () => {
    it('accepts allow-listed extra parameters in every element of a batched request', async () => {
      await using mesh = await getTestMesh();
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => mesh,
        rawServeConfig: {
          batchingLimit: 5,
          extraParamNames: ['tenant'],
        },
      });
      const response = await httpHandler.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify([
          { query: `query { __typename }`, tenant: 'a' },
          { query: `query { __typename }`, tenant: 'b' },
        ]),
      });
      expect(response.status).toBe(200);
      const result: ExecutionResult[] = await response.json();
      expect(result.map(r => r.data.__typename)).toEqual(['Query', 'Query']);
    });
    it('still rejects unlisted extra parameters inside a batched request', async () => {
      await using mesh = await getTestMesh();
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => mesh,
        rawServeConfig: {
          batchingLimit: 5,
          extraParamNames: ['tenant'],
        },
      });
      const response = await httpHandler.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify([{ query: `query { __typename }`, other: 'x' }]),
      });
      const result: ExecutionResult[] = await response.json();
      expect(JSON.stringify(result)).toContain('Unexpected parameter \\"other\\"');
    });
    it('keeps allow-listed extra parameters readable by Mesh onParams plugins', async () => {
      const seen: unknown[] = [];
      const onParamsPlugin = {
        onParams({ params }: { params: Record<string, unknown> }) {
          seen.push(params.tenant);
        },
      } as MeshPlugin<any>;
      await using mesh = await getTestMesh({ additionalEnvelopPlugins: [onParamsPlugin] });
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => mesh,
        rawServeConfig: {
          extraParamNames: ['tenant'],
        },
      });
      const response = await httpHandler.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ query: `query { __typename }`, tenant: 'west' }),
      });
      expect(response.status).toBe(200);
      expect(seen).toEqual(['west']);
    });
    it('parses multipart requests like the previous Yoga default', async () => {
      await using mesh = await getTestMesh();
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => mesh,
      });
      const form = new FormData();
      form.append('operations', JSON.stringify({ query: `query { __typename }` }));
      form.append('map', JSON.stringify({}));
      const response = await httpHandler.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        body: form,
      });
      expect(response.status).toBe(200);
      const result: ExecutionResult = await response.json();
      expect(result.data.__typename).toBe('Query');
    });
  });

  it('applies handler-provided merge config (argsFromKeys) on the Supergraph Gateway path', async () => {
    const lookups: Array<{ skus: string[]; tenant: string }> = [];
    const catalogSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          products: [Product!]!
        }
        type Product {
          sku: String!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          products: () => [
            { sku: 's1', name: 'Hammer' },
            { sku: 's2', name: 'Saw' },
          ],
        },
      },
    });
    const pricingSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          pricesBySkus(skus: [String!]!, tenant: String!): [Product]
        }
        type Product {
          sku: String!
          price: Int
        }
      `,
      resolvers: {
        Query: {
          pricesBySkus: (_: unknown, args: { skus: string[]; tenant: string }) => {
            lookups.push(args);
            return args.skus.map(sku => ({ sku, price: args.tenant === 'west' ? 100 : -1 }));
          },
        },
      },
    });
    await using mesh = await getTestMesh({
      sources: [
        {
          name: 'catalog',
          handler: {
            getMeshSource: async () => ({ schema: catalogSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
        {
          name: 'pricing',
          handler: {
            getMeshSource: async () => ({
              schema: pricingSchema,
              merge: {
                Product: {
                  selectionSet: '{ sku }',
                  fieldName: 'pricesBySkus',
                  key: ({ sku }: { sku: string }) => sku,
                  argsFromKeys: (skus: string[]) => ({ skus, tenant: 'west' }),
                },
              } as any,
            }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ] as any,
    });
    expect(typeof (mesh.schema.extensions as any).supergraphSdl).toBe('string');
    expect(mesh.supergraphSdl).toBe((mesh.schema.extensions as any).supergraphSdl);
    const httpHandler = createMeshHTTPHandler({
      baseDir: __dirname,
      getBuiltMesh: async () => mesh,
    });
    const response = await httpHandler.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: `query { products { sku name price } }` }),
    });
    const result: ExecutionResult = await response.json();
    expect(result).toEqual({
      data: {
        products: [
          { sku: 's1', name: 'Hammer', price: 100 },
          { sku: 's2', name: 'Saw', price: 100 },
        ],
      },
    });
    expect(lookups).toEqual([{ skus: ['s1', 's2'], tenant: 'west' }]);
  });

  it('serves multi-source meshes augmented by root transforms or additionalTypeDefs/Resolvers via Yoga while keeping supergraphSdl for artifacts', async () => {
    const alphaSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          alpha: String
        }
      `,
      resolvers: { Query: { alpha: () => 'from-alpha' } },
    });
    const betaSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          beta: String
        }
      `,
      resolvers: { Query: { beta: () => 'from-beta' } },
    });
    await using mesh = await getTestMesh({
      sources: [
        {
          name: 'alpha',
          handler: {
            getMeshSource: async () => ({ schema: alphaSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
        {
          name: 'beta',
          handler: {
            getMeshSource: async () => ({ schema: betaSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ] as any,
      transforms: [
        new RenameRootFields((operation, fieldName) =>
          operation === 'Query' && fieldName === 'alpha' ? 'renamedAlpha' : fieldName,
        ) as any,
      ],
      additionalTypeDefs: [
        parse(/* GraphQL */ `
          extend type Query {
            extra: String
          }
        `),
      ],
      additionalResolvers: {
        Query: { extra: () => 'from-extra' },
      },
    });
    expect(typeof (mesh.schema.extensions as any).supergraphSdl).toBe('string');
    expect(mesh.supergraphSdl).toBeUndefined();
    const httpHandler = createMeshHTTPHandler({
      baseDir: __dirname,
      getBuiltMesh: async () => mesh,
    });
    const response = await httpHandler.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: `query { renamedAlpha beta extra }` }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: {
        renamedAlpha: 'from-alpha',
        beta: 'from-beta',
        extra: 'from-extra',
      },
    });
  });

  it('preserves multipart, batching, and extraParamNames on the Hive Gateway Supergraph path', async () => {
    const seenTenants: unknown[] = [];
    const onParamsPlugin = {
      onParams({ params }: { params: Record<string, unknown> }) {
        seenTenants.push(params.tenant);
      },
    } as MeshPlugin<any>;
    const alphaSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          alpha: String
        }
      `,
      resolvers: { Query: { alpha: () => 'a' } },
    });
    const betaSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          beta: String
        }
      `,
      resolvers: { Query: { beta: () => 'b' } },
    });
    await using mesh = await getTestMesh({
      sources: [
        {
          name: 'alpha',
          handler: {
            getMeshSource: async () => ({ schema: alphaSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
        {
          name: 'beta',
          handler: {
            getMeshSource: async () => ({ schema: betaSchema }),
          } as MeshResolvedSource['handler'],
          transforms: [],
        },
      ] as any,
      additionalEnvelopPlugins: [onParamsPlugin],
    });
    expect(typeof mesh.supergraphSdl).toBe('string');
    const httpHandler = createMeshHTTPHandler({
      baseDir: __dirname,
      getBuiltMesh: async () => mesh,
      rawServeConfig: {
        batchingLimit: 5,
        extraParamNames: ['tenant'],
      },
    });

    const batchRes = await httpHandler.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        { query: `query { alpha }`, tenant: 't1' },
        { query: `query { beta }`, tenant: 't2' },
      ]),
    });
    expect(batchRes.status).toBe(200);
    expect(await batchRes.json()).toEqual([{ data: { alpha: 'a' } }, { data: { beta: 'b' } }]);
    expect(seenTenants).toEqual(['t1', 't2']);

    const form = new FormData();
    form.append('operations', JSON.stringify({ query: `query { alpha beta }` }));
    form.append('map', JSON.stringify({}));
    const mpRes = await httpHandler.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      body: form,
    });
    expect(mpRes.status).toBe(200);
    expect(await mpRes.json()).toEqual({ data: { alpha: 'a', beta: 'b' } });
  });

  it('handles compressed data', async () => {
    await using mesh = await getTestMesh({
      additionalEnvelopPlugins: [useContentEncoding() as MeshPlugin<{}>],
    });
    const httpHandler = createMeshHTTPHandler({
      baseDir: __dirname,
      getBuiltMesh: async () => mesh,
    });
    const response = await httpHandler.fetch('http://localhost:4000/graphql', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
      },
      body: gzipSync(
        Buffer.from(
          JSON.stringify({
            query: `query { __typename }`,
          }),
        ),
      ),
    });
    expect(response.status).toBe(200);
    const result: ExecutionResult = await response.json();
    expect(result.data.__typename).toBe('Query');
  });
  it('returns compressed data if asked', async () => {
    await using mesh = await getTestMesh({
      additionalEnvelopPlugins: [useContentEncoding() as MeshPlugin<{}>],
    });
    const httpHandler = createMeshHTTPHandler({
      baseDir: __dirname,
      getBuiltMesh: async () => mesh,
    });
    await using server = await createDisposableServer(httpHandler);
    const addressInfo = server.address();
    const req = request({
      host: 'localhost',
      port: addressInfo.port,
      path: '/graphql',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'accept-encoding': 'gzip', // ask for gzip
      },
    });
    req.write(
      JSON.stringify({
        query: `query { __typename }`,
      }),
    );
    req.end();
    const resPromise = Promise.withResolvers<IncomingMessage>();
    req.on('response', resPromise.resolve);
    req.on('error', resPromise.reject);
    const res = await resPromise.promise;
    const chunks: Buffer[] = [];
    {
      const { promise, resolve } = Promise.withResolvers<void>();
      res.on('data', chunk => {
        chunks.push(chunk as Buffer);
      });
      res.on('end', resolve);
      await promise;
    }
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    const finalRes = Buffer.concat(chunks);
    // content-length cannot exist with transfer-encoding chunked
    if (res.headers['transfer-encoding']) {
      expect(res.headers['transfer-encoding']).toBe('chunked');
    } else {
      expect(finalRes.length.toString()).toBe(res.headers['content-length']);
    }
    const result: ExecutionResult = JSON.parse(gunzipSync(finalRes).toString());
    expect(result.data.__typename).toBe('Query');
  });

  describe('renderGraphiQL', () => {
    it('uses the provided renderGraphiQL function when playground.offline is set', async () => {
      await using mesh = await getTestMesh();
      const customHtml = '<html><body>custom graphiql</body></html>';
      const renderGraphiQL = jest.fn().mockReturnValue(customHtml);
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => mesh,
        rawServeConfig: {
          playground: {
            offline: true,
          },
        },
        renderGraphiQL,
      });
      const response = await httpHandler.fetch('http://localhost:4000/graphql', {
        headers: { Accept: 'text/html' },
      });
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toBe(customHtml);
      expect(renderGraphiQL).toHaveBeenCalled();
    });

    it('throws instead of using CDN GraphiQL when playground.offline is set without renderGraphiQL', async () => {
      await using mesh = await getTestMesh();
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => mesh,
        rawServeConfig: {
          playground: {
            offline: true,
          },
        },
      });
      await expect(
        httpHandler.fetch('http://localhost:4000/graphql', {
          headers: { Accept: 'text/html' },
        }),
      ).rejects.toThrow('@graphql-yoga/render-graphiql');
    });

    it('does not call renderGraphiQL when playground.offline is not set', async () => {
      await using mesh = await getTestMesh();
      const renderGraphiQL = jest.fn().mockReturnValue('<html>custom</html>');
      const httpHandler = createMeshHTTPHandler({
        baseDir: __dirname,
        getBuiltMesh: async () => mesh,
        rawServeConfig: {
          playground: true,
        },
        renderGraphiQL,
      });
      // Perform a normal GraphQL request - renderGraphiQL should not be called
      const response = await httpHandler.fetch('http://localhost:4000/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: '{ __typename }' }),
      });
      expect(response.status).toBe(200);
      expect(renderGraphiQL).not.toHaveBeenCalled();
    });
  });
});
