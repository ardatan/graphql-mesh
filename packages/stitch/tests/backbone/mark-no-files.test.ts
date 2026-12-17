import { parse, print } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionRequest } from '@graphql-tools/utils';
import { getBackboneExecutorBySchema, stitchSchemas } from '../../src/index.js';

describe('noFiles on entity hops', () => {
  it('sets noFiles on _entities hop requests and leaves root hops unmarked', async () => {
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

    const vehiclesRequests: ExecutionRequest[] = [];
    const licenseRequests: ExecutionRequest[] = [];
    const vehiclesExecutor = createDefaultExecutor(vehiclesSchema);
    const licenseExecutor = createDefaultExecutor(licensePlateSchema);

    const stitchedSchema = stitchSchemas({
      subschemas: [
        {
          schema: vehiclesSchema,
          executor: (request: ExecutionRequest) => {
            vehiclesRequests.push(request);
            return vehiclesExecutor(request);
          },
        },
        {
          schema: licensePlateSchema,
          executor: (request: ExecutionRequest) => {
            licenseRequests.push(request);
            return licenseExecutor(request);
          },
          merge: {
            Car: {
              fieldName: '_entities',
              selectionSet: '{ id }',
              key: (representation: Record<string, unknown>) => representation,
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

    expect(vehiclesRequests.length).toBeGreaterThan(0);
    for (const request of vehiclesRequests) {
      expect((request as ExecutionRequest & { noFiles?: boolean }).noFiles).not.toBe(true);
      // Root hops with no client variables omit `variables` (no empty `{}`).
      expect(request.variables).toBeUndefined();
    }

    expect(licenseRequests.length).toBeGreaterThan(0);
    for (const request of licenseRequests) {
      expect(print(request.document)).toContain('_entities');
    }
    // Backbone entity/batch runners set noFiles when no client vars are bound.
    // Classic merge resolvers may also issue unmarked _entities hops.
    expect(
      licenseRequests.some(
        request => (request as ExecutionRequest & { noFiles?: boolean }).noFiles === true,
      ),
    ).toBe(true);
  });

  it('leaves entity hops unmarked when client variables are bound', async () => {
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
        scalar Upload
        type Query {
          _entities(representations: [Any]!): [Entity]!
        }
        union Entity = Car
        type Car {
          id: ID!
          licensePlate(file: Upload): String!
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

    const licenseRequests: ExecutionRequest[] = [];
    const vehiclesExecutor = createDefaultExecutor(vehiclesSchema);
    const licenseExecutor = createDefaultExecutor(licensePlateSchema);

    const stitchedSchema = stitchSchemas({
      subschemas: [
        {
          schema: vehiclesSchema,
          executor: (request: ExecutionRequest) => vehiclesExecutor(request),
        },
        {
          schema: licensePlateSchema,
          executor: (request: ExecutionRequest) => {
            licenseRequests.push(request);
            return licenseExecutor(request);
          },
          merge: {
            Car: {
              fieldName: '_entities',
              selectionSet: '{ id }',
              key: (representation: Record<string, unknown>) => representation,
              argsFromKeys: (representations: ReadonlyArray<unknown>) => ({ representations }),
            },
          },
        },
      ],
    });

    const result = await getBackboneExecutorBySchema(stitchedSchema)({
      document: parse(/* GraphQL */ `
        query ($file: Upload) {
          getVehicle {
            ... on Car {
              id
              licensePlate(file: $file)
            }
          }
        }
      `),
      variables: { file: { name: 'x' } },
    });

    expect(result).toEqual({
      data: {
        getVehicle: {
          id: '1',
          licensePlate: 'ZH 1234',
        },
      },
    });

    expect(licenseRequests.length).toBeGreaterThan(0);
    for (const request of licenseRequests) {
      expect(print(request.document)).toContain('_entities');
      expect((request as ExecutionRequest & { noFiles?: boolean }).noFiles).not.toBe(true);
    }
  });

  it('marks plain stitching entity merge hops when no client variables are bound', async () => {
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          id: ID!
          title: String!
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: '1', title: 'Dune' }),
        },
      },
    });
    const reviewsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          booksByIds(ids: [ID!]!): [Book]!
        }
        type Book {
          id: ID!
          rating: Int!
        }
      `,
      resolvers: {
        Query: {
          booksByIds: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => ({ id, rating: 5 })),
        },
      },
    });

    const reviewRequests: ExecutionRequest[] = [];
    const authorsExecutor = createDefaultExecutor(authorsSchema);
    const reviewsExecutor = createDefaultExecutor(reviewsSchema);

    const stitchedSchema = stitchSchemas({
      subschemas: [
        {
          schema: authorsSchema,
          executor: (request: ExecutionRequest) => authorsExecutor(request),
        },
        {
          schema: reviewsSchema,
          executor: (request: ExecutionRequest) => {
            reviewRequests.push(request);
            return reviewsExecutor(request);
          },
          merge: {
            Book: {
              fieldName: 'booksByIds',
              selectionSet: '{ id }',
              key: (book: { id: string }) => book.id,
              argsFromKeys: (ids: ReadonlyArray<string>) => ({ ids }),
            },
          },
        },
      ],
    });

    const result = await getBackboneExecutorBySchema(stitchedSchema)({
      document: parse(/* GraphQL */ `
        {
          book {
            id
            title
            rating
          }
        }
      `),
    });

    expect(result).toEqual({
      data: {
        book: {
          id: '1',
          title: 'Dune',
          rating: 5,
        },
      },
    });

    expect(reviewRequests.length).toBeGreaterThan(0);
    for (const request of reviewRequests) {
      expect(print(request.document)).toContain('booksByIds');
      expect((request as ExecutionRequest & { noFiles?: boolean }).noFiles).toBe(true);
    }
  });
});
