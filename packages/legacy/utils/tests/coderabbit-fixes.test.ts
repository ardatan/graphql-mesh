import { buildSchema, type GraphQLSchema } from 'graphql';
import { validateMongoMappingSyntax } from '../src/mongo-binder-syntax';
import { validateProtobufCompactMappingSyntax } from '../src/protobuf-binder-syntax';
import { PROTOBUF_MAPPING_SKIP_WS } from '../src/protobuf-mapping-skip-ws';
import { validateThriftCompactSelectionSyntax } from '../src/thrift-binder-syntax';
import { validateMeshDirectives } from '../src/validate-mesh-directives';

function schemaWith(
  links: unknown[],
  fieldDirectives: Record<string, unknown[]>,
  typeSdl = 'type Query { items: String }',
): GraphQLSchema {
  const schema = buildSchema(typeSdl);
  (schema.extensions as any) = { directives: { link: links } };
  (schema.getType('Query') as any).getFields().items.extensions = {
    directives: fieldDirectives,
  };
  return schema;
}

describe('protobuf named definitions resolve ancestors in their reference context', () => {
  it('accepts message&1 inside a definition referenced from the root', () => {
    expect(
      validateProtobufCompactMappingSyntax(
        '@Child {\n  1(message&1): parent\n}\n1(message@Child): child',
      ),
    ).toBeNull();
  });

  it('accounts for the depth of the reference site', () => {
    expect(
      validateProtobufCompactMappingSyntax(
        '@Leaf {\n  1(message&2): up\n}\n1(message): outer {\n  1(message): inner {\n    1(message@Leaf): leaf\n  }\n}',
      ),
    ).toBeNull();
  });

  it('still rejects ancestors beyond the available nesting', () => {
    expect(
      validateProtobufCompactMappingSyntax(
        '@Child {\n  1(message&5): parent\n}\n1(message@Child): child',
      ),
    ).toMatch(/invalid message&5: exceeds nesting depth 2/);
    expect(validateProtobufCompactMappingSyntax('1(message&1): bad')).toMatch(
      /invalid message&1: exceeds nesting depth 1/,
    );
  });

  it('uses the first reference in document order, like the transport', () => {
    const def = '@D {\n  1(message&2): parent\n}\n';
    expect(
      validateProtobufCompactMappingSyntax(
        `${def}1(message@D): shallow\n2(message): nested {\n  1(message@D): deep\n}`,
      ),
    ).toMatch(/invalid message&2: exceeds nesting depth 2/);
    expect(
      validateProtobufCompactMappingSyntax(
        `${def}2(message): nested {\n  1(message@D): deep\n}\n1(message@D): shallow`,
      ),
    ).toBeNull();
  });

  it('does not check ancestors of definitions that are never referenced', () => {
    expect(
      validateProtobufCompactMappingSyntax('@Unused {\n  1(message&9): x\n}\n1(string): id'),
    ).toBeNull();
  });

  it('accepts GraphQL-field-first selection alongside wire-id-first args', () => {
    expect(
      validateProtobufCompactMappingSyntax(
        '@Movie {\n  name: 1(string)\n  year: 2(int64)\n}\nresult: 1(repeated message@Movie)',
      ),
    ).toBeNull();
    expect(
      validateProtobufCompactMappingSyntax(
        'title# before colon\n:# after colon\n1# before paren\n(string)\nyear: # mid\n2(int64)',
      ),
    ).toBeNull();
  });

  it('PROTOBUF_MAPPING_SKIP_WS finishes quickly on long # runs (no ReDoS)', () => {
    const hashes = '#'.repeat(24_000);
    // Comment to EOS (no newline): must not explode while still matching skipWs.
    const re = new RegExp(`^name${PROTOBUF_MAPPING_SKIP_WS}$`);
    const started = Date.now();
    expect(re.test(`name${hashes}`)).toBe(true);
    expect(Date.now() - started).toBeLessThan(500);
    // Same span with a following bind colon on the next line (loader/hand form).
    const withColon = new RegExp(`^name${PROTOBUF_MAPPING_SKIP_WS}:`);
    expect(withColon.test(`name${hashes}\n:1(string)`)).toBe(true);
  });
});

