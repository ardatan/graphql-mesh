import { buildSchema } from 'graphql';
import { validateMeshDirectives } from '../src/validate-mesh-directives';

describe('validateMeshDirectives (GM-37)', () => {
  it('accepts core @link + valid @transport', () => {
    const schema = buildSchema(/* GraphQL */ `
      extend schema
        @link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])
        @transport(subgraph: "chinook", kind: "sql", location: "file:chinook.db")

      directive @link(url: String, import: [String]) repeatable on SCHEMA
      directive @transport(subgraph: String, kind: String!, location: String) repeatable on SCHEMA

      type Query {
        ok: String
      }
    `);
    (schema.extensions as any) = {
      directives: {
        link: [
          {
            url: 'https://specs.graphql-mesh.dev/core/v0.1',
            import: ['@transport'],
          },
        ],
        transport: [{ subgraph: 'chinook', kind: 'sql', location: 'file:chinook.db' }],
      },
    };
    expect(() => validateMeshDirectives(schema)).not.toThrow();
  });

  it('rejects non-string @transport.kind', () => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        ok: String
      }
    `);
    (schema.extensions as any) = {
      directives: {
        link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@transport'] }],
        transport: [{ kind: 1 }],
      },
    };
    expect(() => validateMeshDirectives(schema)).toThrow(/@transport\.kind must be a string/);
  });

  it('rejects unsupported Mesh spec version', () => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        ok: String
      }
    `);
    (schema.extensions as any) = {
      directives: {
        link: [{ url: 'https://specs.graphql-mesh.dev/core/v9.9', import: ['@transport'] }],
        transport: [{ kind: 'sql' }],
      },
    };
    expect(() => validateMeshDirectives(schema)).toThrow(/unsupported Mesh spec/);
  });

  it('rejects @transport without kind', () => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        ok: String
      }
    `);
    (schema.extensions as any) = {
      directives: {
        link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@transport'] }],
        transport: [{ subgraph: 'chinook', location: 'file:chinook.db' }],
      },
    };
    expect(() => validateMeshDirectives(schema)).toThrow(/@transport\.kind is required/);
  });

  it('allows options-only @transport without kind (Gateway-inferred connect)', () => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        ok: String
      }
    `);
    (schema.extensions as any) = {
      directives: {
        link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@transport'] }],
        transport: [{ options: { odata: { batch: 'json' } } }],
      },
    };
    expect(() => validateMeshDirectives(schema)).not.toThrow();
  });

  it('rejects non-array @hoist.pathConfig', () => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        ok: String
      }
    `);
    (schema.extensions as any) = {
      directives: {
        link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@hoist'] }],
      },
    };
    const query = schema.getType('Query') as any;
    query.getFields().ok.extensions = {
      directives: { hoist: [{ pathConfig: 'user.name' }] },
    };
    expect(() => validateMeshDirectives(schema)).toThrow(/@hoist\.pathConfig must be an array/);
  });

  it('accepts pubsub/v0.1-only @link with @pubsubOperation and @pubsubPublish (no core @link)', () => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        ok: String
      }
      type Mutation {
        createItem: String
      }
      type Subscription {
        itemCreated: String
      }
    `);
    (schema.extensions as any) = {
      directives: {
        link: [
          {
            url: 'https://specs.graphql-mesh.dev/pubsub/v0.1',
            import: ['@pubsubOperation', '@pubsubPublish'],
          },
        ],
      },
    };
    const mutation = schema.getType('Mutation') as any;
    mutation.getFields().createItem.extensions = {
      directives: { pubsubPublish: [{ pubsubTopic: 'item_created' }] },
    };
    const subscription = schema.getType('Subscription') as any;
    subscription.getFields().itemCreated.extensions = {
      directives: { pubsubOperation: [{ pubsubTopic: 'item_created' }] },
    };
    expect(() => validateMeshDirectives(schema)).not.toThrow();
  });

  it('accepts pubsub/v0.1 alongside core/v0.1', () => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        ok: String
      }
      type Subscription {
        itemCreated: String
      }
    `);
    (schema.extensions as any) = {
      directives: {
        link: [
          { url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@transport'] },
          { url: 'https://specs.graphql-mesh.dev/pubsub/v0.1', import: ['@pubsubOperation'] },
        ],
        transport: [{ kind: 'connect', location: 'http://localhost:4000' }],
      },
    };
    const subscription = schema.getType('Subscription') as any;
    subscription.getFields().itemCreated.extensions = {
      directives: { pubsubOperation: [{ pubsubTopic: 'item_created' }] },
    };
    expect(() => validateMeshDirectives(schema)).not.toThrow();
  });

  it('rejects core/v0.1 @link importing @pubsubOperation or @pubsubPublish', () => {
    const makeSchema = (importValue: unknown) => {
      const schema = buildSchema(/* GraphQL */ `
        type Query {
          ok: String
        }
      `);
      (schema.extensions as any) = {
        directives: {
          link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: importValue }],
        },
      };
      return schema;
    };

    expect(() => validateMeshDirectives(makeSchema(['@pubsubOperation']))).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
    expect(() => validateMeshDirectives(makeSchema(['@pubsubPublish']))).toThrow(
      /@pubsubPublish belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
    expect(() =>
      validateMeshDirectives(makeSchema([{ name: '@pubsubOperation', as: '@myPubsub' }])),
    ).toThrow(/@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1/);
    expect(() => validateMeshDirectives(makeSchema('@pubsubOperation'))).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
    expect(() =>
      validateMeshDirectives(makeSchema({ name: '@pubsubPublish', as: '@myPublish' })),
    ).toThrow(
      /@pubsubPublish belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
  });

  it('rejects @pubsubOperation / @pubsubPublish usage without a pubsub @link', () => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        ok: String
      }
      type Subscription {
        itemCreated: String
      }
    `);
    const subscription = schema.getType('Subscription') as any;
    subscription.getFields().itemCreated.extensions = {
      directives: { pubsubOperation: [{ pubsubTopic: 'item_created' }] },
    };
    expect(() => validateMeshDirectives(schema)).toThrow(/no supported pubsub @link was found/);
  });

  it('rejects unsupported pubsub spec version', () => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        ok: String
      }
    `);
    (schema.extensions as any) = {
      directives: {
        link: [{ url: 'https://specs.graphql-mesh.dev/pubsub/v9.9', import: ['@pubsubOperation'] }],
      },
    };
    expect(() => validateMeshDirectives(schema)).toThrow(/unsupported Mesh spec "pubsub"/);
  });

  it('rejects core/v0.1 pubsub imports in soft mode (array and single string)', () => {
    const makeSchema = (importValue: unknown) => {
      const schema = buildSchema(/* GraphQL */ `
        type Query {
          ok: String
        }
        type Subscription {
          itemCreated: String
        }
      `);
      (schema.extensions as any) = {
        directives: {
          link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: importValue }],
        },
      };
      const subscription = schema.getType('Subscription') as any;
      subscription.getFields().itemCreated.extensions = {
        directives: { pubsubOperation: [{ pubsubTopic: 'item_created' }] },
      };
      return schema;
    };

    expect(() => validateMeshDirectives(makeSchema(['@pubsubOperation']), { soft: true })).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
    expect(() => validateMeshDirectives(makeSchema('@pubsubOperation'), { soft: true })).toThrow(
      /@pubsubOperation belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
    expect(() =>
      validateMeshDirectives(makeSchema([{ name: '@pubsubPublish', as: '@myPublish' }]), {
        soft: true,
      }),
    ).toThrow(
      /@pubsubPublish belongs to https:\/\/specs\.graphql-mesh\.dev\/pubsub\/v0\.1, not core\/v0\.1/,
    );
  });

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

  describe('protocol & core directive args and binder syntax', () => {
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

    it('validates @pubsubOperation/@pubsubPublish pubsubTopic and @hoist.pathConfig items', () => {
      const pubsubSchema = buildSchema(/* GraphQL */ `
        type Query {
          ok: String
        }
        type Subscription {
          events: String
        }
      `);
      (pubsubSchema.extensions as any) = {
        directives: {
          link: [
            { url: 'https://specs.graphql-mesh.dev/pubsub/v0.1', import: ['@pubsubOperation'] },
          ],
        },
      };
      (pubsubSchema.getType('Subscription') as any).getFields().events.extensions = {
        directives: { pubsubOperation: [{}] },
      };
      expect(() => validateMeshDirectives(pubsubSchema)).toThrow(
        /@pubsubOperation\.pubsubTopic is required and must be a non-empty string on field "Subscription\.events"/,
      );

      const hoistSchema = buildSchema(/* GraphQL */ `
        type Query {
          ok: String
        }
      `);
      (hoistSchema.extensions as any) = {
        directives: {
          link: [{ url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@hoist'] }],
        },
      };
      (hoistSchema.getType('Query') as any).getFields().ok.extensions = {
        directives: { hoist: [{ pathConfig: [] }] },
      };
      expect(() => validateMeshDirectives(hoistSchema)).toThrow(
        /@hoist\.pathConfig must not be empty on field "Query\.ok"/,
      );
    });

    it('validates Neo4j directive args and locations on Neo4j subgraphs', () => {
      const schema = buildSchema(/* GraphQL */ `
        type Query {
          movies: [Movie]
        }
        type Movie {
          title: String
          actors: [String]
        }
      `);
      (schema.extensions as any) = {
        directives: {
          link: [
            { url: 'https://specs.graphql-mesh.dev/core/v0.1', import: ['@transport'] },
            {
              url: 'https://specs.graphql-mesh.dev/neo4j/v0.1',
              import: ['@node', '@relationship', '@cypher'],
            },
          ],
          transport: [{ subgraph: 'Movies', kind: 'neo4j' }],
        },
      };
      const movie = schema.getType('Movie') as any;
      movie.extensions = { directives: { node: [{}] } };
      movie.getFields().actors.extensions = {
        directives: { relationship: [{ type: 'ACTED_IN', direction: 'SIDEWAYS' }] },
      };
      expect(() => validateMeshDirectives(schema)).toThrow(
        /@relationship\.direction "SIDEWAYS" is invalid on field "Movie\.actors"/,
      );

      movie.getFields().actors.extensions = {
        directives: { cypher: [{ statement: 'RETURN 1' }] },
      };
      expect(() => validateMeshDirectives(schema)).toThrow(
        /@cypher\.columnName is required and must be a non-empty string on field "Movie\.actors"/,
      );
    });
  });
});
