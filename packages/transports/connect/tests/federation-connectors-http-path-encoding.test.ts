import { buildSchema, execute, parse } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { processConnectDirectives } from '../src/directives/connect.js';
import { CONNECTOR_DIRECTIVES } from './federation-connectors-helpers.js';

describe('Federation Connectors HTTP path encoding', () => {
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

  it('applies original modifiers when Connect selects :default for null/empty', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "Api", http: { baseURL: "http://localhost:3000" }) {
        query: Query
      }

      type Query {
        labeled(id: String): String
          @connect(
            source: "Api"
            http: { GET: "/items/{$args.id:unknown|uppercase}" }
            selection: "$"
          )
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return new Response('ok', { headers: { 'content-type': 'text/plain' } });
      }) as any,
    });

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
});
