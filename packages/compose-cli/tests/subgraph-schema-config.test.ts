/* eslint-disable import/no-nodejs-modules */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDirectiveExtensions, printSchemaWithDirectives } from '@graphql-tools/utils';
import { dummyLogger as log } from '../../testing/dummyLogger';
import {
  getComposedResultFromConfig,
  getSubgraphSdlsFromConfig,
} from '../src/getComposedSchemaFromConfig.js';
import { loadGraphQLHTTPSubgraph } from '../src/loadGraphQLHTTPSubgraph.js';
import { resolveSubgraphName, resolveSubgraphSchema } from '../src/resolveSubgraphSchema.js';
import { writeSubgraphSdls } from '../src/writeSubgraphSdls.js';

describe('subgraphs[].schema config', () => {
  it('loads inline SDL that already carries Mesh @link / @composeDirective', async () => {
    const { schema } = await resolveSubgraphSchema(
      { cwd: process.cwd(), fetch: globalThis.fetch, log },
      {
        subgraphName: 'shop',
        schema: /* GraphQL */ `
          extend schema
            @link(url: "https://specs.graphql-mesh.dev/sql/v0.1", import: ["@sql"])
            @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
            @link(url: "https://specs.apollo.dev/federation/v2.6", import: ["@composeDirective"])
            @composeDirective(name: "@sql")
            @composeDirective(name: "@transport")

          directive @link(url: String!, import: [String]) repeatable on SCHEMA
          directive @composeDirective(name: String!) repeatable on SCHEMA
          enum SqlKind {
            ROW
            ROWS
          }
          directive @sql(table: String!, kind: SqlKind!) repeatable on FIELD_DEFINITION
          type Query {
            albums: String @sql(table: "albums", kind: ROWS)
          }
        `,
        transport: { kind: 'sql', location: 'file:chinook.db' },
      },
    );
    const dirs = getDirectiveExtensions(schema);
    expect(dirs?.composeDirective).toEqual(
      expect.arrayContaining([{ name: '@sql' }, { name: '@transport' }]),
    );
    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toContain('https://specs.graphql-mesh.dev/');
    expect(sdl).toContain('@composeDirective');
  });

  it('merges transport option fields onto an existing @transport', async () => {
    const { name, schema } = await resolveSubgraphSchema(
      { cwd: process.cwd(), fetch: globalThis.fetch, log },
      {
        schema: /* GraphQL */ `
          extend schema @transport(subgraph: "shop", kind: "sql", location: "file:old.db")

          directive @transport(
            subgraph: String!
            kind: String!
            location: String
            options: String
          ) repeatable on SCHEMA
          type Query {
            albums: String
          }
        `,
        transport: {
          location: 'file:chinook.db',
          options: { readonly: true },
        },
      },
    );
    expect(name).toBe('shop');
    const dirs = getDirectiveExtensions(schema);
    expect(dirs?.transport?.[0] || dirs?.transport).toMatchObject({
      subgraph: 'shop',
      kind: 'sql',
      location: 'file:chinook.db',
      options: { readonly: true },
    });
  });

  it('takes subgraph name from @transport when config name is omitted', async () => {
    const { name } = await resolveSubgraphSchema(
      { cwd: process.cwd(), fetch: globalThis.fetch, log },
      {
        schema: /* GraphQL */ `
          extend schema @transport(subgraph: "from-transport", kind: "sql")
          directive @transport(subgraph: String!, kind: String!) repeatable on SCHEMA
          type Query {
            hello: String
          }
        `,
      },
    );
    expect(name).toBe('from-transport');
  });

  it('throws when config name conflicts with @transport(subgraph:)', () => {
    expect(() =>
      resolveSubgraphSchema(
        { cwd: process.cwd(), fetch: globalThis.fetch, log },
        {
          subgraphName: 'config-name',
          schema: /* GraphQL */ `
            extend schema @transport(subgraph: "transport-name", kind: "sql")
            directive @transport(subgraph: String!, kind: String!) repeatable on SCHEMA
            type Query {
              hello: String
            }
          `,
        },
      ),
    ).toThrow(/Subgraph name conflict/);
  });

  it('throws when neither config name nor @transport(subgraph:) is set', () => {
    expect(() =>
      resolveSubgraphSchema(
        { cwd: process.cwd(), fetch: globalThis.fetch, log },
        {
          schema: /* GraphQL */ `
            type Query {
              hello: String
            }
          `,
        },
      ),
    ).toThrow(/Subgraph name is required/);
  });

  it('resolveSubgraphName mirrors conflict / missing rules', async () => {
    const { schema } = await resolveSubgraphSchema(
      { cwd: process.cwd(), fetch: globalThis.fetch, log },
      {
        subgraphName: 'shop',
        schema: /* GraphQL */ `
          extend schema @transport(subgraph: "shop", kind: "sql")
          directive @transport(subgraph: String!, kind: String!) repeatable on SCHEMA
          type Query {
            hello: String
          }
        `,
      },
    );
    expect(resolveSubgraphName(schema, 'shop')).toBe('shop');
    expect(() => resolveSubgraphName(schema, 'other')).toThrow(/conflict/i);
  });

  it('rejects misplaced directives and missing required protocol arguments on hand-written SDL', () => {
    expect(() =>
      resolveSubgraphSchema(
        { cwd: process.cwd(), fetch: globalThis.fetch, log },
        {
          subgraphName: 'shop',
          schema: /* GraphQL */ `
            extend schema
              @link(url: "https://specs.graphql-mesh.dev/mongo/v0.1", import: ["@mongo__find"])
            directive @link(url: String!, import: [String]) repeatable on SCHEMA
            directive @mongo__find(collection: String) on FIELD_DEFINITION
            type Query {
              users: String @mongo__find
            }
          `,
        },
      ),
    ).toThrow(
      /@mongo__find\.collection is required and must be a non-empty string on field "Query\.users"/,
    );

    expect(() =>
      resolveSubgraphSchema(
        { cwd: process.cwd(), fetch: globalThis.fetch, log },
        {
          subgraphName: 'calc',
          schema: /* GraphQL */ `
            extend schema
              @link(url: "https://specs.graphql-mesh.dev/thrift/v0.1", import: ["@thrift__rpc"])
            directive @link(url: String!, import: [String]) repeatable on SCHEMA
            directive @thrift__rpc(function: String!, selection: String!) on OBJECT
            type Result @thrift__rpc(function: "add", selection: "$(i32)") {
              value: Int
            }
            type Query {
              result: Result
            }
          `,
        },
      ),
    ).toThrow(
      /@thrift__rpc is only allowed on FIELD_DEFINITION; found on type "Result" \(OBJECT\)/,
    );
  });

  it('composes a subgraph supplied via name + schema', async () => {
    const dir = join(tmpdir(), `mesh-schema-config-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'hello.graphql');
    writeFileSync(
      file,
      /* GraphQL */ `
        type Query {
          hello: String
        }
      `,
      'utf8',
    );
    const { supergraphSdl } = await getComposedResultFromConfig(
      {
        subgraphs: [
          {
            name: 'hello',
            schema: file,
          },
        ],
      },
      log,
    );
    expect(supergraphSdl).toContain('hello');
    expect(supergraphSdl).toContain('type Query');
  });

  it('routingUrl writes @join__graph(url:) and keeps @transport(location:) upstream', async () => {
    const { supergraphSdl } = await getComposedResultFromConfig(
      {
        subgraphs: [
          {
            name: 'users',
            routingUrl: 'http://router-facing:4001/graphql',
            schema: /* GraphQL */ `
              extend schema
                @transport(
                  subgraph: "users"
                  kind: "http"
                  location: "http://upstream:8080/graphql"
                )

              directive @transport(
                subgraph: String!
                kind: String!
                location: String
              ) repeatable on SCHEMA

              type Query {
                me: String
              }
            `,
          },
        ],
      },
      log,
    );
    expect(supergraphSdl).toMatch(
      /@join__graph\(name:\s*"users",\s*url:\s*"http:\/\/router-facing:4001\/graphql"\)/,
    );
    expect(supergraphSdl).toMatch(/location:\s*"http:\/\/upstream:8080\/graphql"/);
    expect(supergraphSdl).not.toMatch(
      /@join__graph\(name:\s*"users",\s*url:\s*"http:\/\/upstream:8080\/graphql"\)/,
    );
  });

  describe('--subgraph-all', () => {
    const subgraphs = [
      {
        name: 'users',
        schema: /* GraphQL */ `
          type Query {
            me: String
          }
        `,
        transport: { kind: 'http', location: 'http://users:4001/graphql' },
      },
      {
        name: 'posts',
        schema: /* GraphQL */ `
          type Query {
            posts: [String]
          }
        `,
        transport: { kind: 'http', location: 'http://posts:4002/graphql' },
      },
    ];

    it('returns every subgraph SDL annotated with @transport', async () => {
      const sdls = await getSubgraphSdlsFromConfig({ subgraphs }, log);
      expect([...sdls.keys()].sort()).toEqual(['posts', 'users']);
      expect(sdls.get('users')).toContain('me: String');
      expect(sdls.get('users')).not.toContain('posts');
      expect(sdls.get('users')).toMatch(/@transport\(/);
      expect(sdls.get('users')).toContain('http://users:4001/graphql');
      expect(sdls.get('posts')).toContain('http://posts:4002/graphql');
    });

    it('matches the SDL emitted by a single --subgraph run', async () => {
      const sdls = await getSubgraphSdlsFromConfig({ subgraphs }, log);
      const single = await getComposedResultFromConfig({ subgraphs, subgraph: 'posts' }, log);
      expect(sdls.get('posts')).toBe(single.supergraphSdl);
    });

    it('writes one <name>.graphql file per subgraph in a single batch', async () => {
      const outputDir = join(mkdtempSync(join(tmpdir(), 'mesh-subgraph-all-')), 'nested', 'out');
      const sdls = await getSubgraphSdlsFromConfig({ subgraphs }, log);
      const written = await writeSubgraphSdls(outputDir, sdls);
      expect(readdirSync(outputDir).sort()).toEqual(['posts.graphql', 'users.graphql']);
      expect(written.sort()).toEqual([
        join(outputDir, 'posts.graphql'),
        join(outputDir, 'users.graphql'),
      ]);
      expect(readFileSync(join(outputDir, 'users.graphql'), 'utf8')).toContain('me: String');
      expect(readFileSync(join(outputDir, 'posts.graphql'), 'utf8')).toContain('posts: [String]');
    });

    it('rejects duplicate resolved subgraph names instead of dropping a schema', async () => {
      await expect(
        getSubgraphSdlsFromConfig(
          {
            subgraphs: [
              subgraphs[0],
              {
                name: 'users',
                schema: /* GraphQL */ `
                  type Query {
                    other: String
                  }
                `,
                transport: { kind: 'http', location: 'http://other:4003/graphql' },
              },
            ],
          },
          log,
        ),
      ).rejects.toThrow(/Duplicate subgraph name "users"/);
    });

    it('rejects names that collide on a case-insensitive filesystem before writing', async () => {
      const outputDir = mkdtempSync(join(tmpdir(), 'mesh-subgraph-all-'));
      await expect(
        writeSubgraphSdls(
          outputDir,
          new Map([
            ['Users', 'type Query { a: Int }'],
            ['users', 'type Query { b: Int }'],
          ]),
        ),
      ).rejects.toThrow(/case-insensitive/);
      expect(readdirSync(outputDir)).toEqual([]);
    });

    it('rejects subgraph names that are not safe file names', async () => {
      const outputDir = mkdtempSync(join(tmpdir(), 'mesh-subgraph-all-'));
      await expect(
        writeSubgraphSdls(outputDir, new Map([['../evil', 'type Query { a: Int }']])),
      ).rejects.toThrow(/path separators/);
      expect(readdirSync(outputDir)).toEqual([]);
    });
  });

  it('interpolates both {env.*} and {$env.*} in loadGraphQLHTTPSubgraph endpoint, source, and schemaHeaders', async () => {
    const prevHost = process.env.MESH_TEST_GQL_HOST;
    const prevToken = process.env.MESH_TEST_GQL_TOKEN;
    process.env.MESH_TEST_GQL_HOST = 'graphql.internal';
    process.env.MESH_TEST_GQL_TOKEN = 'secret-token';
    try {
      const seenRequests: Array<{ url: string; headers: Record<string, string> }> = [];
      const mockFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = Object.fromEntries(new Headers(init?.headers).entries());
        seenRequests.push({ url, headers });
        return new Response('type Query { ping: String }', { status: 200 });
      };
      const handler = loadGraphQLHTTPSubgraph('api', {
        endpoint: 'https://{$env.MESH_TEST_GQL_HOST}/graphql',
        source: 'https://{$env.MESH_TEST_GQL_HOST}/schema.graphql',
        schemaHeaders: {
          authorization: 'Bearer {$env.MESH_TEST_GQL_TOKEN}',
          'x-legacy-token': '{env.MESH_TEST_GQL_TOKEN}',
        },
      });
      const result = await handler({
        fetch: mockFetch as any,
        cwd: process.cwd(),
        log,
      });
      const schema = await result.schema$;
      expect(schema.getQueryType()?.getFields().ping).toBeDefined();
      expect(seenRequests).toHaveLength(1);
      expect(seenRequests[0]).toEqual({
        url: 'https://graphql.internal/schema.graphql',
        headers: {
          authorization: 'Bearer secret-token',
          'x-legacy-token': 'secret-token',
        },
      });
    } finally {
      if (prevHost === undefined) delete process.env.MESH_TEST_GQL_HOST;
      else process.env.MESH_TEST_GQL_HOST = prevHost;
      if (prevToken === undefined) delete process.env.MESH_TEST_GQL_TOKEN;
      else process.env.MESH_TEST_GQL_TOKEN = prevToken;
    }
  });
});
