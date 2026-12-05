import { buildSchema } from 'graphql';
import { validateMeshDirectives } from '../src/validate-mesh-directives';

describe('validateMeshDirectives: protocol args', () => {
  describe('protocol directive args and binder syntax', () => {
    it('validates @sql required args, UPDATE set requirement, SQL mapping, and through syntax', () => {
      const makeSql = (sqlArgs: Record<string, unknown>) => {
        const schema = buildSchema(/* GraphQL */ `
          type Query {
            albums: String
          }
        `);
        (schema.extensions as any) = {
          directives: {
            link: [{ url: 'https://specs.graphql-mesh.dev/sql/v0.1', import: ['@sql'] }],
          },
        };
        const query = schema.getType('Query') as any;
        query.getFields().albums.extensions = { directives: { sql: [sqlArgs] } };
        return schema;
      };

      expect(() => validateMeshDirectives(makeSql({ kind: 'ROWS' }))).toThrow(
        /@sql\.table is required and must be a non-empty string on field "Query\.albums"/,
      );
      expect(() => validateMeshDirectives(makeSql({ table: 'albums' }))).toThrow(
        /@sql\.kind is required on field "Query\.albums"/,
      );
      expect(() => validateMeshDirectives(makeSql({ table: 'albums', kind: 'INVALID' }))).toThrow(
        /@sql\.kind "INVALID" is invalid on field "Query\.albums"/,
      );
      expect(() =>
        validateMeshDirectives(makeSql({ table: 'albums', kind: 'UPDATE', where: '$args.where' })),
      ).toThrow(/@sql\(kind: UPDATE\) requires a non-empty set argument on field "Query\.albums"/);
      expect(() =>
        validateMeshDirectives(makeSql({ table: 'albums', kind: 'ROWS', where: 'id: {' })),
      ).toThrow(
        /@sql\.where has invalid SQL mapping syntax on field "Query\.albums": unclosed "\{"/,
      );
      expect(() =>
        validateMeshDirectives(makeSql({ table: 'albums', kind: 'ROWS', where: '...$cursor' })),
      ).toThrow(
        /@sql\.where has invalid SQL mapping syntax on field "Query\.albums": spread target/,
      );
      expect(() =>
        validateMeshDirectives(
          makeSql({ table: 'tracks', kind: 'ROWS', through: 'table: pt\nlocal: a' }),
        ),
      ).toThrow(/@sql\.through has invalid syntax on field "Query\.albums": missing required keys/);
      expect(() =>
        validateMeshDirectives(
          makeSql({
            table: 'tracks',
            kind: 'ROWS',
            through: 'table: pt\nlocal: a\nremote: b\nparent: $args.id\ntarget: c',
          }),
        ),
      ).toThrow(
        /@sql\.through has invalid syntax on field "Query\.albums": parent must be a \$this\.<field> path/,
      );
      expect(() =>
        validateMeshDirectives(
          makeSql({
            table: 'tracks',
            kind: 'ROWS',
            where: 'ArtistId: $this.id\n...$args.where',
            through:
              'table: pt\nlocal: PlaylistId\nremote: TrackId\nparent: $this.id\ntarget: TrackId',
            selection: 'id: TrackId\nname: Name',
          }),
        ),
      ).not.toThrow();
    });

    it('validates @thrift__rpc required args, messageType, and compact syntax', () => {
      const makeThrift = (rpcArgs: Record<string, unknown>) => {
        const schema = buildSchema(/* GraphQL */ `
          type Query {
            add: Int
          }
        `);
        (schema.extensions as any) = {
          directives: {
            link: [{ url: 'https://specs.graphql-mesh.dev/thrift/v0.1', import: ['@thrift__rpc'] }],
          },
        };
        const query = schema.getType('Query') as any;
        query.getFields().add.extensions = { directives: { thrift__rpc: [rpcArgs] } };
        return schema;
      };

      expect(() => validateMeshDirectives(makeThrift({ selection: '$(i32)' }))).toThrow(
        /@thrift__rpc\.function is required and must be a non-empty string on field "Query\.add"/,
      );
      expect(() => validateMeshDirectives(makeThrift({ function: 'add' }))).toThrow(
        /@thrift__rpc\.selection is required and must be a non-empty string on field "Query\.add"/,
      );
      expect(() =>
        validateMeshDirectives(
          makeThrift({ function: 'add', selection: '$(i32)', messageType: 'REPLY' }),
        ),
      ).toThrow(/@thrift__rpc\.messageType "REPLY" is invalid on field "Query\.add"/);
      expect(() =>
        validateMeshDirectives(
          makeThrift({ function: 'add', args: '1(int32): $args.a', selection: '$(i32)' }),
        ),
      ).toThrow(
        /@thrift__rpc\.args has invalid compact syntax on field "Query\.add": unknown Thrift wire type "int32"/,
      );
      expect(() =>
        validateMeshDirectives(makeThrift({ function: 'add', selection: '$(bogus)' })),
      ).toThrow(
        /@thrift__rpc\.selection has invalid compact syntax on field "Query\.add": unknown Thrift wire type "bogus"/,
      );
      expect(() =>
        validateMeshDirectives(
          makeThrift({
            function: 'add',
            args: '1(struct): $args.req {\n  1(i32): left\n',
            selection: '$(i32)',
          }),
        ),
      ).toThrow(
        /@thrift__rpc\.args has invalid compact syntax on field "Query\.add": unclosed "\{"/,
      );
      expect(() =>
        validateMeshDirectives(
          makeThrift({
            function: 'add',
            args: '1(map<string, i32>): $args.m',
            selection: '$(i32)->match([0, "ZERO"], [@, @])',
            throws: 'BadInput: 1 {\n  message: 1(string)\n}',
            messageType: 'CALL',
          }),
        ),
      ).not.toThrow();
    });

    it('validates @protobuf__rpc required args and compact mapping syntax', () => {
      const makeProto = (rpcArgs: Record<string, unknown>) => {
        const schema = buildSchema(/* GraphQL */ `
          type Query {
            movies: String
          }
        `);
        (schema.extensions as any) = {
          directives: {
            link: [
              { url: 'https://specs.graphql-mesh.dev/protobuf/v0.1', import: ['@protobuf__rpc'] },
            ],
          },
        };
        const query = schema.getType('Query') as any;
        query.getFields().movies.extensions = { directives: { protobuf__rpc: [rpcArgs] } };
        return schema;
      };

      expect(() => validateMeshDirectives(makeProto({ selection: '' }))).toThrow(
        /@protobuf__rpc\.method is required and must be a non-empty string on field "Query\.movies"/,
      );
      expect(() => validateMeshDirectives(makeProto({ method: 'Ping' }))).toThrow(
        /@protobuf__rpc\.selection is required on field "Query\.movies"/,
      );
      // Empty string selection is valid for empty response messages.
      expect(() =>
        validateMeshDirectives(makeProto({ method: 'Ping', selection: '' })),
      ).not.toThrow();
      expect(() =>
        validateMeshDirectives(makeProto({ method: 'List', selection: '1(varchar): name' })),
      ).toThrow(
        /@protobuf__rpc\.selection has invalid compact syntax on field "Query\.movies": unknown protobuf type "varchar"/,
      );
      expect(() =>
        validateMeshDirectives(makeProto({ method: 'List', args: '1(string):', selection: '' })),
      ).toThrow(
        /@protobuf__rpc\.args has invalid compact syntax on field "Query\.movies": expected bind path or "\{"/,
      );
      expect(() =>
        validateMeshDirectives(
          makeProto({ method: 'List', selection: '1(message@Missing): item' }),
        ),
      ).toThrow(
        /@protobuf__rpc\.selection has invalid compact syntax on field "Query\.movies": unknown message@Missing/,
      );
      expect(() =>
        validateMeshDirectives(
          makeProto({
            method: 'GetTree',
            args: '1(message): {\n  2(int64): $args.year\n}',
            selection: '@Node {\n  1(string): id\n  2(message&): next\n}\n1(message@Node): root',
          }),
        ),
      ).not.toThrow();
      // GraphQL-field-first selection (loader emit / hand SDL) matches the transport parser.
      expect(() =>
        validateMeshDirectives(
          makeProto({
            method: 'List',
            args: '1(message): $args.input {\n  2(int64): year\n}',
            selection:
              '@Movie {\n  name: 1(string)\n  year: 2(int64)\n}\nresult: 1(repeated message@Movie)',
          }),
        ),
      ).not.toThrow();
    });

    it('validates @mongo__* required collection and binder syntax', () => {
      const makeMongo = (dirName: string, mongoArgs: Record<string, unknown>) => {
        const schema = buildSchema(/* GraphQL */ `
          type Query {
            users: String
          }
        `);
        (schema.extensions as any) = {
          directives: {
            link: [{ url: 'https://specs.graphql-mesh.dev/mongo/v0.1', import: [`@${dirName}`] }],
          },
        };
        const query = schema.getType('Query') as any;
        query.getFields().users.extensions = { directives: { [dirName]: [mongoArgs] } };
        return schema;
      };

      expect(() => validateMeshDirectives(makeMongo('mongo__find', {}))).toThrow(
        /@mongo__find\.collection is required and must be a non-empty string on field "Query\.users"/,
      );
      expect(() =>
        validateMeshDirectives(makeMongo('mongo__find', { collection: 'users', query: '_id: {' })),
      ).toThrow(
        /@mongo__find\.query has invalid Mongo mapping syntax on field "Query\.users": unclosed "\{"/,
      );
      expect(() =>
        validateMeshDirectives(
          makeMongo('mongo__insertMany', { collection: 'users', graphqlDocumentInputs: 'yes' }),
        ),
      ).toThrow(
        /@mongo__insertMany\.graphqlDocumentInputs must be a boolean on field "Query\.users"/,
      );
      expect(() =>
        validateMeshDirectives(
          makeMongo('mongo__find', {
            collection: 'users',
            query: '_id: $args.id\nkind: 5',
            selection: 'record: $record {\n  id: _id\n}',
          }),
        ),
      ).not.toThrow();
    });
  });
});
