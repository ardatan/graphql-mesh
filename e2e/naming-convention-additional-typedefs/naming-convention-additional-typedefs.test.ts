import { parse } from 'graphql';
import { createTenv } from '@e2e/tenv';
import { printWithComments } from '@graphql-tools/utils';

const { compose, service, serve } = createTenv(__dirname);

it('composes the schema with camelCase Connect selection aliases', async () => {
  const composeResult = await compose({
    services: [await service('authors'), await service('books')],
    maskServicePorts: true,
  });
  expect(printWithComments(parse(composeResult.result))).toMatchSnapshot();
});

it('executes Book.author via naming-convention authorId', async () => {
  const composeResult = await compose({
    services: [await service('authors'), await service('books')],
    output: 'graphql',
  });
  const { execute } = await serve({
    supergraph: composeResult.output,
  });
  const result = await execute({
    query: /* GraphQL */ `
      query {
        getBooks {
          id
          title
          authorId
          author {
            id
            name
          }
        }
      }
    `,
  });
  expect(result.errors).toBeUndefined();
  expect(result.data).toEqual({
    getBooks: [
      {
        author: {
          id: '1',
          name: 'F. Scott Fitzgerald',
        },
        authorId: '1',
        id: '1',
        title: 'The Great Gatsby',
      },
      {
        author: {
          id: '2',
          name: 'Harper Lee',
        },
        authorId: '2',
        id: '2',
        title: 'To Kill a Mockingbird',
      },
      {
        author: {
          id: '3',
          name: 'George Orwell',
        },
        authorId: '3',
        id: '3',
        title: '1984',
      },
    ],
  });
});
