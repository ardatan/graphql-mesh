import { buildSchema, type GraphQLSchema } from 'graphql';
import { validateMeshDirectives } from '../src/validate-mesh-directives';

function schemaWithLinks(links: unknown[], fieldDirectives: Record<string, unknown[]> = {}) {
  const schema = buildSchema('type Query { items: String }');
  (schema.extensions as any) = { directives: { link: links } };
  (schema.getType('Query') as any).getFields().items.extensions = {
    directives: fieldDirectives,
  };
  return schema;
}

describe('family directives imported from core/v0.1', () => {
  it.each(['cacheControl', 'rateLimit', 'skipAuth'])(
    'allows @%s imported from core, which composition emits for unlinked directives',
    name => {
      const schema = schemaWithLinks([
        { url: 'https://specs.graphql-mesh.dev/core/v0.1', import: [`@${name}`] },
      ]);
      expect(() => validateMeshDirectives(schema)).not.toThrow();
      expect(() => validateMeshDirectives(schema, { soft: true })).not.toThrow();
    },
  );

  it('still rejects them from a different non-core family and keeps protocol checks', () => {
    expect(() =>
      validateMeshDirectives(
        schemaWithLinks([
          { url: 'https://specs.graphql-mesh.dev/auth/v0.1', import: ['@cacheControl'] },
        ]),
      ),
    ).toThrow(
      /@cacheControl belongs to https:\/\/specs\.graphql-mesh\.dev\/cache\/v0\.1, not auth\/v0\.1/,
    );
    expect(() =>
      validateMeshDirectives(
        schemaWithLinks([{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@sql'] }]),
      ),
    ).toThrow(/@sql belongs to https:\/\/specs\.graphql-mesh\.dev\/sql\/v0\.1, not core\/v0\.1/);
  });
});

describe('type imports are not directive aliases', () => {
  it('keeps checking @sql when a type is imported under the name sql', () => {
    const links = [
      {
        url: 'https://specs.graphql-mesh.dev/sql/v0.1',
        import: ['@sql', { name: 'SqlKind', as: 'sql' }],
      },
    ];
    expect(() =>
      validateMeshDirectives(schemaWithLinks(links, { sql: [{ table: 'albums' }] })),
    ).toThrow(/@sql\.kind is required on field "Query\.items"/);
    expect(() =>
      validateMeshDirectives(schemaWithLinks(links, { sql: [{ table: 'albums', kind: 'ROWS' }] })),
    ).not.toThrow();
  });
});

describe('directive definition arguments', () => {
  function withDefinitionArgDirective(directives: Record<string, unknown[]>): GraphQLSchema {
    const schema = buildSchema(
      'directive @custom(arg: String) on FIELD_DEFINITION type Query { items: String }',
    );
    (schema.getDirective('custom') as any).args[0].extensions = { directives };
    return schema;
  }

  it('inspects directives applied to arguments of directive definitions', () => {
    expect(() =>
      validateMeshDirectives(withDefinitionArgDirective({ transport: [{ kind: 'http' }] }), {
        requireCoreLinkForUsages: false,
      }),
    ).toThrow(/@transport is SCHEMA-only; found on argument "@custom\(arg:\)"/);
  });

  it('accepts schemas whose directive definition arguments carry no Mesh directives', () => {
    expect(() => validateMeshDirectives(withDefinitionArgDirective({}))).not.toThrow();
  });
});
