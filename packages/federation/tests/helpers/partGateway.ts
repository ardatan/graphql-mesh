import {
  KnownDirectivesRule,
  parse,
  print,
  specifiedRules,
  stripIgnoredCharacters,
  validate,
  type GraphQLSchema,
} from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { getStitchedSchemaFromSupergraphSdl } from '../../src/supergraph';
import { composeLocalSchemasWithApollo } from './composeLocalSchemasWithApollo.js';

type Part = { num: string; depot: { code: string }; weight?: number };

const parts: Part[] = [
  { num: 'p1', depot: { code: 'd1' } },
  { num: 'p2', depot: { code: 'd2' } },
];

const link = /* GraphQL */ `
  extend schema
    @link(
      url: "https://specs.apollo.dev/federation/v2.3"
      import: ["@key", "@external", "@requires", "@shareable"]
    )
`;

const subgraphs: Record<string, GraphQLSchema> = {
  store: buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        ${link}
        type Query {
          part: Part
          parts: [Part!]!
        }
        type Subscription {
          partTouched: Part
          partsTouched: [Part!]!
        }
        type Part @key(fields: "num depot { code }") {
          num: ID!
          depot: Depot!
          label: String
          weight: Int
          retired: String
        }
        type Depot {
          code: ID! @shareable
          city: String
        }
      `),
      resolvers: {
        Query: { part: () => parts[0], parts: () => parts },
        Subscription: {
          partTouched: {
            async *subscribe() {
              yield* parts.map(partTouched => ({ partTouched }));
            },
          },
          partsTouched: {
            async *subscribe() {
              yield { partsTouched: parts };
            },
          },
        },
        Part: {
          label: (part: Part) => `Label ${part.num}`,
          weight: (part: Part) => Number(part.num.slice(1)) * 10,
          retired(part: Part) {
            throw new Error(`No retirement data for ${part.num}`);
          },
        },
        Depot: { city: (depot: Part['depot']) => `City ${depot.code}` },
      },
    },
  ]),
  catalog: buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        ${link}
        type Part @key(fields: "num depot { code }") {
          num: ID!
          depot: Depot!
          name: String
          weight: Int @external
          cost: String @requires(fields: "weight")
          recalled: String
        }
        type Depot {
          code: ID! @shareable
        }
      `),
      resolvers: {
        Part: {
          name: (part: Part) => `Name ${part.num} ${part.depot.code}`,
          cost: (part: Part) => `Cost ${part.num} ${part.weight}`,
          recalled(part: Part) {
            throw new Error(`No recall data for ${part.num}`);
          },
        },
      },
    },
  ]),
};

// Mesh forwards `@stream` on root fields, which these subgraphs do not define.
const rules = specifiedRules.filter(rule => rule !== KnownDirectivesRule);

/** Gateway over subgraphs that reject invalid requests and share the entity `Part`. */
export async function createPartGateway() {
  const requests: string[] = [];
  const schema = getStitchedSchemaFromSupergraphSdl({
    supergraphSdl: await composeLocalSchemasWithApollo(
      Object.entries(subgraphs).map(([name, schema]) => ({ name, schema })),
    ),
    onSubschemaConfig(subschemaConfig) {
      const name = subschemaConfig.name.toLowerCase();
      const subgraph = subgraphs[name]!;
      const executor = createDefaultExecutor(subgraph);
      subschemaConfig.executor = request => {
        requests.push(`${name}: ${stripIgnoredCharacters(print(request.document))}`);
        const errors = validate(subgraph, request.document, rules);
        return errors.length ? { errors } : executor(request);
      };
    },
  });
  return { schema, requests };
}
