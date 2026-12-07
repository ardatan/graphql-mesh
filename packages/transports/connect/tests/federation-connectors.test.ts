import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSchema, execute, parse, type GraphQLScalarType, type GraphQLSchema } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { processConnectDirectives } from '../src/directives/connect.js';
import { processDirectives } from '../src/directives/process.js';
import { processScalarType } from '../src/directives/scalars.js';
import transport from '../src/index.js';

/**
 * Directive SDL required by graphql-js `buildSchema` for Federation Connectors examples
 * (community schemas only @link the specs; they don't inline the directive defs).
 */
const CONNECTOR_DIRECTIVES = /* GraphQL */ `
  directive @link(url: String!, import: [String]) repeatable on SCHEMA
  directive @key(fields: String!, resolvable: Boolean) repeatable on OBJECT | INTERFACE
  directive @shareable on FIELD_DEFINITION | OBJECT
  directive @external on FIELD_DEFINITION | OBJECT
  directive @source(
    name: String!
    http: SourceHTTP!
    errors: ConnectorErrors
    isSuccess: String
  ) repeatable on SCHEMA
  directive @connect(
    source: String
    http: ConnectHTTP
    selection: String!
    entity: Boolean
    errors: ConnectorErrors
    isSuccess: String
  ) repeatable on FIELD_DEFINITION | OBJECT

  input ConnectHTTP {
    GET: String
    HEAD: String
    POST: String
    PUT: String
    PATCH: String
    DELETE: String
    headers: [HTTPHeaderMapping!]
    body: String
    queryParams: String
  }

  input SourceHTTP {
    baseURL: String!
    headers: [HTTPHeaderMapping!]
    queryParams: String
    errors: ConnectorErrors
    isSuccess: String
  }

  input HTTPHeaderMapping {
    name: String!
    value: String
    from: String
  }

  input ConnectorErrors {
    message: String
    extensions: String
  }
`;

function loadApolloExample(relativePath: string): string {
  return readFileSync(join(__dirname, 'fixtures/apollo', relativePath), 'utf8');
}

/**
 * Community examples use `extend schema @link @source`. graphql-js needs a full
 * schema definition that keeps those schema directives (especially `@source`).
 */
function normalizeCommunitySchema(sdl: string): string {
  const match = sdl.match(
    /extend\s+schema([\s\S]*?)(?=\n\s*(?:type|enum|interface|input|scalar)\b)/,
  );
  if (!match) {
    return sdl;
  }
  // Drop comment-only lines inside the schema extension so `@source` stays attached.
  const directives = match[1]
    .split('\n')
    .filter(line => !/^\s*#/.test(line))
    .join('\n')
    .trim();
  const rest = sdl.slice(match.index! + match[0].length);
  const rootOps = [/\btype\s+Query\b/.test(rest) ? '  query: Query' : null]
    .concat(/\btype\s+Mutation\b/.test(rest) ? ['  mutation: Mutation'] : [])
    .filter(Boolean)
    .join('\n');
  return `schema ${directives} {\n${rootOps}\n}\n${rest}`;
}

function buildConnectorsSchema(exampleSdl: string, fetchImpl: typeof fetch): GraphQLSchema {
  const sdl = `${CONNECTOR_DIRECTIVES}\n${normalizeCommunitySchema(exampleSdl)}`;
  const schema = buildSchema(sdl);
  return processConnectDirectives(schema, { globalFetch: fetchImpl as any });
}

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

describe('Federation Connectors error shape', () => {
  const errorSchemaSdl = /* GraphQL */ `
    ${CONNECTOR_DIRECTIVES}

    schema @source(name: "ecomm", http: { baseURL: "https://api.example.com" }) {
      query: Query
    }

    type Query {
      products: [Product]
        @connect(source: "ecomm", http: { GET: "/products" }, selection: "id name")
      users: [User]
        @connect(
          source: "ecomm"
          http: { GET: "/users" }
          selection: "id name"
          errors: { message: "error.message", extensions: "code: error.code status: $status" }
        )
      alwaysOk(id: ID!): Product
        @connect(
          source: "ecomm"
          http: { GET: "/maybe-404/{$args.id}" }
          selection: "id name"
          isSuccess: "$status->match([200, true], [404, true], [@, false])"
        )
    }

    type Product {
      id: ID
      name: String
    }

    type User {
      id: ID
      name: String
    }
  `;

  it('keeps null for list fields when selection yields null (not [null])', async () => {
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecomm", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        products: [Product] @connect(source: "ecomm", http: { GET: "/products" }, selection: "$")
      }
      type Product {
        id: ID
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async () => Response.json(null, { status: 200 })) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          products {
            id
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ products: null });
  });

  it('emits Mesh-compatible default extensions on HTTP failure', async () => {
    const schema = processConnectDirectives(buildSchema(errorSchemaSdl), {
      globalFetch: (async () => Response.json({ message: 'boom' }, { status: 500 })) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          products {
            id
          }
        }
      `),
    });
    expect(result.data).toEqual({ products: null });
    expect(result.errors).toHaveLength(1);
    const err = result.errors![0];
    expect(err.message).toBe('Upstream HTTP Error: 500, Could not invoke operation GET /products');
    expect(err.extensions).toMatchObject({
      code: 'CONNECTOR_FETCH',
      serviceName: 'ecomm',
      connector: { coordinate: 'ecomm:Query.products@connect[0]' },
      request: { method: 'GET' },
      response: { status: 500, body: { message: 'boom' } },
    });
    // Default shape uses `response.status` only - no duplicate top-level `status`.
    expect((err.extensions as any).status).toBeUndefined();
    // Yoga promotes `extensions.http.status` to the gateway HTTP status - omit it.
    expect((err.extensions as any).http?.status).toBeUndefined();
    expect((err.extensions as any).service).toBeUndefined();
    expect((err.extensions as any).request.url).toContain('/products');
  });

  it('applies errors.message / errors.extensions customizations', async () => {
    const schema = processConnectDirectives(buildSchema(errorSchemaSdl), {
      globalFetch: (async () =>
        Response.json({ error: { message: 'Nope!', code: 'USER_GONE' } }, { status: 404 })) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          users {
            id
          }
        }
      `),
    });
    expect(result.errors![0].message).toBe('Nope!');
    expect(result.errors![0].extensions).toMatchObject({
      code: 'USER_GONE',
      serviceName: 'ecomm',
      connector: { coordinate: 'ecomm:Query.users@connect[0]' },
      response: { status: 404 },
      // Mapped via `@connect(errors.extensions:)` - kept, not invented by default.
      status: 404,
    });
    expect((result.errors![0].extensions as any).http?.status).toBeUndefined();
    expect((result.errors![0].extensions as any).service).toBeUndefined();
  });

  it('honors isSuccess for selected status codes', async () => {
    const schema = processConnectDirectives(buildSchema(errorSchemaSdl), {
      globalFetch: (async () =>
        Response.json({ id: 'missing', name: null }, { status: 404 })) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          alwaysOk(id: "x") {
            id
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      alwaysOk: { id: 'missing', name: null },
    });
  });
});

