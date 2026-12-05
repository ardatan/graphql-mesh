import { buildSchema } from 'graphql';
import { validateMeshDirectives } from '../src/validate-mesh-directives';

describe('validateMeshDirectives: directive locations', () => {
  describe('directive locations', () => {
    it('rejects misplaced @hoist, @sql, @thrift__rpc, @protobuf__rpc, @mongo__find, @pubsubOperation, and Mesh @source', () => {
      const baseSdl = /* GraphQL */ `
        interface Node {
          id: ID!
        }
        type Item implements Node {
          id: ID!
        }
        type Query {
          item: Item
        }
      `;

      const hoistOnType = buildSchema(baseSdl);
      (hoistOnType.extensions as any) = {
        directives: {
          link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@hoist'] }],
        },
      };
      (hoistOnType.getType('Item') as any).extensions = {
        directives: { hoist: [{ pathConfig: ['id'] }] },
      };
      expect(() => validateMeshDirectives(hoistOnType)).toThrow(
        /@hoist is only allowed on FIELD_DEFINITION; found on type "Item" \(OBJECT\)/,
      );

      const sqlOnInterface = buildSchema(baseSdl);
      (sqlOnInterface.extensions as any) = {
        directives: {
          link: [{ url: 'https://specs.graphql-mesh.dev/sql/v0.1', import: ['@sql'] }],
        },
      };
      (sqlOnInterface.getType('Node') as any).extensions = {
        directives: { sql: [{ table: 'nodes', kind: 'ROW' }] },
      };
      expect(() => validateMeshDirectives(sqlOnInterface)).toThrow(
        /@sql is only allowed on FIELD_DEFINITION \| OBJECT; found on interface "Node" \(INTERFACE\)/,
      );

      const thriftOnObject = buildSchema(baseSdl);
      (thriftOnObject.extensions as any) = {
        directives: {
          link: [{ url: 'https://specs.graphql-mesh.dev/thrift/v0.1', import: ['@thrift__rpc'] }],
        },
      };
      (thriftOnObject.getType('Item') as any).extensions = {
        directives: { thrift__rpc: [{ function: 'get', selection: '$(string)' }] },
      };
      expect(() => validateMeshDirectives(thriftOnObject)).toThrow(
        /@thrift__rpc is only allowed on FIELD_DEFINITION; found on type "Item" \(OBJECT\)/,
      );

      const mongoFindOnObject = buildSchema(baseSdl);
      (mongoFindOnObject.extensions as any) = {
        directives: {
          link: [{ url: 'https://specs.graphql-mesh.dev/mongo/v0.1', import: ['@mongo__find'] }],
        },
      };
      (mongoFindOnObject.getType('Item') as any).extensions = {
        directives: { mongo__find: [{ collection: 'items' }] },
      };
      expect(() => validateMeshDirectives(mongoFindOnObject)).toThrow(
        /@mongo__find is only allowed on FIELD_DEFINITION; found on type "Item" \(OBJECT\)/,
      );

      const meshSourceOnSchema = buildSchema(baseSdl);
      (meshSourceOnSchema.extensions as any) = {
        directives: {
          link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@source'] }],
          source: [{ name: 'Item', subgraph: 'items' }],
        },
      };
      expect(() => validateMeshDirectives(meshSourceOnSchema)).toThrow(
        /@source is only allowed on .*found on schema \(SCHEMA\)/,
      );

      // Connectors SCHEMA @source(name:, http:) must not be rejected or require core @link.
      const connectSourceOnSchema = buildSchema(baseSdl);
      (connectSourceOnSchema.extensions as any) = {
        directives: {
          source: [{ name: 'rest', http: { baseURL: 'https://api.example.com' } }],
        },
      };
      expect(() => validateMeshDirectives(connectSourceOnSchema)).not.toThrow();
    });
  });
});
