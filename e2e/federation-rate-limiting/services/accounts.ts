import { createServer } from 'http';
import { parse } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { Opts } from '@e2e/opts';

/**
 * Accounts subgraph for Mesh federation rate-limit e2e.
 *
 * `RATE_LIMIT_MODE=directive` stamps Mesh `@rateLimit` + `@composeDirective`.
 * `RATE_LIMIT_MODE=config` (default) leaves the field bare so programmatic
 * gateway config owns the limit (plugin forbids both on the same field).
 */
const port = Opts(process.argv).getServicePort('accounts');
const rateLimitMode = process.env['RATE_LIMIT_MODE'] || 'config';
const rateLimitTtl = parseInt(process.env['RATE_LIMIT_TTL'] || '1000', 10);
if (Number.isNaN(rateLimitTtl)) {
  throw new Error('RATE_LIMIT_TTL must be a number');
}

const rateLimitMessage = 'Rate limit of "Query.users" exceeded for "anonymous"';

const users = [
  { id: '1', name: 'Ada Lovelace', username: '@ada' },
  { id: '2', name: 'Alan Turing', username: '@complete' },
];

const schemaExtensions =
  rateLimitMode === 'directive'
    ? /* GraphQL */ `
        extend schema
          @link(
            url: "https://specs.apollo.dev/federation/v2.6"
            import: ["@key", "@shareable", "@composeDirective"]
          )
          @link(
            url: "https://specs.graphql-mesh.dev/rate-limit/v0.1"
            import: ["@rateLimit"]
          )
          @composeDirective(name: "@rateLimit")

        directive @rateLimit(
          max: Int
          window: String
          message: String
          identifier: String
          identityArgs: [String]
          arrayLengthField: String
        ) on FIELD_DEFINITION

        type Query {
          me: User
          user(id: ID!): User
          users: [User]
            @rateLimit(
              max: 5
              window: "${rateLimitTtl}ms"
              identifier: "anonymous"
              message: ${JSON.stringify(rateLimitMessage)}
            )
        }

        type User @key(fields: "id") {
          id: ID!
          name: String @shareable
          username: String @shareable
        }
      `
    : /* GraphQL */ `
        extend schema
          @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@key", "@shareable"])

        type Query {
          me: User
          user(id: ID!): User
          users: [User]
        }

        type User @key(fields: "id") {
          id: ID!
          name: String @shareable
          username: String @shareable
        }
      `;

createServer(
  createYoga({
    schema: buildSubgraphSchema([
      {
        typeDefs: parse(schemaExtensions),
        resolvers: {
          Query: {
            me() {
              return users[0];
            },
            users() {
              return users;
            },
            user(_: unknown, args: { id: string }) {
              return users.find(user => user.id === args.id) ?? null;
            },
          },
          User: {
            __resolveReference(ref: { id: string }) {
              return users.find(user => user.id === ref.id) ?? null;
            },
          },
        },
      },
    ]),
  }),
).listen({ port }, () => {
  console.log(`Accounts subgraph running at http://localhost:${port}/graphql`);
});
