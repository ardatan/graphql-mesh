import { buildSchema, execute, parse } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { processConnectDirectives } from '../src/directives/connect.js';
import { CONNECTOR_DIRECTIVES } from './federation-connectors-helpers.js';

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
