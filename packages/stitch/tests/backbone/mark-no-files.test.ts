import { parse, print } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionRequest } from '@graphql-tools/utils';
import { stitchSchemas } from '../../src/index.js';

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

    const result = await normalizedExecutor({
      schema: stitchedSchema,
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
      expect((request as ExecutionRequest & { noFiles?: boolean }).noFiles).toBeUndefined();
    }

    expect(licenseRequests.length).toBeGreaterThan(0);
    for (const request of licenseRequests) {
      expect(print(request.document)).toContain('_entities');
      expect((request as ExecutionRequest & { noFiles?: boolean }).noFiles).toBe(true);
    }
  });
});
