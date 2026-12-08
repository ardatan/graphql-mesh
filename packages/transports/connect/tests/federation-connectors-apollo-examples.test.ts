import { execute, parse } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { buildConnectorsSchema, loadApolloExample } from './federation-connectors-helpers.js';

describe('Federation Connectors - Apollo community examples (executor)', () => {
  it('runs apollo-ecomm-simple against a mocked ecommerce API', async () => {
    const example = loadApolloExample('ecomm-simple.graphql');
    const fetchImpl = async (url: string) => {
      expect(url).toBe('https://ecommerce.demo-api.apollo.dev/products');
      return Response.json({
        products: [
          { id: '1', name: 'Dune', description: 'A book' },
          { id: '2', name: 'Arrival', description: 'Another book' },
        ],
      });
    };
    const schema = buildConnectorsSchema(example, fetchImpl as any);
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          products {
            id
            name
            description
          }
        }
      `),
    });
    expect(result).toEqual({
      data: {
        products: [
          { id: '1', name: 'Dune', description: 'A book' },
          { id: '2', name: 'Arrival', description: 'Another book' },
        ],
      },
    });
  });

  it('runs JSONPlaceholder users example with nested address/company selection', async () => {
    const example = loadApolloExample('jsonplaceholder-users.graphql');
    const fetchImpl = async (url: string) => {
      expect(url).toBe('https://jsonplaceholder.typicode.com/users/1');
      return Response.json({
        id: 1,
        name: 'Leanne Graham',
        username: 'Bret',
        email: 'Sincere@april.biz',
        address: {
          street: 'Kulas Light',
          suite: 'Apt. 556',
          city: 'Gwenborough',
          zipcode: '92998-3874',
          geo: { lat: '-37.3159', lng: '81.1496' },
        },
        phone: '1-770-736-8031 x56442',
        website: 'hildegard.org',
        company: {
          name: 'Romaguera-Crona',
          catchPhrase: 'Multi-layered client-server neural-net',
          bs: 'harness real-time e-markets',
        },
      });
    };
    const schema = buildConnectorsSchema(example, fetchImpl as any);
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          getUser(id: "1") {
            id
            name
            username
            email
            address {
              line1
              line2
              city
              zip
              geo {
                lat
                lng
              }
            }
            company {
              name
              catchPhrase
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      getUser: {
        id: '1',
        name: 'Leanne Graham',
        username: 'Bret',
        email: 'Sincere@april.biz',
        address: {
          line1: 'Kulas Light',
          line2: 'Apt. 556',
          city: 'Gwenborough',
          zip: '92998-3874',
          geo: { lat: '-37.3159', lng: '81.1496' },
        },
        company: {
          name: 'Romaguera-Crona',
          catchPhrase: 'Multi-layered client-server neural-net',
        },
      },
    });
  });

  it('runs JSONPlaceholder posts example with $this entity link', async () => {
    const example = loadApolloExample('jsonplaceholder-posts.graphql');
    const fetchImpl = async (url: string) => {
      if (url.endsWith('/posts/1')) {
        return Response.json({
          id: 1,
          userId: 1,
          title: 'sunt aut facere',
          body: 'quia et suscipit',
        });
      }
      if (url.endsWith('/users/1/posts')) {
        return Response.json([
          { id: 1, userId: 1, title: 'sunt aut facere', body: 'quia et suscipit' },
          { id: 2, userId: 1, title: 'qui est esse', body: 'est rerum tempore' },
        ]);
      }
      throw new Error(`Unexpected URL ${url}`);
    };
    const schema = buildConnectorsSchema(example, fetchImpl as any);
    // Seed a User parent the same way a federation entity representation would.
    const userType = schema.getType('User') as any;
    const postsField = userType.getFields().posts;
    const posts = await postsField.resolve({ id: '1' }, {}, {}, {
      fieldName: 'posts',
      parentType: userType,
      path: { key: 'posts', prev: undefined },
    } as any);
    expect(posts).toEqual([
      { id: 1, userId: 1, title: 'sunt aut facere', body: 'quia et suscipit' },
      { id: 2, userId: 1, title: 'qui est esse', body: 'est rerum tempore' },
    ]);

    const postResult = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          getPost(id: "1") {
            id
            userId
            title
          }
        }
      `),
    });
    expect(postResult).toEqual({
      data: {
        getPost: {
          id: '1',
          userId: '1',
          title: 'sunt aut facere',
        },
      },
    });
  });
});
