import { graphql, GraphQLScalarType, Kind } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '../../src/stitchSchemas.js';

/**
 * EpochMillis: serialize number → ISO string; parseValue accepts only strings.
 * Local Island roots must serialize before toGatewayInternalValue's parseValue
 * (CR finding on rootProxyingResolvers.toGatewayInternalValue).
 */
function epochMillisScalar() {
  return new GraphQLScalarType({
    name: 'EpochMillis',
    serialize(value) {
      if (typeof value !== 'number') {
        throw new TypeError('EpochMillis.serialize expects number');
      }
      return new Date(value).toISOString();
    },
    parseValue(value) {
      if (typeof value !== 'string') {
        throw new TypeError('EpochMillis.parseValue expects string');
      }
      return Date.parse(value);
    },
    parseLiteral(ast) {
      if (ast.kind !== Kind.STRING) {
        throw new TypeError('EpochMillis.parseLiteral expects string');
      }
      return Date.parse(ast.value);
    },
  });
}

describe('local root scalar leaf (CR toGatewayInternalValue)', () => {
  it('preserves local EpochMillis internal for graphql completion (serialize once)', async () => {
    const millis = 1700000000000;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar EpochMillis
        type Query {
          now: EpochMillis
        }
      `,
      resolvers: {
        EpochMillis: epochMillisScalar(),
        Query: { now: () => millis },
      },
    });

    const result = await graphql({ schema, source: '{ now ping }' });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      now: new Date(millis).toISOString(),
      ping: 'pong',
    });
  });

  it('applies the same conversion to list items of a local root leaf', async () => {
    const a = 1700000000000;
    const b = 1700000001000;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar EpochMillis
        type Query {
          nows: [EpochMillis]
        }
      `,
      resolvers: {
        EpochMillis: epochMillisScalar(),
        Query: { nows: () => [a, b] },
      },
    });

    const result = await graphql({ schema, source: '{ nows }' });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      nows: [new Date(a).toISOString(), new Date(b).toISOString()],
    });
  });

  it('still parseValues delegated EpochMillis root leaves once', async () => {
    const millis = 1700000000000;
    const iso = new Date(millis).toISOString();
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar EpochMillis
        type Query {
          now: EpochMillis
        }
      `,
      resolvers: {
        EpochMillis: epochMillisScalar(),
        Query: { now: () => millis },
      },
    });
    const schema = stitchSchemas({ subschemas: [{ schema: subgraph }] });

    const result = await graphql({ schema, source: '{ now }' });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ now: iso });
  });

  it('does not require local serialize output to pass parseValue (asymmetric scalar)', async () => {
    // serialize: number → string; parseValue accepts only numbers (rejects wire).
    const asymmetric = new GraphQLScalarType({
      name: 'AsymMillis',
      serialize(value) {
        if (typeof value !== 'number') {
          throw new TypeError('AsymMillis.serialize expects number');
        }
        return String(value);
      },
      parseValue(value) {
        if (typeof value !== 'number') {
          throw new TypeError('AsymMillis.parseValue expects number');
        }
        return value;
      },
      parseLiteral(ast) {
        if (ast.kind !== Kind.INT) {
          throw new TypeError('AsymMillis.parseLiteral expects int');
        }
        return Number(ast.value);
      },
    });
    const millis = 1700000000000;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar AsymMillis
        type Query {
          now: AsymMillis
        }
      `,
      resolvers: {
        AsymMillis: asymmetric,
        Query: { now: () => millis },
      },
    });

    const result = await graphql({ schema, source: '{ now }' });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ now: String(millis) });
  });
});