describe('Federation Connectors queryParams / qs bake', () => {
  it('serializes deepObject query params as filter[name]=value', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        search(created: CreatedInput): [Pet]
          @connect(
            source: "api"
            http: { GET: "/search", queryParams: "{ created: $args.created }" }
            selection: "name"
          )
      }

      input CreatedInput {
        gt: Int
        lt: Int
      }

      type Pet {
        name: String
      }
    `;
    // Nested object query values stringify as deepObject via qs defaults.
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json([{ name: 'Bob' }]);
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          search(created: { gt: 1, lt: 10 }) {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(urls[0]).toContain('created%5Bgt%5D=1');
    expect(urls[0]).toContain('created%5Blt%5D=10');
  });

  it('does not double-suffix baked ids[] when global arrayFormat is brackets', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        search(ids: [String]): [Pet]
          @connect(
            source: "api"
            http: { GET: "/search", queryParams: "{ \\"ids[]\\": $args.ids }" }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      queryStringOptions: { arrayFormat: 'brackets', indices: true },
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json([{ name: 'Bob' }]);
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          search(ids: ["a", "b"]) {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    // Decoded: ids[]=a&ids[]=b - not ids[][] / ids[][0]
    expect(urls[0]).toContain('ids%5B%5D=a');
    expect(urls[0]).toContain('ids%5B%5D=b');
    expect(urls[0]).not.toContain('ids%5B%5D%5B%5D');
    expect(urls[0]).not.toContain('ids%5B%5D%5B0%5D');
  });

  it('evaluates shared queryParams methods via json-selection', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        search(ids: [String], flag: Boolean, n: Int, q: String): [Pet]
          @connect(
            source: "api"
            http: {
              GET: "/search"
              queryParams: """
                {
                  ids: $args.ids->joinNotNull(",")
                  flag: $args.flag->jsonStringify()
                  n: $args.n->toString()
                  label: $args.flag->match([true, "yes"], [@, "no"])
                  q: {$args.q}
                  src: "mesh"
                }
              """
            }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json([{ name: 'Bob' }]);
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          search(ids: ["a", null, "b"], flag: true, n: 7, q: "hi") {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    const decoded = decodeURIComponent(urls[0]);
    expect(decoded).toContain('ids=a,b');
    expect(decoded).toContain('flag=true');
    expect(decoded).toContain('n=7');
    expect(decoded).toContain('label=yes');
    expect(decoded).toContain('q=hi');
    expect(decoded).toContain('src=mesh');
  });

  it('preserves qs charset for pre-bracketed keys', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        search(tags: [String]): [Pet]
          @connect(
            source: "api"
            http: { GET: "/search", queryParams: "{ \\"tags[]\\": $args.tags }" }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      queryStringOptions: {
        arrayFormat: 'brackets',
        indices: true,
        charset: 'iso-8859-1',
      },
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json([{ name: 'Bob' }]);
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          search(tags: ["æ"]) {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    // iso-8859-1 encodes æ as %E6 (not UTF-8 %C3%A6), without doubling [].
    expect(urls[0]).toContain('tags%5B%5D=%E6');
    expect(urls[0]).not.toContain('%C3%A6');
  });
});

describe('Federation Connectors HTTP / templates', () => {
  it('percent-encodes path template expression values', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(source: "Pets", http: { GET: "/pet/{$args.petId}" }, selection: "name")
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "1?admin=true") {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:3000/pet/1%3Fadmin%3Dtrue']);
  });

  it('keeps absolute http(s) path inserts unencoded (not field-name special-cased)', async () => {
    // Any expression that resolves to an absolute URL must stay raw so
    // `{$this.entityUrl}/children` is a follow-up request, not one encoded segment.
    const urls: string[] = [];
    const entityUrl = 'http://127.0.0.1:46137/users/user-ada/drives/drive-1/root';
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Graph", http: { baseURL: "http://127.0.0.1:9999" }) {
        query: Query
      }

      type Query {
        root: DriveItem
          @connect(
            source: "Graph"
            http: { GET: "/drives/drive-1/root" }
            selection: "id entityUrl: $->get(\\"@odata.id\\")"
          )
      }

      type DriveItem {
        id: String
        entityUrl: String
        children: [DriveItem]
          @connect(
            source: "Graph"
            http: { GET: "{$this.entityUrl}/children" }
            selection: "$.value { id }"
          )
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        if (String(url).endsWith('/drives/drive-1/root')) {
          return Response.json({ id: 'root', '@odata.id': entityUrl });
        }
        return Response.json({ value: [{ id: 'child-1' }] });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          root {
            id
            children {
              id
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      root: { id: 'root', children: [{ id: 'child-1' }] },
    });
    expect(urls[1]).toBe(`${entityUrl}/children`);
    expect(urls[1]).not.toContain(encodeURIComponent('http://'));
    expect(urls[1]).not.toContain('http://127.0.0.1:9999/http');
  });

  it('percent-encodes absolute URLs in query values but not request-target path starts', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        lookup(url: String!): String
          @connect(source: "Api", http: { GET: "/lookup?url={$args.url}" }, selection: "$")
        item(id: String): String
          @connect(source: "Api", http: { GET: "/items/{$args.id:unknown}" }, selection: "$")
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return new Response('ok', { headers: { 'content-type': 'text/plain' } });
      }) as any,
    });
    const lookup = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          lookup(url: "https://x/a?b=1&admin=true")
        }
      `),
    });
    expect(lookup.errors).toBeUndefined();
    expect(urls[0]).toBe(
      `http://localhost:3000/lookup?url=${encodeURIComponent('https://x/a?b=1&admin=true')}`,
    );
    expect(urls[0]).not.toContain('admin=true');

    urls.length = 0;
    for (const id of [null, '']) {
      const result = await execute({
        schema,
        document: parse(/* GraphQL */ `
          query ($id: String) {
            item(id: $id)
          }
        `),
        variableValues: { id },
      });
      expect(result.errors).toBeUndefined();
    }
    // null / "" with `:unknown` default still resolve to the default segment.
    expect(urls.filter(u => u.endsWith('/items/unknown'))).toHaveLength(2);
  });

  it('resolves {$root} as the parent object and applies modifiers on Connect defaults', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        parent: Item
          @connect(source: "Api", http: { GET: "/parents/1" }, selection: "id")
        labeled(id: String): String
          @connect(
            source: "Api"
            http: { GET: "/items/{$args.id:unknown|uppercase}" }
            selection: "$"
          )
      }

      type Item {
        id: ID!
        child: String
          @connect(source: "Api", http: { GET: "/items/{$root.id}" }, selection: "$")
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        if (String(url).endsWith('/parents/1')) {
          return Response.json({ id: '42' });
        }
        return new Response('ok', { headers: { 'content-type': 'text/plain' } });
      }) as any,
    });

    const rootResult = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          parent {
            id
            child
          }
        }
      `),
    });
    expect(rootResult.errors).toBeUndefined();
    expect(urls.some(u => u.endsWith('/items/42'))).toBe(true);

    urls.length = 0;
    for (const id of [null, '']) {
      const result = await execute({
        schema,
        document: parse(/* GraphQL */ `
          query ($id: String) {
            labeled(id: $id)
          }
        `),
        variableValues: { id },
      });
      expect(result.errors).toBeUndefined();
    }
    expect(urls.filter(u => u.endsWith('/items/UNKNOWN'))).toHaveLength(2);
  });

  it('does not double-encode already percent-encoded path segments when |preEncoded', async () => {
    // Opt-in only: Wiki OpenAPI stamps `|preEncoded` for URI-encoded article titles.
    // Default Apollo encode would turn `%3F` into `%253F`.
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Wiki", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        article(title: String!): String
          @connect(source: "Wiki", http: { GET: "/page/{$args.title|preEncoded}" }, selection: "$")
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return new Response('ok', { headers: { 'content-type': 'text/plain' } });
      }) as any,
    });
    const preEncoded = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          article(title: "Are_You_the_One%3F")
        }
      `),
    });
    expect(preEncoded.errors).toBeUndefined();
    expect(urls[0]).toBe('http://localhost:3000/page/Are_You_the_One%3F');

    urls.length = 0;
    const raw = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          article(title: "Are_You_the_One?")
        }
      `),
    });
    expect(raw.errors).toBeUndefined();
    expect(urls[0]).toBe('http://localhost:3000/page/Are_You_the_One%3F');
  });

  it('encodes literal percent sequences once without |preEncoded (Apollo default)', async () => {
    // Raw `100%25` must become `100%2525` so upstream decodes back to `100%25`.
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): String
          @connect(source: "Pets", http: { GET: "/pet/{$args.petId}" }, selection: "$")
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return new Response('ok', { headers: { 'content-type': 'text/plain' } });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "100%25")
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:3000/pet/100%2525']);
  });

  it('processScalarType enforces @regexp on executable / subgraph schemas', () => {
    // Lean SG strips `@regexp` for Apollo Router carry-over; subgraph and
    // executable schemas keep it for processScalarType (here, not composition).
    const schema = buildSchema(/* GraphQL */ `
      directive @regexp(pattern: String!) on SCALAR
      scalar Code @regexp(pattern: "^[A-Z]{2}$")
      type Query {
        code: Code
      }
    `);
    const Code = schema.getType('Code') as GraphQLScalarType;
    processScalarType(Code);
    expect(Code.serialize('AB')).toBe('AB');
    expect(() => Code.serialize('abc')).toThrow(/must match/);
  });

  it('@regexp via processDirectives match/reject on execute', async () => {
    // Moved from fusion-composition: composition must not depend on transport-connect /
    // Gateway. processDirectives applies @regexp then Connect resolvers.
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      directive @regexp(pattern: String!) on SCALAR
      schema @source(name: "api", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      scalar Code @regexp(pattern: "^[A-Z]{2}$")
      type Query {
        code: Code @connect(source: "api", http: { GET: "/code" }, selection: "$")
      }
    `;
    const run = async (body: string) => {
      const schema = processDirectives(buildSchema(sdl), {
        globalFetch: (async () => Response.json(body)) as any,
      });
      return execute({
        schema,
        document: parse(/* GraphQL */ `
          {
            code
          }
        `),
      });
    };
    await expect(run('AB')).resolves.toMatchObject({ data: { code: 'AB' } });
    const bad = await run('abc');
    expect(bad.data?.code ?? null).toBeNull();
    expect(bad.errors?.some(e => /must match/i.test(String(e.message)))).toBe(true);
  });

  it('interpolates $context.headers bracket accessors with defaults in baseURL', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "http://localhost:{$context.headers['x-upstream-port']:4001}" }
        ) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(source: "Pets", http: { GET: "/pet/{$args.petId}" }, selection: "name")
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: {
        headers: {
          'x-upstream-port': '5555',
        },
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ pet: { name: 'Bob' } });
    expect(urls).toEqual(['http://localhost:5555/pet/pet200']);
  });

  it('preserves colons inside Mesh :default URL values', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "{$context.headers['x-upstream-origin']:https://example.com:8443}" }
        ) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(source: "Pets", http: { GET: "/pet/{$args.petId}" }, selection: "name")
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: { headers: {} },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['https://example.com:8443/pet/pet200']);
  });

  it('uses Mesh :default when $context.headers bracket accessor is missing', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "http://localhost:{$context.headers['x-upstream-port']:4001}" }
        ) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(source: "Pets", http: { GET: "/pet/{$args.petId}" }, selection: "name")
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: { headers: {} },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:4001/pet/pet200']);
  });

  it('uses ?? when $context.headers bracket accessor is missing', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "http://localhost:{$context.headers['x-upstream-port'] ?? 4001}" }
        ) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(source: "Pets", http: { GET: "/pet/{$args.petId}" }, selection: "name")
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: { headers: {} },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:4001/pet/pet200']);
  });

  it('keeps a quoted ?? fallback inside a {$...} path template', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "http://localhost:4001" }) {
        query: Query
      }

      type Query {
        item(id: String): Item
          @connect(
            source: "Pets"
            http: { GET: "/items/{$args.id ?? $(\\"unknown\\")}" }
            selection: "name"
          )
      }

      type Item {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const missing = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          item {
            name
          }
        }
      `),
    });
    expect(missing.errors).toBeUndefined();
    const present = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($id: String) {
          item(id: $id) {
            name
          }
        }
      `),
      variableValues: { id: 'abc' },
    });
    expect(present.errors).toBeUndefined();
    expect(urls).toEqual([
      'http://localhost:4001/items/unknown',
      'http://localhost:4001/items/abc',
    ]);
  });

  it('expands $(...) literals inside Mesh :default values', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "http://localhost:{$context.headers['x-upstream-port']:$(4001)}" }
        ) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(source: "Pets", http: { GET: "/pet/{$args.petId}" }, selection: "name")
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: { headers: {} },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:4001/pet/pet200']);
  });

  it('path-encodes quoted ?? fallbacks that contain braces', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "http://localhost:4001" }) {
        query: Query
      }

      type Query {
        item(id: String): Item
          @connect(
            source: "Pets"
            http: { GET: "/items/{$args.id ?? $(\\"a{b}\\")}" }
            selection: "name"
          )
      }

      type Item {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          item {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:4001/items/a%7Bb%7D']);
  });

  it('does not re-parse evaluated ?? header values as templates', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const prevSecret = process.env.SECRET;
    process.env.SECRET = 'should-not-leak';
    try {
      const schema = buildSchema(/* GraphQL */ `
        directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
        directive @connect(
          source: String
          http: ConnectHTTP
          selection: String!
        ) repeatable on FIELD_DEFINITION
        input SourceHTTP {
          baseURL: String!
        }
        input HTTPHeaderMapping {
          name: String!
          value: String
          from: String
        }
        input ConnectHTTP {
          GET: String
          headers: [HTTPHeaderMapping!]
        }
        extend schema @source(name: "api", http: { baseURL: "https://api.example.test" })
        type Query {
          ping(token: String): String
            @connect(
              source: "api"
              http: {
                GET: "/ping"
                headers: [{ name: "x-token", value: "{$args.token ?? \\"anonymous\\"}" }]
              }
              selection: "$.ok"
            )
        }
      `);
      const executable = processDirectives(schema, {
        globalFetch: async (_url, init) => {
          seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
          return Response.json({ ok: 'yes' });
        },
      });
      const res = await execute({
        schema: executable,
        document: parse('query ($token: String) { ping(token: $token) }'),
        variableValues: { token: '{env.SECRET}' },
      });
      expect(res.errors).toBeUndefined();
      expect(res.data).toEqual({ ping: 'yes' });
      expect(seenHeaders[0]).toMatchObject({ 'x-token': '{env.SECRET}' });
      expect(seenHeaders[0]['x-token']).not.toContain('should-not-leak');
    } finally {
      if (prevSecret === undefined) {
        delete process.env.SECRET;
      } else {
        process.env.SECRET = prevSecret;
      }
    }
  });

  it('still expands a standalone $("...") literal outside braces', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "http://localhost:4001" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(
            source: "Pets"
            http: { GET: "/prefix-$(\\"pet\\")/{$args.petId}" }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:4001/prefix-pet/pet200']);
  });

  it('uses ?? in baseURL when $context.headers bracket accessor is present', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "http://localhost:{$context.headers['x-upstream-port'] ?? 4001}" }
        ) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(source: "Pets", http: { GET: "/pet/{$args.petId}" }, selection: "name")
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: {
        headers: {
          'x-upstream-port': '5555',
        },
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ pet: { name: 'Bob' } });
    expect(urls).toEqual(['http://localhost:5555/pet/pet200']);
  });

  it('interpolates {$request.headers…->first} and bracket keys in Connect HTTP headers', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "https://api.example.test" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(
            source: "Pets"
            http: {
              GET: "/pet/{$args.petId}"
              headers: [
                { name: "authorization", value: "{$request.headers.authorization->first}" }
                { name: "x-tenant", value: "{$request.headers['x-tenant']->first}" }
                { name: "x-forwarded-for", value: "{$request.headers.x-forwarded-for}" }
              ]
            }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: RequestInit) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: {
        headers: {
          authorization: 'Bearer secret',
          'x-tenant': 'acme',
          'x-forwarded-for': ['1.1.1.1', '2.2.2.2'],
        },
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ pet: { name: 'Bob' } });
    expect(seenHeaders[0]).toMatchObject({
      authorization: 'Bearer secret',
      'x-tenant': 'acme',
      'x-forwarded-for': '1.1.1.1, 2.2.2.2',
    });
  });

  it('interpolates {$request.headers…} bracket accessors in baseURL via Mesh interpolator', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Pets"
          http: { baseURL: "http://localhost:{$request.headers['x-upstream-port']->first:4001}" }
        ) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(source: "Pets", http: { GET: "/pet/{$args.petId}" }, selection: "name")
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const withHeader = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: {
        headers: {
          'x-upstream-port': '5555',
        },
      },
    });
    expect(withHeader.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:5555/pet/pet200']);

    urls.length = 0;
    const missing = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: { headers: {} },
    });
    expect(missing.errors).toBeUndefined();
    expect(urls).toEqual(['http://localhost:4001/pet/pet200']);
  });

  it('applies Mesh :default for missing bracketed {$request.headers} without ->first', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "https://api.example.test" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(
            source: "Pets"
            http: {
              GET: "/pet/{$args.petId}"
              headers: [{ name: "x-tenant", value: "{$request.headers['x-tenant']:public}" }]
            }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: RequestInit) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const missing = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: { headers: {} },
    });
    expect(missing.errors).toBeUndefined();
    expect(seenHeaders[0]).toMatchObject({ 'x-tenant': 'public' });
  });

  it('resolves from: headers with Fetch request headers before plain context.headers', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "https://api.example.test" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(
            source: "Pets"
            http: {
              GET: "/pet/{$args.petId}"
              headers: [{ name: "authorization", from: "authorization" }]
            }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: RequestInit) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const fetchHeaders = new Headers();
    fetchHeaders.set('authorization', 'from-fetch');
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          pet(petId: "pet200") {
            name
          }
        }
      `),
      contextValue: {
        request: { headers: fetchHeaders },
        headers: { authorization: 'from-plain' },
      },
    });
    expect(result.errors).toBeUndefined();
    expect(seenHeaders[0]).toMatchObject({ authorization: 'from-fetch' });
  });

  it('joins plain from: header arrays with ", " and skips empty arrays', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Pets", http: { baseURL: "https://api.example.test" }) {
        query: Query
      }

      type Query {
        pet(petId: String!): Pet
          @connect(
            source: "Pets"
            http: {
              GET: "/pet/{$args.petId}"
              headers: [{ name: "authorization", from: "authorization" }]
            }
            selection: "name"
          )
      }

      type Pet {
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: RequestInit) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json({ name: 'Bob' });
      }) as any,
    });
    const query = parse(/* GraphQL */ `
      {
        pet(petId: "pet201") {
          name
        }
      }
    `);
    const joined = await execute({
      schema,
      document: query,
      contextValue: {
        request: { headers: { authorization: ['a', 'b'] } },
        headers: { authorization: 'from-context' },
      },
    });
    expect(joined.errors).toBeUndefined();
    expect(seenHeaders[0]).toMatchObject({ authorization: 'a, b' });

    const fallback = await execute({
      schema,
      document: query,
      contextValue: {
        request: { headers: { authorization: [] } },
        headers: { authorization: 'from-context' },
      },
    });
    expect(fallback.errors).toBeUndefined();
    expect(seenHeaders[1]).toMatchObject({ authorization: 'from-context' });
  });

  it('evaluates multi-field virtual connector selections with $args', async () => {
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema {
        query: Query
      }

      type Query {
        rename(id: ID!): Renamed @connect(selection: "id: $args.id")
      }

      type Renamed {
        id: ID
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {});
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          rename(id: "abc") {
            id
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ rename: { id: 'abc' } });
  });

  it('applies selection methods on virtual $args paths (ids->first)', async () => {
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema {
        query: Query
      }

      type Query {
        firstId(ids: [ID!]!): Renamed @connect(selection: "id: $args.ids->first")
      }

      type Renamed {
        id: ID
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {});
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          firstId(ids: ["a", "b"]) {
            id
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ firstId: { id: 'a' } });
  });

  it('exposes Query._entities from entity:true and type-level @connect (Hive path)', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecomm", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        user(id: ID!): User
          @connect(
            source: "ecomm"
            http: { GET: "/users/{$args.id}" }
            selection: "id name"
            entity: true
          )
      }

      type User @key(fields: "id") {
        id: ID!
        name: String
      }

      type Product
        @key(fields: "id")
        @connect(source: "ecomm", http: { GET: "/products/{$this.id}" }, selection: "id title") {
        id: ID!
        title: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        if (String(url).includes('/users/')) {
          return Response.json({ id: '5', name: 'Ada' });
        }
        return Response.json({ id: '9', title: 'Widget' });
      }) as any,
    });

    expect(schema.getQueryType()?.getFields()._entities).toBeDefined();
    expect(schema.getType('_Entity')).toBeDefined();

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on User {
              id
              name
            }
            ... on Product {
              id
              title
            }
          }
        }
      `),
      variableValues: {
        representations: [
          { __typename: 'User', id: '5' },
          { __typename: 'Product', id: '9' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      _entities: [
        { id: '5', name: 'Ada' },
        { id: '9', title: 'Widget' },
      ],
    });
    expect(urls).toEqual(['https://api.example.com/users/5', 'https://api.example.com/products/9']);
  });

  it('fills missing fields on entity stubs via resolveReference (Hive same-subgraph path)', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "billing", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        getCustomer(id: ID!): Customer
          @connect(
            source: "billing"
            http: { GET: "/customers/{$args.id}" }
            selection: "id name"
            entity: true
          )
        getInvoice(id: ID!): Invoice
          @connect(
            source: "billing"
            http: { GET: "/invoices/{$args.id}" }
            selection: "id customerId customer: { __typename: $(\\"Customer\\") id: customerId }"
          )
      }

      type Customer @key(fields: "id") {
        id: ID!
        name: String
      }

      type Invoice {
        id: ID!
        customerId: ID!
        customer: Customer
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        if (String(url).includes('/customers/')) {
          return Response.json({ id: 'c1', name: 'Ada Lovelace' });
        }
        return Response.json({ id: 'inv1', customerId: 'c1' });
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          getInvoice(id: "inv1") {
            id
            customerId
            customer {
              id
              name
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      getInvoice: {
        id: 'inv1',
        customerId: 'c1',
        customer: { id: 'c1', name: 'Ada Lovelace' },
      },
    });
    expect(urls).toEqual([
      'https://api.example.com/invoices/inv1',
      'https://api.example.com/customers/c1',
    ]);
  });

  it('keeps connector arg metadata when a same-named entity field is hydrated', async () => {
    // Query.product and Product.product share a field name. Stub hydration forwards
    // Product.product's info into resolveReference → Query.product; activeField must
    // compare the full coordinate or the connector's `id` arg metadata is lost.
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "shop", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        product(id: ID!): Product
          @connect(
            source: "shop"
            http: { GET: "/products/{$args.id}" }
            selection: "id name product"
            entity: true
          )
      }

      type Product @key(fields: "id") {
        id: ID!
        name: String
        product: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({
          id: 'p1',
          name: 'Widget',
          product: 'SKU-1',
        });
      }) as any,
    });

    const productType = schema.getType('Product') as any;
    expect(typeof productType.resolveReference).toBe('function');
    // Simulate Hive stub hydration: missing Product.product forwards that field's info.
    const productFields = productType.getFields();
    const productFieldInfo = {
      fieldName: 'product',
      parentType: productType,
      schema,
      returnType: productFields.product.type,
      path: { key: 'product', typename: 'Product' },
      fragments: {},
      graphQLErrors: [],
      rootValue: null,
      operation: null,
      variableValues: {},
    } as any;
    const full = await productType.resolveReference({ id: 'p1' }, {}, productFieldInfo);
    expect(full).toMatchObject({ id: 'p1', name: 'Widget', product: 'SKU-1' });
    expect(urls).toEqual(['https://api.example.com/products/p1']);
  });

  it('promotes bare resolveReference into extensions before _entities mapSchema rebuild', async () => {
    // preserveExistingFieldResolvers accepts a bare Product.resolveReference and skips
    // replacement. Without promoting into Apollo extensions first, installQueryField's
    // mapSchema drops the bare property and remirror cannot restore it — stub hydration
    // then skips the type and missing fields stay null.
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "shop", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        product(id: ID!): Product
          @connect(
            source: "shop"
            http: { GET: "/products/{$args.id}" }
            selection: "id name"
            entity: true
          )
      }

      type Product @key(fields: "id") {
        id: ID!
        name: String
      }
    `;
    const schema = buildSchema(sdl);
    const productBefore = schema.getType('Product') as any;
    const bareResolveReference = (ref: { id: string }) => ({
      id: ref.id,
      name: 'from-bare',
    });
    productBefore.resolveReference = bareResolveReference;
    expect(productBefore.extensions?.apollo?.subgraph?.resolveReference).toBeUndefined();

    const out = processConnectDirectives(schema, {
      preserveExistingFieldResolvers: true,
      globalFetch: (async () => Response.json({ id: 'p1', name: 'ignored' })) as any,
    });
    const productAfter = out.getType('Product') as any;
    expect(typeof productAfter.resolveReference).toBe('function');
    expect(typeof productAfter.extensions?.apollo?.subgraph?.resolveReference).toBe('function');
    expect(productAfter.resolveReference).toBe(
      productAfter.extensions.apollo.subgraph.resolveReference,
    );

    const result = await execute({
      schema: out,
      document: parse(/* GraphQL */ `
        {
          _entities(representations: [{ __typename: "Product", id: "p1" }]) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      _entities: [{ id: 'p1', name: 'from-bare' }],
    });
  });

  it('repairs bare Federation-extracted Query._entities (Hive subgraph path)', async () => {
    // Hive extracts subgraph SDL from the supergraph - Query already has `_entities`
    // with no resolver. processConnectDirectives must install resolveReference dispatch
    // instead of early-returning (otherwise defaultFieldResolver → null → NonNull error).
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      scalar _Any
      union _Entity = Airline
      schema @source(name: "Trippin", http: { baseURL: "https://odata.example.com" }) {
        query: Query
      }

      type Query {
        _entities(representations: [_Any!]!): [_Entity]!
        AirlinesByAirlineCode(AirlineCode: String!): Airline
          @connect(
            source: "Trippin"
            http: { GET: "/Airlines/{$args.AirlineCode}/" }
            selection: "AirlineCode Name"
            entity: true
          )
      }

      type Airline
        @key(fields: "AirlineCode")
        @connect(
          source: "Trippin"
          http: { GET: "/Airlines/{$this.AirlineCode}/" }
          selection: "AirlineCode Name"
          entity: true
        ) {
        AirlineCode: String!
        Name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ AirlineCode: 'AA', Name: 'American Airlines' });
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on Airline {
              AirlineCode
              Name
            }
          }
        }
      `),
      variableValues: {
        representations: [{ __typename: 'Airline', AirlineCode: 'AA' }],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      _entities: [{ AirlineCode: 'AA', Name: 'American Airlines' }],
    });
    expect(urls).toEqual(['https://odata.example.com/Airlines/AA/']);
  });

  it('resolves OData-shaped Airline/Person via Query._entities (no Mesh @merge)', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Trippin"
          http: {
            baseURL: "https://odata.example.com"
            headers: [{ name: "Accept", value: "application/json;odata.metadata=minimal" }]
          }
        ) {
        query: Query
      }

      type Query {
        AirlinesByAirlineCode(AirlineCode: String!): Airline
          @connect(
            source: "Trippin"
            http: { GET: "/Airlines/{$args.AirlineCode}/" }
            selection: "AirlineCode Name"
            entity: true
          )
      }

      type Airline
        @key(fields: "AirlineCode")
        @connect(
          source: "Trippin"
          http: { GET: "/Airlines/{$this.AirlineCode}/" }
          selection: "AirlineCode Name"
          entity: true
        ) {
        AirlineCode: String!
        Name: String
      }

      type Person
        @key(fields: "UserName")
        @connect(
          source: "Trippin"
          http: { GET: "/People/{$this.UserName}/" }
          selection: "UserName FirstName"
          entity: true
        ) {
        UserName: String!
        FirstName: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        if (String(url).includes('/Airlines/')) {
          return Response.json({ AirlineCode: 'AA', Name: 'American Airlines' });
        }
        return Response.json({ UserName: 'russellwhyte', FirstName: 'Russell' });
      }) as any,
    });

    expect(schema.getQueryType()?.getFields()._entities).toBeDefined();
    const entityUnion = schema.getType('_Entity') as { getTypes?: () => { name: string }[] };
    const entityNames = (entityUnion.getTypes?.() || []).map(t => t.name).sort();
    expect(entityNames).toEqual(['Airline', 'Person']);

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on Airline {
              AirlineCode
              Name
            }
            ... on Person {
              UserName
              FirstName
            }
          }
        }
      `),
      variableValues: {
        representations: [
          { __typename: 'Airline', AirlineCode: 'AA' },
          { __typename: 'Person', UserName: 'russellwhyte' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      _entities: [
        { AirlineCode: 'AA', Name: 'American Airlines' },
        { UserName: 'russellwhyte', FirstName: 'Russell' },
      ],
    });
    expect(urls).toEqual([
      'https://odata.example.com/Airlines/AA/',
      'https://odata.example.com/People/russellwhyte/',
    ]);
  });

  it('bakes Mesh _response with Apollo-portable selection + runtime url/statusText/headers', async () => {
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      scalar JSON
      schema @source(name: "meta", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        thing: Thing
          @connect(
            source: "meta"
            http: { GET: "/thing" }
            selection: """
            $ _response: { method: $("GET") status: $status body: $ }
            """
          )
      }
      type Thing {
        id: ID
        _response: ResponseMetadata
      }
      type ResponseMetadata {
        url: String
        method: String
        status: Int
        statusText: String
        headers: JSON
        body: JSON
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async () =>
        Response.json(
          { id: '1' },
          { status: 201, statusText: 'Created', headers: { 'x-trace': 'abc' } },
        )) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          thing {
            id
            _response {
              url
              method
              status
              statusText
              headers
              body
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      thing: {
        id: '1',
        _response: {
          url: 'https://api.example.com/thing',
          method: 'GET',
          status: 201,
          statusText: 'Created',
          headers: expect.objectContaining({ 'x-trace': 'abc' }),
          body: { id: '1' },
        },
      },
    });
  });

  it('merges baked requestBaseBody literals under $args.input in http.body', async () => {
    const bodies: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "API", http: { baseURL: "http://localhost" }) {
        query: Query
      }

      type Query {
        create(input: CreateInput!): Ok
          @connect(
            source: "API"
            http: {
              POST: "/items"
              body: """
              {
                api_key: $("secret")
                ...$args.input
              }
              """
            }
            selection: "ok"
          )
      }

      input CreateInput {
        name: String
      }

      type Ok {
        ok: Boolean
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: RequestInit) => {
        bodies.push(String(init?.body ?? ''));
        return Response.json({ ok: true });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          create(input: { name: "Ada" }) {
            ok
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(JSON.parse(bodies[0])).toEqual({ api_key: 'secret', name: 'Ada' });
  });

  it('preserves literal ampersands in connector path segments under url-join@6', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "API", http: { baseURL: "https://example.com" }) {
        query: Query
      }

      type Query {
        item: Ok @connect(source: "API", http: { GET: "/a&b" }, selection: "ok")
      }

      type Ok {
        ok: Boolean
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(url);
        return Response.json({ ok: true });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          item {
            ok
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['https://example.com/a&b']);
  });

  it.each([
    ['/users:lookup', 'users:lookup'],
    ['users:lookup', 'users:lookup'],
    ['/pets/1', 'pets/1'],
    ['pets/1', 'pets/1'],
    ['/', '/'],
  ])('keeps relative connector path %s relative when no baseURL is set', async (path, expected) => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "API", http: { headers: [] }) {
        query: Query
      }

      type Query {
        item: Ok @connect(source: "API", http: { GET: ${JSON.stringify(path)} }, selection: "ok")
      }

      type Ok {
        ok: Boolean
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(url);
        return Response.json({ ok: true });
      }) as any,
    });
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          item {
            ok
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual([expected]);
  });

  it('rejects core/v0.1 pubsub imports in transport-connect getSubgraphExecutor and accepts pubsub/v0.1', () => {
    const makeSubgraph = (linkUrl: string, importArg: string) =>
      buildSchema(
        /* GraphQL */ `
          ${CONNECTOR_DIRECTIVES}
          directive @pubsubOperation(subgraph: String, pubsubTopic: String) on FIELD_DEFINITION
          extend schema @link(url: "${linkUrl}", import: ${importArg})

          type Query {
            ok: String
          }
          type Subscription {
            itemCreated: String @pubsubOperation(pubsubTopic: "item_created")
          }
        `,
        { assumeValid: true, assumeValidSDL: true },
      );

    expect(() =>
      transport.getSubgraphExecutor({
        subgraphName: 'events',
        transportEntry: { kind: 'connect', subgraph: 'events' },
        subgraph: makeSubgraph('https://specs.graphql-mesh.dev/core/v0.1', '["@pubsubOperation"]'),
        getTransportExecutor: () => {
          throw new Error('unused');
        },
        log: console as any,
      }),
    ).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );

    expect(() =>
      transport.getSubgraphExecutor({
        subgraphName: 'events',
        transportEntry: { kind: 'connect', subgraph: 'events' },
        subgraph: makeSubgraph('https://specs.graphql-mesh.dev/core/v0.1', '"@pubsubOperation"'),
        getTransportExecutor: () => {
          throw new Error('unused');
        },
        log: console as any,
      }),
    ).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );

    expect(() =>
      transport.getSubgraphExecutor({
        subgraphName: 'events',
        transportEntry: { kind: 'connect', subgraph: 'events' },
        subgraph: makeSubgraph(
          'https://specs.graphql-mesh.dev/pubsub/v0.1',
          '["@pubsubOperation"]',
        ),
        getTransportExecutor: () => {
          throw new Error('unused');
        },
        log: console as any,
      }),
    ).not.toThrow();
  });

  it('sends explicitly empty string args in both {args.*} and {$args.*} connect headers', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const schema = buildSchema(/* GraphQL */ `
      directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
      directive @connect(
        source: String
        http: ConnectHTTP
        selection: String!
      ) repeatable on FIELD_DEFINITION
      input SourceHTTP {
        baseURL: String!
      }
      input HTTPHeaderMapping {
        name: String!
        value: String
        from: String
      }
      input ConnectHTTP {
        GET: String
        headers: [HTTPHeaderMapping!]
      }
      extend schema @source(name: "api", http: { baseURL: "https://api.example.test" })
      type Query {
        ping(legacyToken: String, dollarToken: String): String
          @connect(
            source: "api"
            http: {
              GET: "/ping"
              headers: [
                { name: "x-legacy", value: "{args.legacyToken}" }
                { name: "x-dollar", value: "{$args.dollarToken}" }
              ]
            }
            selection: "$.ok"
          )
      }
    `);
    const executable = processDirectives(schema, {
      globalFetch: async (_url, init) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json({ ok: 'yes' });
      },
    });
    const res = await execute({
      schema: executable,
      document: parse('{ ping(legacyToken: "", dollarToken: "") }'),
    });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({ ping: 'yes' });
    expect(seenHeaders[0]).toMatchObject({ 'x-legacy': '', 'x-dollar': '' });
  });

  it('skips empty nested-arg headers when the leaf path is missing', async () => {
    const seenHeaders: Array<Record<string, string>> = [];
    const schema = buildSchema(/* GraphQL */ `
      directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
      directive @connect(
        source: String
        http: ConnectHTTP
        selection: String!
      ) repeatable on FIELD_DEFINITION
      input SourceHTTP {
        baseURL: String!
      }
      input HTTPHeaderMapping {
        name: String!
        value: String
        from: String
      }
      input ConnectHTTP {
        GET: String
        headers: [HTTPHeaderMapping!]
      }
      input AuthInput {
        token: String
      }
      extend schema @source(name: "api", http: { baseURL: "https://api.example.test" })
      type Query {
        ping(input: AuthInput): String
          @connect(
            source: "api"
            http: {
              GET: "/ping"
              headers: [{ name: "authorization", value: "{args.input.token}" }]
            }
            selection: "$.ok"
          )
      }
    `);
    const executable = processDirectives(schema, {
      globalFetch: async (_url, init) => {
        seenHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()));
        return Response.json({ ok: 'yes' });
      },
    });
    const missing = await execute({
      schema: executable,
      document: parse('{ ping(input: {}) }'),
    });
    expect(missing.errors).toBeUndefined();
    expect(seenHeaders[0]?.authorization).toBeUndefined();

    seenHeaders.length = 0;
    const empty = await execute({
      schema: executable,
      document: parse('{ ping(input: { token: "" }) }'),
    });
    expect(empty.errors).toBeUndefined();
    expect(seenHeaders[0]).toMatchObject({ authorization: '' });
  });
});
