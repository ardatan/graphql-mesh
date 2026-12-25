import { graphql, parse, print, type OperationDefinitionNode } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { parseSelectionSet } from '@graphql-tools/utils';
import { mergeRootValues } from '../../src/backbone/execute/mergeResults.js';
import {
  buildQueryPlan,
  collectExecutableNodes,
  getBackboneExecutorBySchema,
} from '../../src/backbone/index.js';
import {
  buildBatchedMergeDocument,
  restoreMergeFieldAliases,
} from '../../src/backbone/mergeEntry.js';
import { stitchSchemas } from '../../src/stitchSchemas.js';
import { ValidationLevel } from '../../src/types.js';
import { planTree } from '../backbone/planTree.js';

function planNodes(schema: Parameters<typeof buildQueryPlan>[0], source: string) {
  const document = parse(source);
  const plan = buildQueryPlan(schema, document.definitions[0] as OperationDefinitionNode, {});
  const nodes: any[] = [];
  collectExecutableNodes(planTree(plan), nodes, {});
  return { plan, nodes };
}

function mixedBatchSchemas() {
  const reverseResults = (results: unknown[]) => [...results].reverse();
  const entities = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      scalar _Any
      type User {
        id: ID!
        note: String
      }
      type Product {
        upc: ID!
        note: Int
      }
      union _Entity = User | Product
      type Query {
        _entities(representations: [_Any!]!): [_Entity]!
      }
    `,
    resolvers: {
      Query: {
        _entities: (
          _: unknown,
          { representations }: { representations: Array<Record<string, string>> },
        ) =>
          [...representations]
            .reverse()
            .map(rep =>
              rep.__typename === 'User'
                ? { __typename: 'User', id: rep.id, note: `user-${rep.id}` }
                : { __typename: 'Product', upc: rep.upc, note: Number(rep.upc === 'b' ? 2 : 1) },
            ),
      },
      Product: {
        note: (product: { upc: string; note: number }) => {
          if (product.upc === 'b') {
            throw new Error('product-b-failed');
          }
          return product.note;
        },
      },
    },
  });
  const roots = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type User {
        id: ID!
      }
      type Product {
        upc: ID!
      }
      type Query {
        users: [User!]!
        products: [Product!]!
      }
    `,
    resolvers: {
      Query: {
        users: () => [{ id: 'u1' }, { id: 'u2' }],
        products: () => [{ upc: 'a' }, { upc: 'b' }],
      },
    },
  });
  return stitchSchemas({
    subschemas: [
      {
        schema: entities,
        executor: createDefaultExecutor(entities),
        merge: {
          User: {
            selectionSet: '{ id }',
            fieldName: '_entities',
            key: ({ id }: { id: string }) => ({ __typename: 'User', id }),
            argsFromKeys: (representations: readonly unknown[]) => ({ representations }),
            valuesFromResults: reverseResults,
          },
          Product: {
            selectionSet: '{ upc }',
            fieldName: '_entities',
            key: ({ upc }: { upc: string }) => ({ __typename: 'Product', upc }),
            argsFromKeys: (representations: readonly unknown[]) => ({ representations }),
            valuesFromResults: reverseResults,
          },
        },
      },
      { schema: roots, executor: createDefaultExecutor(roots) },
    ],
    typeMergingOptions: { validationSettings: { validationLevel: ValidationLevel.Off } },
  });
}