describe('mongo binder scanning matches the transport', () => {
  it('rejects whitespace after a dot in dotted paths', () => {
    expect(validateMongoMappingSyntax('name: address.street')).toBeNull();
    expect(validateMongoMappingSyntax('name: address. street')).not.toBeNull();
    expect(validateMongoMappingSyntax('name: $args. filter')).not.toBeNull();
  });

  it('rejects identifier suffixes and non-finite numbers but keeps valid numbers', () => {
    expect(validateMongoMappingSyntax('kind: 2')).toBeNull();
    expect(validateMongoMappingSyntax('kind: 2e3')).toBeNull();
    expect(validateMongoMappingSyntax('kind: -1.5')).toBeNull();
    expect(validateMongoMappingSyntax('kind: 2xx')).not.toBeNull();
    expect(validateMongoMappingSyntax('kind: 1e309')).not.toBeNull();
  });

  it('keeps quote state across lines and still strips comments outside strings', () => {
    expect(validateMongoMappingSyntax('kind: "a\n#b"')).toBeNull();
    expect(validateMongoMappingSyntax('kind: 5 # trailing comment\nname: title')).toBeNull();
  });
});

describe('thrift ->match arms are validated', () => {
  it('rejects malformed arms', () => {
    expect(validateThriftCompactSelectionSyntax('status: 1(i32)->match(bogus)')).toMatch(
      /malformed ->match arm "bogus"/,
    );
    expect(validateThriftCompactSelectionSyntax('status: 1(i32)->match([1])')).toMatch(
      /malformed ->match arm/,
    );
    expect(validateThriftCompactSelectionSyntax('status: 1(i32)->match([1, ])')).toMatch(
      /empty value/,
    );
    expect(validateThriftCompactSelectionSyntax('status: 1(list)->map(bogus)')).toMatch(
      /unsupported ->map/,
    );
    expect(validateThriftCompactSelectionSyntax('status: 1(list)->map(@->match(bogus))')).toMatch(
      /malformed ->match arm/,
    );
  });

  it('accepts valid arms, wildcards, and map(@->match(...))', () => {
    expect(
      validateThriftCompactSelectionSyntax('status: 1(i32)->match([1, "ACTIVE"], [@, @])'),
    ).toBeNull();
    expect(
      validateThriftCompactSelectionSyntax('statuses: 1(list)->map(@->match([1, "ACTIVE"]))'),
    ).toBeNull();
    expect(validateThriftCompactSelectionSyntax('$(i32)->match([0, "ZERO"], [@, @])')).toBeNull();
  });
});

describe('@merge location', () => {
  it('is field-only like the core contract', () => {
    const schema = buildSchema('type Query { items: String } type Product { id: ID }');
    (schema.extensions as any) = {
      directives: {
        link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@merge'] }],
      },
    };
    (schema.getType('Product') as any).extensions = {
      directives: { merge: [{ keyField: 'id' }] },
    };
    expect(() => validateMeshDirectives(schema)).toThrow(
      /@merge is only allowed on FIELD_DEFINITION; found on type "Product" \(OBJECT\)/,
    );
  });
});

describe('Mesh @source ownership', () => {
  const coreWithSource = {
    url: 'https://specs.graphql-mesh.dev/core/v0.1',
    import: ['@source'],
  };

  it('validates malformed arguments when the core link imports @source', () => {
    expect(() =>
      validateMeshDirectives(
        schemaWith([coreWithSource], { source: [{ name: 'id', subgraph: 123 }] }),
      ),
    ).toThrow(
      /@source\.subgraph is required and must be a non-empty string on field "Query\.items"/,
    );
    expect(() =>
      validateMeshDirectives(schemaWith([coreWithSource], { source: [{ name: 'id' }] })),
    ).toThrow(/@source\.subgraph is required/);
  });

  it('validates a present but non-string subgraph without a link', () => {
    expect(() =>
      validateMeshDirectives(schemaWith([], { source: [{ name: 'id', subgraph: 123 }] }), {
        requireCoreLinkForUsages: false,
      }),
    ).toThrow(/@source\.subgraph is required/);
  });

  it('leaves Connectors @source(http:) alone, with or without a core @source import', () => {
    const connectors = { name: 'rest', http: { baseURL: 'https://api.example.com' } };
    expect(() =>
      validateMeshDirectives(schemaWith([coreWithSource], { source: [connectors] })),
    ).not.toThrow();
    expect(() => validateMeshDirectives(schemaWith([], { source: [connectors] }))).not.toThrow();
    expect(() =>
      validateMeshDirectives(schemaWith([], { source: [{ name: 'rest' }] })),
    ).not.toThrow();
  });
});

