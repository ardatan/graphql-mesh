import { createServer } from 'http';
// yarn add ws
import { useServer } from 'graphql-ws/use/ws';
import { createSchema } from 'graphql-yoga';
import { WebSocketServer } from 'ws';
import { stitchingDirectives } from '@graphql-tools/stitching-directives';

export const productsServer = createServer();

const wsServer = new WebSocketServer({
  server: productsServer,
  path: '/graphql',
});

const products = [
  { id: '1', name: 'Product 1' },
  { id: '2', name: 'Product 2' },
];

const { allStitchingDirectivesTypeDefs, stitchingDirectivesValidator } = stitchingDirectives();

const typeDefs = /* GraphQL */ `
  ${allStitchingDirectivesTypeDefs}
  type Product @canonical {
    id: ID!
    name: String!
  }

  type Query {
    product(id: ID): Product @merge(keyField: "id", keyArg: "id")
    _sdl: String!
  }
`;

useServer(
  {
    schema: stitchingDirectivesValidator(
      createSchema({
        typeDefs,
        resolvers: {
          Query: {
            product: (_root, { id }) => products.find(product => product.id === id),
            _sdl: () => typeDefs,
          },
        },
      }),
    ),
  },
  wsServer,
);
