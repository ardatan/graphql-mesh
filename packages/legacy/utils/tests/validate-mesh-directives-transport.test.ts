import { buildSchema } from 'graphql';
import { validateMeshDirectives } from '../src/validate-mesh-directives';

describe('validateMeshDirectives: transport shape and kind allowlist', () => {
  describe('@transport shape, kind allowlist, and locations', () => {
    it('rejects unknown @transport.kind in strict mode, allows in soft mode or custom allowlist', () => {
      const schema = buildSchema(/* GraphQL */ `
        type Query {
          ok: String
        }
      `);
      (schema.extensions as any) = {
        directives: {
          link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@transport'] }],
          transport: [{ subgraph: 'shop', kind: 'postgress' }],
        },
      };
      expect(() => validateMeshDirectives(schema)).toThrow(
        /@transport\.kind "postgress" on schema is not a recognized Mesh transport kind/,
      );
      expect(() => validateMeshDirectives(schema, { soft: true })).not.toThrow();
      expect(() =>
        validateMeshDirectives(schema, { allowedTransportKinds: ['postgress'] }),
      ).not.toThrow();
      expect(() => validateMeshDirectives(schema, { allowedTransportKinds: false })).not.toThrow();
    });

    it('rejects empty @transport.subgraph and malformed @transport.headers entries', () => {
      const makeSchema = (transport: Record<string, unknown>) => {
        const schema = buildSchema(/* GraphQL */ `
          type Query {
            ok: String
          }
        `);
        (schema.extensions as any) = {
          directives: {
            link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@transport'] }],
            transport: [transport],
          },
        };
        return schema;
      };

      expect(() => validateMeshDirectives(makeSchema({ kind: 'http', subgraph: '   ' }))).toThrow(
        /@transport\.subgraph must be a non-empty string on schema/,
      );
      expect(() =>
        validateMeshDirectives(makeSchema({ kind: 'http', headers: [['x-only-key']] })),
      ).toThrow(/@transport\.headers\[0\] must be a \[name, value\] string pair on schema/);
      expect(() =>
        validateMeshDirectives(makeSchema({ kind: 'http', headers: [['x-key', 42]] })),
      ).toThrow(/@transport\.headers\[0\] must be a \[name, value\] string pair on schema/);
      expect(() =>
        validateMeshDirectives(makeSchema({ kind: 'http', headers: [['x-key', 'val']] })),
      ).not.toThrow();
    });

    it('rejects @transport misplaced on interface, input, enum, and argument coordinates', () => {
      const baseSdl = /* GraphQL */ `
        interface Node {
          id: ID!
        }
        input Filter {
          q: String
        }
        enum Status {
          OK
        }
        type Query {
          search(filter: Filter): Status
        }
      `;

      const onInterface = buildSchema(baseSdl);
      (onInterface.getType('Node') as any).extensions = {
        directives: { transport: [{ kind: 'http' }] },
      };
      expect(() => validateMeshDirectives(onInterface)).toThrow(
        /@transport is SCHEMA-only; found on interface "Node"/,
      );

      const onInput = buildSchema(baseSdl);
      (onInput.getType('Filter') as any).extensions = {
        directives: { transport: [{ kind: 'http' }] },
      };
      expect(() => validateMeshDirectives(onInput)).toThrow(
        /@transport is SCHEMA-only; found on input "Filter"/,
      );

      const onArg = buildSchema(baseSdl);
      const searchField = (onArg.getType('Query') as any).getFields().search;
      searchField.args[0].extensions = {
        directives: { transport: [{ kind: 'http' }] },
      };
      expect(() => validateMeshDirectives(onArg)).toThrow(
        /@transport is SCHEMA-only; found on argument "Query\.search\(filter:\)"/,
      );
    });
  });
});