describe('aliased Mesh directive imports', () => {
  it('applies required-argument checks to an aliased @sql', () => {
    const links = [
      {
        url: 'https://specs.graphql-mesh.dev/sql/v0.1',
        import: [{ name: '@sql', as: '@db' }],
      },
    ];
    expect(() => validateMeshDirectives(schemaWith(links, { db: [{ table: 'albums' }] }))).toThrow(
      /@sql\.kind is required on field "Query\.items"/,
    );
    expect(() =>
      validateMeshDirectives(schemaWith(links, { db: [{ table: 'albums', kind: 'ROWS' }] })),
    ).not.toThrow();
  });

  it('applies argument checks to an aliased @hoist', () => {
    const noSqlLink = [
      {
        url: 'https://specs.graphql-mesh.dev/core/v0.1',
        import: [{ name: '@hoist', as: '@lift' }],
      },
    ];
    expect(() =>
      validateMeshDirectives(schemaWith(noSqlLink, { lift: [{ pathConfig: 'bad' }] })),
    ).toThrow(/@hoist\.pathConfig must be an array on field "Query\.items"/);
  });

  it('keeps aliased pubsub imports working', () => {
    const links = [
      {
        url: 'https://specs.graphql-mesh.dev/pubsub/v0.1',
        import: [{ name: '@pubsubOperation', as: '@myPubsub' }],
      },
    ];
    expect(() =>
      validateMeshDirectives(schemaWith(links, { myPubsub: [{ pubsubTopic: 'item_created' }] })),
    ).not.toThrow();
    expect(() => validateMeshDirectives(schemaWith(links, { myPubsub: [{}] }))).toThrow(
      /@pubsubOperation\.pubsubTopic is required/,
    );
  });

  it('keeps the @meshSource alias of @source validated as Mesh-owned', () => {
    const links = [
      {
        url: 'https://specs.graphql-mesh.dev/core/v0.1',
        import: [{ name: '@source', as: '@meshSource' }],
      },
    ];
    expect(() =>
      validateMeshDirectives(schemaWith(links, { meshSource: [{ name: 'items' }] })),
    ).toThrow(/@meshSource\.subgraph is required/);
  });

  it('keeps Mesh ownership for a renamed @source import', () => {
    const links = [
      {
        url: 'https://specs.graphql-mesh.dev/core/v0.1',
        import: [{ name: '@source', as: '@src' }],
      },
    ];
    expect(() => validateMeshDirectives(schemaWith(links, { src: [{ name: 'items' }] }))).toThrow(
      /@source\.subgraph is required and must be a non-empty string on field "Query\.items"/,
    );
    expect(() =>
      validateMeshDirectives(schemaWith(links, { src: [{ name: 'items', subgraph: 'api' }] })),
    ).not.toThrow();
    expect(() =>
      validateMeshDirectives(
        schemaWith(links, {
          src: [{ name: 'rest', http: { baseURL: 'https://api.example.com' } }],
        }),
      ),
    ).not.toThrow();
  });

  it('validates arguments of an aliased @transport', () => {
    const links = [
      {
        url: 'https://specs.graphql-mesh.dev/core/v0.1',
        import: [{ name: '@transport', as: '@t' }],
      },
    ];
    const withTransport = (entry: Record<string, unknown>) => {
      const schema = buildSchema('type Query { items: String }');
      (schema.extensions as any) = { directives: { link: links, t: [entry] } };
      return schema;
    };
    expect(() => validateMeshDirectives(withTransport({ kind: 42 }))).toThrow(
      /@transport\.kind must be a string/,
    );
    expect(() =>
      validateMeshDirectives(withTransport({ subgraph: 'api', kind: 'postgress' })),
    ).toThrow(/@transport\.kind "postgress"/);
    expect(() =>
      validateMeshDirectives(
        withTransport({ subgraph: 'api', kind: 'http', location: 'http://x' }),
      ),
    ).not.toThrow();
  });
});
