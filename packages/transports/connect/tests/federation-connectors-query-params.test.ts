import { buildSchema, execute, parse } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { processConnectDirectives } from '../src/directives/connect.js';
import { CONNECTOR_DIRECTIVES } from './federation-connectors-helpers.js';

describe('Federation Connectors queryParams object mapping', () => {
  it('accepts bare $args, id: $args.ids, limit: $(10); omits nulls; arrays repeat', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        byArgs(availability: String, limit: Int): [Pet]
          @connect(
            source: "api"
            http: { GET: "/products", queryParams: "$args" }
            selection: "name"
          )
        byIds(ids: [ID!]): [Pet]
          @connect(
            source: "api"
            http: { GET: "/products", queryParams: "id: $args.ids" }
            selection: "name"
          )
        withLimit: [Pet]
          @connect(
            source: "api"
            http: { GET: "/products", queryParams: "limit: $(10)" }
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
    await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          byArgs(limit: 10) {
            name
          }
        }
      `),
    });
    expect(decodeURIComponent(urls[0])).toContain('/products?limit=10');
    expect(decodeURIComponent(urls[0])).not.toContain('availability=');

    urls.length = 0;
    await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          byIds(ids: ["1", "2", "3"]) {
            name
          }
        }
      `),
    });
    const byIds = decodeURIComponent(urls[0]);
    expect(byIds).toContain('id=1');
    expect(byIds).toContain('id=2');
    expect(byIds).toContain('id=3');

    urls.length = 0;
    await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          withLimit {
            name
          }
        }
      `),
    });
    expect(decodeURIComponent(urls[0])).toContain('limit=10');
  });

  it('appends source then connect queryParams without deleting prior keys', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "api"
          http: {
            baseURL: "http://localhost:3000/products?shared=from-source"
            queryParams: "limit: $(10)"
          }
        ) {
        query: Query
      }

      type Query {
        appendProbe: [Pet]
          @connect(
            source: "api"
            http: {
              GET: "/?shared=from-connect-path"
              queryParams: """
              shared: $("from-connect-qp")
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
    await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          appendProbe {
            name
          }
        }
      `),
    });
    const decoded = decodeURIComponent(urls[0]);
    expect(decoded).toContain('shared=from-source');
    expect(decoded).toContain('limit=10');
    expect(decoded).toContain('shared=from-connect-path');
    expect(decoded).toContain('shared=from-connect-qp');
    expect((decoded.match(/shared=/g) || []).length).toBeGreaterThanOrEqual(3);
  });

  it('uses loader-expanded deepObject keys filter[name]=value', async () => {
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
            http: {
              GET: "/search"
              queryParams: """
              {
                "created[gt]": $args.created.gt
                "created[lt]": $args.created.lt
              }
              """
            }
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

  it('errors when an unexpanded object is used as a queryParams value', async () => {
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
    expect(urls).toHaveLength(0);
    expect(result.errors?.length).toBeGreaterThan(0);
    expect(result.errors?.[0]?.message).toMatch(
      /http\.queryParams value at "created" evaluated to an object/,
    );
  });

  it('errors when an array queryParams item is an object', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        search(items: [CreatedInput]): [Pet]
          @connect(
            source: "api"
            http: { GET: "/search", queryParams: "{ items: $args.items }" }
            selection: "name"
          )
      }

      input CreatedInput {
        gt: Int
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
          search(items: [{ gt: 1 }]) {
            name
          }
        }
      `),
    });
    expect(urls).toHaveLength(0);
    expect(result.errors?.[0]?.message).toMatch(
      /http\.queryParams value at "items\[0\]" evaluated to an object/,
    );
  });

  it('repeats baked ids[] keys without double brackets', async () => {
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

  it('evaluates $() object literals with trailing method chains before Mesh braces', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        search(id: String): [Pet]
          @connect(
            source: "api"
            http: {
              GET: "/search"
              queryParams: """
              {
                filter: $({"x":1})->jsonStringify()
                mixed: $("item")-{$args.id}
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
          search(id: "42") {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    const decoded = decodeURIComponent(urls[0]);
    // Complete `$()` + methods must not be treated as Mesh `{…}` placeholders.
    expect(decoded).toContain('filter={"x":1}');
    // Mixed `$()` + Mesh braces still go through resolveTemplate.
    expect(decoded).toContain('mixed=item-42');
  });

  it('errors on bare $() object literals in queryParams (use ->jsonStringify)', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        search(flag: Boolean, agent: String): [Pet]
          @connect(
            source: "api"
            http: {
              GET: "/search"
              queryParams: """
              {
                filter: $({"x":1})
                who: $args.flag->match([true, $.agent], [@, "none"])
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
          search(flag: true, agent: "alice") {
            name
          }
        }
      `),
    });
    expect(urls).toHaveLength(0);
    expect(result.errors?.[0]?.message).toMatch(
      /http\.queryParams value at "filter" evaluated to an object/,
    );
  });

  it('keeps every item from an array-valued deepObject leaf path', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      input FilterInput {
        tags: [String]
      }

      type Query {
        search(filter: FilterInput): [Pet]
          @connect(
            source: "api"
            http: {
              GET: "/search"
              queryParams: """
              {
                "filter[tags]": $args.filter.tags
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
          search(filter: { tags: ["a", "b"] }) {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    const decoded = decodeURIComponent(urls[0]);
    expect(decoded).toContain('filter[tags]=a');
    expect(decoded).toContain('filter[tags]=b');
  });

  it('jsonStringify of ->get(0) does not re-wrap the item as a list', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      input CreatedInput {
        gt: Int
      }

      type Query {
        search(items: [CreatedInput]): [Pet]
          @connect(
            source: "api"
            http: {
              GET: "/search"
              queryParams: """
              {
                filter: $args.items->get(0)->jsonStringify()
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
          search(items: [{ gt: 1 }]) {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    const decoded = decodeURIComponent(urls[0]);
    expect(decoded).toContain('filter={"gt":1}');
    expect(decoded).not.toContain('filter=[{"gt":1}]');
  });

  it('jsonStringify with baked remap subselection does not need resolveRootField', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      input FilterInput {
        min_price: Int
      }

      type Query {
        search(filter: FilterInput): [Pet]
          @connect(
            source: "api"
            http: {
              GET: "/search"
              queryParams: """
              {
                filter: $args.filter { "min-price": min_price }->jsonStringify()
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
          search(filter: { min_price: 5 }) {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    const decoded = decodeURIComponent(urls[0]);
    expect(decoded).toContain('filter={"min-price":5}');
    expect(decoded).not.toContain('min_price');
  });

  it('jsonStringify baked remaps rename fields inside oneOf after unwrap', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      input User_Intent_Input {
        min_price: Int
      }

      input Wallet_Intent_Input {
        wallet_id: String
      }

      input IntentInput @oneOf {
        User_Intent_Input: User_Intent_Input
        Wallet_Intent_Input: Wallet_Intent_Input
      }

      type Query {
        search(intent: IntentInput): [Pet]
          @connect(
            source: "api"
            http: {
              GET: "/search"
              queryParams: """
              {
                intent: $args.intent { "min-price": min_price wallet_id }->jsonStringify()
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
          search(intent: { User_Intent_Input: { min_price: 5 } }) {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    const decoded = decodeURIComponent(urls[0]);
    expect(decoded).toContain('intent={"min-price":5}');
    expect(decoded).not.toContain('min_price');
    expect(decoded).not.toContain('User_Intent_Input');
  });

  it('jsonStringify of ->get(0) restores upstream field names via resolveRootField', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      directive @resolveRootField(field: String) on INPUT_FIELD_DEFINITION
      schema @source(name: "api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      input CreatedInput {
        created_at: Int @resolveRootField(field: "created-at")
      }

      type Query {
        search(items: [CreatedInput]): [Pet]
          @connect(
            source: "api"
            http: {
              GET: "/search"
              queryParams: """
              {
                filter: $args.items->get(0)->jsonStringify()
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
          search(items: [{ created_at: 1 }]) {
            name
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    const decoded = decodeURIComponent(urls[0]);
    expect(decoded).toContain('filter={"created-at":1}');
    expect(decoded).not.toContain('created_at');
  });

  it('encodes baked tags[] keys with UTF-8 percent-encoding', async () => {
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
    expect(urls[0]).toContain('tags%5B%5D=%C3%A6');
  });
});
