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
});
