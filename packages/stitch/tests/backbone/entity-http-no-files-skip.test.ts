import { parse } from 'graphql';
import { buildHTTPExecutor } from '@graphql-tools/executor-http';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionRequest } from '@graphql-tools/utils';
import { getBackboneExecutorBySchema, stitchSchemas } from '../../src/index.js';

/**
 * Poison representations so mayHaveUpload throws if the HTTP serializer walks
 * variables. Entity hops must set noFiles and skip that scan.
 */
function poisonRepresentation(base: Record<string, unknown>) {
  Object.defineProperty(base, 'then', {
    configurable: true,
    enumerable: false,
    get() {
      throw new Error('mayHaveUpload scanned entity representations');
    },
  });
  return base;
}

describe('Hive Gateway entity hops skip mayHaveUpload', () => {
  it('skips the upload scan on an _entities hop through buildHTTPExecutor', async () => {
    const vehiclesSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          getVehicle: Vehicle
        }
        union Vehicle = Car
        type Car {
          id: ID!
          brand: String!
        }
      `,
      resolvers: {
        Query: {
          getVehicle: () => ({ __typename: 'Car', id: '1', brand: 'Tesla' }),
        },
        Vehicle: {
          __resolveType: () => 'Car',
        },
      },
    });

    const licensePlateSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar Any
        type Query {
          _entities(representations: [Any]!): [Entity]!
        }
        union Entity = Car
        type Car {
          id: ID!
          licensePlate: String!
        }
      `,
      resolvers: {
        Query: {
          _entities: (_: unknown, { representations }: { representations: any[] }) =>
            representations,
        },
        Entity: {
          __resolveType: (root: any) => root.__typename,
        },
        Car: {
          licensePlate: () => 'ZH 1234',
        },
      },
    });

    const posts: Array<{ body: string; noFiles?: boolean }> = [];
    const httpExecutor = buildHTTPExecutor({
      endpoint: 'http://license.test/graphql',
      fetch: async (_url, init) => {
        posts.push({ body: String(init?.body) });
        return new Response(
          JSON.stringify({
            data: {
              _entities: [{ __typename: 'Car', id: '1', licensePlate: 'ZH 1234' }],
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      },
    });

    const stitchedSchema = stitchSchemas({
      subschemas: [
        {
          schema: vehiclesSchema,
        },
        {
          schema: licensePlateSchema,
          // Hive Gateway subgraph transport: HTTP executor that reads request.noFiles.
          // If backbone omits noFiles, createFormDataFromVariables walks variables
          // and the poison `then` getter on representations throws.
          executor: ((request: ExecutionRequest) => httpExecutor(request as any)) as any,
          merge: {
            Car: {
              fieldName: '_entities',
              selectionSet: '{ id }',
              key: (representation: Record<string, unknown>) =>
                poisonRepresentation({ ...representation }),
              argsFromKeys: (representations: ReadonlyArray<unknown>) => ({ representations }),
            },
          },
        },
      ],
    });

    const result = await getBackboneExecutorBySchema(stitchedSchema)({
      document: parse(/* GraphQL */ `
        {
          getVehicle {
            ... on Car {
              id
              brand
              licensePlate
            }
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        getVehicle: {
          id: '1',
          brand: 'Tesla',
          licensePlate: 'ZH 1234',
        },
      },
    });
    expect(posts.length).toBeGreaterThan(0);
    for (const post of posts) {
      const parsed = JSON.parse(post.body);
      expect(parsed.variables?.representations).toBeDefined();
      // JSON body — not multipart — means the upload scan was skipped.
      expect(typeof post.body).toBe('string');
      expect(post.body.startsWith('{')).toBe(true);
    }
  });

  it('keeps noFiles through batch merge so mayHaveUpload stays skipped', async () => {
    const vehiclesSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          getVehicles: [Vehicle!]!
        }
        union Vehicle = Car
        type Car {
          id: ID!
          brand: String!
        }
      `,
      resolvers: {
        Query: {
          getVehicles: () => [
            { __typename: 'Car', id: '1', brand: 'Tesla' },
            { __typename: 'Car', id: '2', brand: 'BMW' },
          ],
        },
        Vehicle: {
          __resolveType: () => 'Car',
        },
      },
    });

    const licensePlateSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar Any
        type Query {
          _entities(representations: [Any]!): [Entity]!
        }
        union Entity = Car
        type Car {
          id: ID!
          licensePlate: String!
        }
      `,
      resolvers: {
        Query: {
          _entities: (_: unknown, { representations }: { representations: any[] }) =>
            representations.map((r: any) => ({
              ...r,
              licensePlate: r.id === '1' ? 'ZH 1234' : 'B-AB 123',
            })),
        },
        Entity: {
          __resolveType: (root: any) => root.__typename,
        },
      },
    });

    const posts: string[] = [];
    const httpExecutor = buildHTTPExecutor({
      endpoint: 'http://license.test/graphql',
      fetch: async (_url, init) => {
        posts.push(String(init?.body));
        const body = JSON.parse(String(init?.body));
        const reps = body.variables?.representations ?? [];
        return new Response(
          JSON.stringify({
            data: {
              _entities: reps.map((r: any) => ({
                __typename: 'Car',
                id: r.id,
                licensePlate: r.id === '1' ? 'ZH 1234' : 'B-AB 123',
              })),
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        );
      },
    });

    const stitchedSchema = stitchSchemas({
      subschemas: [
        { schema: vehiclesSchema },
        {
          schema: licensePlateSchema,
          // Same-tick entity hops coalesce through batch-execute mergeRequests,
          // which must retain noFiles when every merged request opted in.
          batch: true,
          executor: ((request: ExecutionRequest) => httpExecutor(request as any)) as any,
          merge: {
            Car: {
              fieldName: '_entities',
              selectionSet: '{ id }',
              key: (representation: Record<string, unknown>) =>
                poisonRepresentation({ ...representation }),
              argsFromKeys: (representations: ReadonlyArray<unknown>) => ({ representations }),
            },
          },
        },
      ],
    });

    const result = await getBackboneExecutorBySchema(stitchedSchema)({
      document: parse(/* GraphQL */ `
        {
          getVehicles {
            ... on Car {
              id
              brand
              licensePlate
            }
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        getVehicles: [
          { id: '1', brand: 'Tesla', licensePlate: 'ZH 1234' },
          { id: '2', brand: 'BMW', licensePlate: 'B-AB 123' },
        ],
      },
    });
    expect(posts.length).toBeGreaterThan(0);
    for (const body of posts) {
      expect(body.startsWith('{')).toBe(true);
      expect(JSON.parse(body).variables).toBeDefined();
    }
  });
});
