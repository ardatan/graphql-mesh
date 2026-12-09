import { createServer } from 'node:http';
import { createSchema, createYoga } from 'graphql-yoga';
import { Opts } from '@e2e/opts';

export const yoga = createYoga({
  schema: createSchema({
    typeDefs: /* GraphQL */ `
      interface Node {
        id: ID!
      }

      type User implements Node {
        id: ID!
        name: String!
      }

      type Query {
        node(id: ID!): Node
        user(id: ID!): User
      }
    `,
    resolvers: {
      Node: {
        __resolveType: (obj: { __typename: string }) => obj.__typename,
      },
      Query: {
        node: () => ({ __typename: 'User', id: '1', name: 'Alice' }),
        user: () => ({ __typename: 'User', id: '1', name: 'Alice' }),
      },
    },
  }),
  maskedErrors: false,
});

const opts = Opts(process.argv);

createServer(yoga).listen(opts.getServicePort('Test'), () => {
  console.log(`Test service listening on http://localhost:${opts.getServicePort('Test')}/graphql`);
});
