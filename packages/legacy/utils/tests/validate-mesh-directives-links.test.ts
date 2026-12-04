import { buildSchema } from 'graphql';
import { validateMeshDirectives } from '../src/validate-mesh-directives';

describe('validateMeshDirectives: link contracts', () => {
  describe('@link URL shape and protocol family contracts', () => {
    it('rejects malformed Mesh @link URLs missing a version segment', () => {
      const schema = buildSchema(/* GraphQL */ `
        type Query {
          ok: String
        }
      `);
      (schema.extensions as any) = {
        directives: {
          link: [{ url: 'https://specs.graphql-mesh.dev/sql', import: ['@sql'] }],
        },
      };
      expect(() => validateMeshDirectives(schema)).toThrow(
        /invalid Mesh @link URL "https:\/\/specs\.graphql-mesh\.dev\/sql" on schema/,
      );
      expect(() => validateMeshDirectives(schema, { soft: true })).toThrow(
        /invalid Mesh @link URL "https:\/\/specs\.graphql-mesh\.dev\/sql" on schema/,
      );
    });

    it('rejects importing protocol directives from core/v0.1 or a mismatched family', () => {
      const makeSchema = (url: string, imports: string[]) => {
        const schema = buildSchema(/* GraphQL */ `
          type Query {
            ok: String
          }
        `);
        (schema.extensions as any) = {
          directives: {
            link: [{ url, import: imports }],
          },
        };
        return schema;
      };

      expect(() =>
        validateMeshDirectives(makeSchema('https://specs.graphql-mesh.dev/core/v0.1', ['@sql'])),
      ).toThrow(/@sql belongs to https:\/\/specs\.graphql-mesh\.dev\/sql\/v0\.1, not core\/v0\.1/);
      expect(() =>
        validateMeshDirectives(
          makeSchema('https://specs.graphql-mesh.dev/core/v0.1', ['@thrift__rpc']),
        ),
      ).toThrow(
        /@thrift__rpc belongs to https:\/\/specs\.graphql-mesh\.dev\/thrift\/v0\.1, not core\/v0\.1/,
      );
      expect(() =>
        validateMeshDirectives(
          makeSchema('https://specs.graphql-mesh.dev/core/v0.1', ['@protobuf__rpc']),
        ),
      ).toThrow(
        /@protobuf__rpc belongs to https:\/\/specs\.graphql-mesh\.dev\/protobuf\/v0\.1, not core\/v0\.1/,
      );
      expect(() =>
        validateMeshDirectives(
          makeSchema('https://specs.graphql-mesh.dev/thrift/v0.1', ['@mongo__find']),
        ),
      ).toThrow(
        /@mongo__find belongs to https:\/\/specs\.graphql-mesh\.dev\/mongo\/v0\.1, not thrift\/v0\.1/,
      );
    });

    it('requires matching protocol @link when @sql, @mongo__*, @thrift__rpc, @protobuf__rpc, or neo4j directives are used', () => {
      const makeFieldSchema = (dirName: string, dirArgs: Record<string, unknown>) => {
        const schema = buildSchema(/* GraphQL */ `
          type Query {
            items: String
          }
        `);
        const query = schema.getType('Query') as any;
        query.getFields().items.extensions = {
          directives: { [dirName]: [dirArgs] },
        };
        return schema;
      };

      expect(() =>
        validateMeshDirectives(makeFieldSchema('sql', { table: 'items', kind: 'ROWS' })),
      ).toThrow(/no supported sql @link was found/);
      expect(() =>
        validateMeshDirectives(makeFieldSchema('mongo__find', { collection: 'items' })),
      ).toThrow(/no supported mongo @link was found/);
      expect(() =>
        validateMeshDirectives(
          makeFieldSchema('thrift__rpc', { function: 'list', selection: '$(string)' }),
        ),
      ).toThrow(/no supported thrift @link was found/);
      expect(() =>
        validateMeshDirectives(
          makeFieldSchema('protobuf__rpc', { method: 'List', selection: '1(string): items' }),
        ),
      ).toThrow(/no supported protobuf @link was found/);

      // Opt-out via requireProtocolLinkForUsages: false or soft: true
      expect(() =>
        validateMeshDirectives(makeFieldSchema('sql', { table: 'items', kind: 'ROWS' }), {
          requireProtocolLinkForUsages: false,
        }),
      ).not.toThrow();
      expect(() =>
        validateMeshDirectives(makeFieldSchema('sql', { table: 'items', kind: 'ROWS' }), {
          soft: true,
        }),
      ).not.toThrow();
    });

    it('requires neo4j @link for Neo4j subgraphs, but ignores custom @node on non-Neo4j schemas', () => {
      const makeNodeSchema = (kind: string) => {
        const schema = buildSchema(/* GraphQL */ `
          type Query {
            movie: Movie
          }
          type Movie {
            title: String
          }
        `);
        (schema.extensions as any) = {
          directives: {
            link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@transport'] }],
            transport: [{ subgraph: 'Movies', kind }],
          },
        };
        const movie = schema.getType('Movie') as any;
        movie.extensions = { directives: { node: [{}] } };
        return schema;
      };

      expect(() => validateMeshDirectives(makeNodeSchema('neo4j'))).toThrow(
        /no supported neo4j @link was found/,
      );
      expect(() => validateMeshDirectives(makeNodeSchema('rest'))).not.toThrow();
    });
  });
});
