import { createTenv } from '@e2e/tenv';

const { compose, service, serve } = createTenv(__dirname);

it('inherits interface @resolveTo onto User.self', async () => {
  const { output } = await compose({
    services: [await service('Test')],
    output: 'graphql',
  });
  const { execute } = await serve({ supergraph: output });

  const result = await execute({
    query: /* GraphQL */ `
      query {
        node(id: "1") {
          id
          ... on User {
            name
          }
          self {
            id
            ... on User {
              name
            }
          }
        }
      }
    `,
  });

  expect(result.errors).toBeFalsy();
  expect(result.data.node).toEqual({
    id: '1',
    name: 'Alice',
    self: {
      id: '1',
      name: 'Alice',
    },
  });
});