describe('CodeRabbit stitch deferred regressions', () => {
  it('compiled batch restore maps follow valuesFromResults provenance', async () => {
    const schema = mixedBatchSchemas();
    const source = /* GraphQL */ `
      {
        users {
          id
          note
        }
        products {
          upc
          note
        }
      }
    `;
    const { plan } = planNodes(schema, source);
    expect(plan.plan?.mode).toBe('syncTopo');
    // `info` keeps lean wire off so the compiled BatchFetch runner handles the hop.
    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({
      document: parse(source),
      variables: {},
      context: {},
      info: { schema } as any,
    })) as { data?: unknown; errors?: Array<{ message: string; path?: readonly unknown[] }> };
    expect(result.data).toEqual({
      users: [
        { id: 'u1', note: 'user-u1' },
        { id: 'u2', note: 'user-u2' },
      ],
      products: [
        { upc: 'a', note: 1 },
        { upc: 'b', note: null },
      ],
    });
    expect(result.errors?.some(error => error.message === 'product-b-failed')).toBe(true);
    expect(
      result.errors?.some(error =>
        error.path?.some(
          segment => String(segment).startsWith('a') && String(segment).includes('_'),
        ),
      ),
    ).toBe(false);
    expect(result.errors?.some(error => error.path?.includes('note'))).toBe(true);
  });

  it('raw batch restore maps follow valuesFromResults provenance', async () => {
    const schema = mixedBatchSchemas();
    const source = /* GraphQL */ `
      query ($on: Boolean!) {
        users {
          id
          note @include(if: $on)
        }
        products {
          upc
          note @include(if: $on)
        }
      }
    `;
    const { nodes } = planNodes(schema, source);
    expect(nodes.some(node => node.kind === 'BatchFetch')).toBe(true);
    // `@include` keeps compilation off; `info` keeps lean wire off so the raw
    // BatchFetch runner handles the hop.
    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({
      document: parse(source),
      variables: { on: true },
      context: {},
      info: { schema } as any,
    })) as { data?: unknown; errors?: Array<{ message: string; path?: readonly unknown[] }> };
    expect(result.data).toEqual({
      users: [
        { id: 'u1', note: 'user-u1' },
        { id: 'u2', note: 'user-u2' },
      ],
      products: [
        { upc: 'a', note: 1 },
        { upc: 'b', note: null },
      ],
    });
    expect(result.errors?.some(error => error.message === 'product-b-failed')).toBe(true);
    expect(
      result.errors?.some(error =>
        error.path?.some(
          segment => String(segment).startsWith('a') && String(segment).includes('_'),
        ),
      ),
    ).toBe(false);
    expect(result.errors?.some(error => error.path?.includes('note'))).toBe(true);
  });

  it('keeps nested merge-key fields on the producer a later entity fetch waits on', async () => {
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          name: String
        }
        type Query {
          product(id: ID!): Product
        }
      `,
      resolvers: { Query: { product: () => ({ id: 'p1', name: 'Hat' }) } },
    });
    const details = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Organization {
          id: ID!
          code: String
        }
        type Product {
          id: ID!
          organization: Organization
        }
        type Query {
          productById(id: ID!): Product
        }
      `,
      resolvers: {
        Query: {
          productById: () => ({ id: 'p1', organization: { id: 'org-1', code: 'ACME' } }),
        },
      },
    });
    const stock = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Organization {
          id: ID!
        }
        type Product {
          organization: Organization
          stock: Int
        }
        type Query {
          productByOrg(orgId: ID!): Product
        }
      `,
      resolvers: {
        Query: {
          productByOrg: (_: unknown, { orgId }: { orgId: string }) => ({
            organization: { id: orgId },
            stock: orgId === 'org-1' ? 7 : -1,
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'Catalog', schema: catalog, executor: createDefaultExecutor(catalog) },
        {
          name: 'Details',
          schema: details,
          executor: createDefaultExecutor(details),
          merge: {
            Product: {
              selectionSet: '{ id }',
              fieldName: 'productById',
              args: (original: { id: string }) => ({ id: original.id }),
            },
          },
        },
        {
          name: 'Stock',
          schema: stock,
          executor: createDefaultExecutor(stock),
          merge: {
            Product: {
              selectionSet: '{ organization { id } }',
              fieldName: 'productByOrg',
              args: (original: { organization: { id: string } }) => ({
                orgId: original.organization.id,
              }),
            },
          },
        },
      ],
      typeMergingOptions: { validationSettings: { validationLevel: ValidationLevel.Off } },
    });
    const source = /* GraphQL */ `
      {
        product(id: "p1") {
          name
          organization {
            code
          }
          stock
        }
      }
    `;
    const { nodes } = planNodes(schema, source);
    const later = nodes.find(
      node => node.entityTypeName === 'Product' && node.subschema?.name === 'Stock',
    );
    expect(later?.dependsOn?.length).toBeGreaterThan(0);
    const producer = nodes.find(node => node.id === later.dependsOn[0]);
    expect(print(producer.selectionSet)).toMatch(/organization\s*\{[^}]*\bid\b/);
    const result = await graphql({ schema, source });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      product: { name: 'Hat', organization: { code: 'ACME' }, stock: 7 },
    });
  });

  it('drops a merged-root sibling error when the overlapping field is filled', async () => {
    const accounts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          email: String
        }
        type Query {
          userById(id: ID!): User
          ping: String
        }
      `,
      resolvers: {
        Query: {
          userById: () => ({ id: '5', email: null }),
          ping: () => 'pong',
        },
        User: {
          email: () => {
            throw new Error('accounts email failed');
          },
        },
      },
    });
    const profiles = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          email: String
        }
        type Query {
          userById(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          userById: () => ({ id: '5', email: 'healthy@example.com' }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'Accounts', schema: accounts, executor: createDefaultExecutor(accounts) },
        { name: 'Profiles', schema: profiles, executor: createDefaultExecutor(profiles) },
      ],
      typeMergingOptions: { validationSettings: { validationLevel: ValidationLevel.Off } },
    });
    const source = /* GraphQL */ `
      {
        ping
        userById(id: "5") {
          id
          email
        }
      }
    `;
    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({
      document: parse(source),
      variables: {},
      context: {},
    })) as { data?: unknown; errors?: Array<{ message: string }> };
    expect(result.data).toEqual({
      ping: 'pong',
      userById: { id: '5', email: 'healthy@example.com' },
    });
    expect(result.errors ?? []).toEqual([]);
  });

  it('does not keep a non-owning scalar when shared-root payloads partially overlap', async () => {
    expect(
      mergeRootValues({ id: 'non-owner', left: 'L' }, { id: 'owner', right: 'R' }),
    ).toMatchObject({ id: 'owner', left: 'L', right: 'R' });

    const left = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          left: String
        }
        type Query {
          userById(id: ID!): User
        }
      `,
      resolvers: { Query: { userById: () => ({ id: 'non-owner', left: 'L' }) } },
    });
    const right = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          right: String
        }
        type Query {
          userById(id: ID!): User
        }
      `,
      resolvers: { Query: { userById: () => ({ id: 'owner', right: 'R' }) } },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'Left', schema: left, executor: createDefaultExecutor(left) },
        { name: 'Right', schema: right, executor: createDefaultExecutor(right) },
      ],
      typeMergingOptions: { validationSettings: { validationLevel: ValidationLevel.Off } },
    });
    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({
      document: parse(/* GraphQL */ `
        {
          userById(id: "5") {
            id
            left
            right
          }
        }
      `),
      variables: {},
      context: {},
    })) as { data?: { userById?: { id?: string } } };
    expect(result.data?.userById?.id).toBe('owner');
  });

  it('writes restore entries as own properties for a __proto__ response key', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar _Any
        type EntityA {
          id: ID!
          name: String
        }
        type EntityB {
          id: ID!
          name: Int
        }
        union _Entity = EntityA | EntityB
        type Query {
          _entities(representations: [_Any!]!): [_Entity]!
        }
      `,
    });
    const built = buildBatchedMergeDocument(
      schema,
      {
        fieldName: '_entities',
        key: (parent: { id: string }) => parent.id,
        argsFromKeys: (keys: readonly unknown[]) => ({ representations: keys }),
      },
      [
        {
          entityTypeName: 'EntityA',
          selectionSet: parseSelectionSet('{ __proto__: name }'),
        },
        {
          entityTypeName: 'EntityB',
          selectionSet: parseSelectionSet('{ __proto__: name }'),
        },
      ],
    );
    expect(built).not.toBeNull();
    const restore = built!.fieldAliasRestores?.[0];
    expect(restore).toBeDefined();
    const aliasName = Object.keys(restore!.renames ?? {})[0];
    expect(aliasName).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(restore!.renames, aliasName!)).toBe(true);
    expect(restore!.renames![aliasName!]).toBe('__proto__');

    const payload: Record<string, unknown> = {};
    Object.defineProperty(payload, aliasName!, {
      value: 'kept',
      writable: true,
      enumerable: true,
      configurable: true,
    });
    restoreMergeFieldAliases(payload, restore);
    expect(Object.getPrototypeOf(payload)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(payload, '__proto__')).toBe(true);
    expect(Object.getOwnPropertyDescriptor(payload, '__proto__')?.value).toBe('kept');
  });
});
