import {
  buildSchema,
  execute,
  graphql,
  GraphQLDirective,
  GraphQLEnumType,
  GraphQLError,
  GraphQLInputObjectType,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLSchema,
  GraphQLString,
  Kind,
  parse,
  print,
  versionInfo,
  type FieldNode,
  type OperationDefinitionNode,
} from 'graphql';
import { createDefaultExecutor, type StitchingInfo } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { parseSelectionSet, type ExecutionRequest } from '@graphql-tools/utils';
import { pushEntityErrors } from '../../src/backbone/execute/entityErrors.js';
import { mergeRootValues } from '../../src/backbone/execute/mergeResults.js';
import { applyValuesFromResultsOnce } from '../../src/backbone/execute/valuesFromResults.js';
import {
  buildQueryPlan,
  collectExecutableNodes,
  getBackboneExecutorBySchema,
} from '../../src/backbone/index.js';
import {
  buildBatchedMergeDocument,
  restoreMergeFieldAliases,
} from '../../src/backbone/mergeEntry.js';
import { entryPointAppliesToParent } from '../../src/entryPointAppliesToParent.js';
import { mergeDirectives } from '../../src/mergeDirectives.js';
import { resolveLocalFieldResult } from '../../src/resolveLocalFieldResult.js';
import { forwardArgsToSelectionSet } from '../../src/selectionSetArgs.js';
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

function mixedBatchSchemas({
  valuesFromResults = results => [...results].reverse(),
  executor,
}: {
  valuesFromResults?: (results: any[]) => any[];
  executor?: (request: ExecutionRequest) => any;
} = {}) {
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
        executor: executor ?? createDefaultExecutor(entities),
        merge: {
          User: {
            selectionSet: '{ id }',
            fieldName: '_entities',
            key: ({ id }: { id: string }) => ({ __typename: 'User', id }),
            argsFromKeys: (representations: readonly unknown[]) => ({ representations }),
            valuesFromResults,
          },
          Product: {
            selectionSet: '{ upc }',
            fieldName: '_entities',
            key: ({ upc }: { upc: string }) => ({ __typename: 'Product', upc }),
            argsFromKeys: (representations: readonly unknown[]) => ({ representations }),
            valuesFromResults,
          },
        },
      },
      { schema: roots, executor: createDefaultExecutor(roots) },
    ],
    typeMergingOptions: { validationSettings: { validationLevel: ValidationLevel.Off } },
  });
}

describe('CodeRabbit stitch regressions', () => {
  describe('selectionSetArgs own-property mapping', () => {
    it('does not treat inherited toString as an explicit mapping', () => {
      const gatewayField = parseSelectionSet('{ posts(pageNumber: 1) }').selections[0] as FieldNode;
      const mapping = Object.create({ toString: ['pageNumber'] }) as Record<string, string[]>;
      expect(Object.prototype.hasOwnProperty.call(mapping, 'toString')).toBe(false);
      const build = forwardArgsToSelectionSet('{ toString }', mapping);
      const result = build(gatewayField).selections[0] as FieldNode;
      expect(result.name.value).toBe('toString');
      expect(result.arguments ?? []).toHaveLength(0);
    });

    it('forwards arguments for explicit own mappings', () => {
      const gatewayField = parseSelectionSet('{ posts(pageNumber: 1) }').selections[0] as FieldNode;
      const build = forwardArgsToSelectionSet('{ postIds }', { postIds: ['pageNumber'] });
      const result = build(gatewayField).selections[0] as FieldNode;
      expect(result.arguments?.[0]?.name.value).toBe('pageNumber');
    });
  });

  describe('entryPointAppliesToParent type conditions', () => {
    it('ignores type-conditioned fragments that do not match __typename', () => {
      expect(
        entryPointAppliesToParent(
          { selectionSet: '{ ... on Book { isbn } ... on Magazine { issue } }' },
          { __typename: 'Book', isbn: '1' },
        ),
      ).toBe(true);
      expect(
        entryPointAppliesToParent(
          { selectionSet: '{ ... on Book { isbn } ... on Magazine { issue } }' },
          { __typename: 'Book' },
        ),
      ).toBe(false);
    });
  });

  describe('mergeValidations', () => {
    it('rejects differing list nesting depths', () => {
      expect(() => {
        stitchSchemas({
          typeMergingOptions: {
            validationSettings: { validationLevel: ValidationLevel.Error },
          },
          subschemas: [
            { schema: buildSchema('type Query { field: [[String]] }') },
            { schema: buildSchema('type Query { field: [String] }') },
          ],
        });
      }).toThrow(/inconsistent list types/);
    });

    it('compares input enum names rather than internal values', () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        stitchSchemas({
          typeMergingOptions: {
            validationSettings: { validationLevel: ValidationLevel.Warn },
          },
          subschemas: [
            {
              schema: buildSchema(`
                enum Status { ACTIVE }
                input Filter { status: Status }
                type Query { f(filter: Filter): String }
              `),
            },
            {
              schema: makeExecutableSchema({
                typeDefs: `
                  enum Status { ACTIVE }
                  input Filter { status: Status }
                  type Query { f(filter: Filter): String }
                `,
                resolvers: {
                  Status: { ACTIVE: 0 },
                },
              }),
            },
          ],
        });
        expect(warn.mock.calls.some(c => String(c[0]).includes('inconsistent values'))).toBe(false);
      } finally {
        warn.mockRestore();
      }
    });

    it('checks list item nullability in strict mode', () => {
      expect(() => {
        stitchSchemas({
          typeMergingOptions: {
            validationSettings: {
              validationLevel: ValidationLevel.Error,
              strictNullComparison: true,
            },
          },
          subschemas: [
            { schema: buildSchema('type Query { field: [String!] }') },
            { schema: buildSchema('type Query { field: [String] }') },
          ],
        });
      }).toThrow(/Nullability of field/);
    });
  });

  describe('mergeCandidates', () => {
    it('rejects mixed OneOf and ordinary input definitions', () => {
      expect(() => {
        stitchSchemas({
          subschemas: [
            {
              schema: buildSchema(`
                input Filter @oneOf { a: String b: Int }
                type Query { f(filter: Filter): String }
              `),
            },
            {
              schema: buildSchema(`
                input Filter { a: String b: Int }
                type Query { f(filter: Filter): String }
              `),
            },
          ],
        });
      }).toThrow(/mix OneOf and ordinary/);
    });

    it('preserves non-null when useNonNullableFieldOnConflict is enabled', () => {
      const schema = stitchSchemas({
        typeMergingOptions: {
          useNonNullableFieldOnConflict: true,
          validationSettings: { validationLevel: ValidationLevel.Off },
        },
        subschemas: [
          { schema: buildSchema('type Query { field: String }') },
          { schema: buildSchema('type Query { field: String! }') },
        ],
      });
      const field = schema.getQueryType()!.getFields().field!;
      expect(String(field.type)).toBe('String!');
    });
  });

  describe('mergeDirectives', () => {
    it('preserves an agreed deprecationReason across candidates', () => {
      const a = new GraphQLDirective({
        name: 'feature',
        locations: ['FIELD_DEFINITION' as any],
        deprecationReason: 'use other',
      });
      const b = new GraphQLDirective({
        name: 'feature',
        locations: ['FIELD_DEFINITION' as any],
        args: { flag: { type: GraphQLString } },
      });
      const merged = mergeDirectives(new Set([a, b]))!;
      expect(merged.deprecationReason).toBe('use other');
    });
  });

  describe('resolveLocalFieldResult', () => {
    function infoOf(source: string) {
      const document = parse(source);
      const operation = document.definitions[0] as OperationDefinitionNode;
      const fieldNode = operation.selectionSet.selections[0] as FieldNode;
      const schema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Variant {
            sku: String
            price: Int
          }
          type Product {
            id: ID!
            name: String
            label: String
            variants: [Variant]
          }
          type Query {
            product: Product
          }
        `,
      });
      return {
        schema,
        fieldName: 'product',
        fieldNodes: [fieldNode],
        returnType: schema.getType('Product')!,
        parentType: schema.getQueryType()!,
        fragments: {},
        variableValues: {},
      } as any;
    }

    it('does not concatenate a local list with its hydrated result', async () => {
      const schema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Variant {
            sku: String
            price: Int
          }
          type Product {
            id: ID!
            variants: [Variant]
          }
          type Query {
            product: Product
          }
        `,
      });
      const productType = schema.getType('Product')!;
      const subschema = { merge: { Product: {} } } as any;
      const resolver = jest.fn(async () => ({
        variants: [{ sku: 'A', price: 10 }],
      }));
      const stitchingInfo = {
        mergedTypes: {
          Product: {
            selectionSets: new Map([[subschema, parseSelectionSet('{ id }')]]),
            resolvers: new Map([[subschema, resolver]]),
            entryPointSelectionSets: undefined,
            fieldSelectionSets: new Map(),
          },
        },
        fieldNodesByField: Object.create(null),
      } as unknown as StitchingInfo;

      const result = await resolveLocalFieldResult(
        { id: '1', variants: [{ sku: 'A' }] },
        {},
        {
          ...infoOf('{ product { variants { sku price } } }'),
          schema: { extensions: { stitchingInfo }, getType: schema.getType.bind(schema) },
          returnType: productType,
        },
        stitchingInfo,
      );

      expect(resolver).toHaveBeenCalled();
      expect(Array.isArray(result.variants)).toBe(true);
      expect(result.variants).toHaveLength(1);
      expect(result.variants[0]).toMatchObject({ sku: 'A', price: 10 });
    });

    it('preserves ExternalObject annotations from the delegated result', async () => {
      // Same symbols annotateExternalObject uses; nested type merging needs them.
      const EXT = Symbol.for('subschemaErrors');
      const OBJ = Symbol.for('initialSubschema');
      const resolver = jest.fn(async () => {
        const hydrated: Record<string | symbol, unknown> = {
          id: '1',
          name: 'Desk',
          review: { id: '1' },
        };
        Object.defineProperty(hydrated, EXT, { value: [], writable: true });
        Object.defineProperty(hydrated, OBJ, { value: { name: 'products' }, writable: true });
        return hydrated;
      });
      const schema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Review {
            id: ID!
            content: String
          }
          type Product {
            id: ID!
            name: String
            review: Review
          }
          type Query {
            product: Product
          }
        `,
      });
      const productType = schema.getType('Product')!;
      const subschema = { merge: { Product: {} } } as any;
      const stitchingInfo = {
        mergedTypes: {
          Product: {
            selectionSets: new Map([[subschema, parseSelectionSet('{ id }')]]),
            resolvers: new Map([[subschema, resolver]]),
            entryPointSelectionSets: undefined,
            fieldSelectionSets: new Map(),
          },
        },
        fieldNodesByField: Object.create(null),
      } as unknown as StitchingInfo;

      const result = await resolveLocalFieldResult(
        { id: '1', name: 'Desk' },
        {},
        {
          ...infoOf('{ product { name review { id content } } }'),
          schema: { extensions: { stitchingInfo }, getType: schema.getType.bind(schema) },
          returnType: productType,
        },
        stitchingInfo,
      );

      expect(resolver).toHaveBeenCalled();
      expect(result[EXT]).toEqual([]);
      expect(result[OBJ]).toEqual({ name: 'products' });
      expect(result.review).toEqual({ id: '1' });
    });

    it('does not mutate the resolver payload when adding __typename', async () => {
      const original: { id: string; __typename?: string } = { id: '1' };
      const resolver = jest.fn(async (parent: any) => {
        expect(parent).not.toBe(original);
        expect(parent.__typename).toBe('Product');
        expect(original.__typename).toBeUndefined();
        return { name: 'Hydrated' };
      });
      const schema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Product {
            id: ID!
            name: String
          }
          type Query {
            product: Product
          }
        `,
      });
      const productType = schema.getType('Product')!;
      const subschema = { merge: { Product: {} } } as any;
      const stitchingInfo = {
        mergedTypes: {
          Product: {
            selectionSets: new Map([[subschema, parseSelectionSet('{ id }')]]),
            resolvers: new Map([[subschema, resolver]]),
            entryPointSelectionSets: undefined,
            fieldSelectionSets: new Map(),
          },
        },
        fieldNodesByField: Object.create(null),
      } as unknown as StitchingInfo;

      await resolveLocalFieldResult(
        original,
        {},
        {
          ...infoOf('{ product { name } }'),
          schema: { extensions: { stitchingInfo }, getType: schema.getType.bind(schema) },
          returnType: productType,
        },
        stitchingInfo,
      );
      expect(original).toEqual({ id: '1' });
      expect(resolver).toHaveBeenCalled();
    });
  });

  describe('relay concrete __resolveType', () => {
    it('does not return the Node interface from fragment conditions', async () => {
      const { handleRelaySubschemas } = await import('../../src/relay.js');
      const userSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          interface Node {
            id: ID!
          }
          type User implements Node {
            id: ID!
            name: String
          }
          type Query {
            node(id: ID!): Node
            user(id: ID!): User
          }
        `,
        resolvers: {
          Query: {
            user: () => ({ id: '1', name: 'Ada' }),
            node: () => ({ id: '1' }),
          },
          Node: { __resolveType: () => 'User' },
        },
      });
      const subschemas = handleRelaySubschemas([{ schema: userSchema }]);
      const relay = subschemas[subschemas.length - 1]!;
      const resolveType = (relay.schema.getType('Node') as any).resolveType;
      const type = resolveType(
        { id: '1' },
        {},
        {
          fieldNodes: [
            {
              selectionSet: {
                selections: [
                  {
                    kind: Kind.INLINE_FRAGMENT,
                    typeCondition: { name: { value: 'Node' } },
                    selectionSet: { selections: [] },
                  },
                  {
                    kind: Kind.INLINE_FRAGMENT,
                    typeCondition: { name: { value: 'User' } },
                    selectionSet: { selections: [] },
                  },
                ],
              },
            },
          ],
          fragments: {},
        },
      );
      expect(type).toBe('User');
      expect(type).not.toBe('Node');
    });
  });

  describe('merge arg variable collision (68f71bace7)', () => {
    it('renames the generated merge variable when the client already claims that name', async () => {
      const { buildBatchedMergeDocument } = await import('../../src/backbone/mergeEntry.js');
      const schema = buildSchema(/* GraphQL */ `
        scalar _Any
        type Product {
          id: ID!
          name: String
        }
        type Query {
          _entities(representations: [_Any!]!): [Product]!
        }
      `);
      const operation = parse(/* GraphQL */ `
        query ($representations: Boolean!) {
          product {
            name @include(if: $representations)
          }
        }
      `).definitions[0] as OperationDefinitionNode;
      const built = buildBatchedMergeDocument(
        schema,
        {
          fieldName: '_entities',
          key: (p: any) => p.id,
          argsFromKeys: (keys: readonly any[]) => ({ representations: keys }),
        },
        [
          {
            entityTypeName: 'Product',
            selectionSet: parseSelectionSet('{ name @include(if: $representations) }'),
          },
        ],
        'Q',
        operation,
      );
      expect(built).not.toBeNull();
      expect(built!.mergeVariableName).toBe('_stitch_representations');
      expect(built!.clientVariableNames).toEqual(['representations']);
      const op = built!.document.definitions[0] as OperationDefinitionNode;
      const varNames = op.variableDefinitions!.map(d => d.variable.name.value);
      expect(varNames).toEqual(['_stitch_representations', 'representations']);
      const arg = (op.selectionSet.selections[0] as any).arguments[0];
      expect(arg.name.value).toBe('representations');
      expect(arg.value.name.value).toBe('_stitch_representations');
      // Walk the AST so @include still names the client Boolean, not the merge list.
      const includeVars: string[] = [];
      const visitSels = (sels: readonly any[]) => {
        for (const s of sels) {
          for (const d of s.directives ?? []) {
            if (d.name?.value === 'include') {
              const ifArg = (d.arguments ?? []).find((a: any) => a.name?.value === 'if');
              if (ifArg?.value?.kind === 'Variable') {
                includeVars.push(ifArg.value.name.value);
              }
            }
          }
          if (s.selectionSet) visitSels(s.selectionSet.selections);
        }
      };
      visitSels(op.selectionSet.selections);
      expect(includeVars).toEqual(['representations']);
      expect(includeVars).not.toContain(built!.mergeVariableName);
    });
  });

  describe('local field dependency completeness (531f2c5cc7)', () => {
    it('hydrates when a composite dependency is only partially present', async () => {
      const schema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Seller {
            id: ID!
            name: String
          }
          type Product {
            id: ID!
            seller: Seller
            title: String
          }
          type Query {
            product: Product
          }
        `,
      });
      const productType = schema.getType('Product')!;
      const subschema = { merge: { Product: {} } } as any;
      const resolver = jest.fn(async () => ({
        id: '1',
        seller: { id: 's1', name: 'Ada' },
        title: 'Desk',
      }));
      const sellerNameDep = parseSelectionSet('{ seller { name } }').selections[0]!;
      const stitchingInfo = {
        mergedTypes: {
          Product: {
            selectionSets: new Map([[subschema, parseSelectionSet('{ id }')]]),
            resolvers: new Map([[subschema, resolver]]),
            entryPointSelectionSets: undefined,
            fieldSelectionSets: new Map(),
          },
        },
        fieldNodesByField: {
          Product: {
            title: [sellerNameDep],
          },
        },
      } as unknown as StitchingInfo;

      const resolved = await resolveLocalFieldResult(
        { id: '1', seller: { id: 's1' }, title: 'Desk' },
        {},
        {
          fieldName: 'product',
          fieldNodes: [parseSelectionSet('{ product { title seller { name } } }').selections[0]],
          returnType: productType,
          parentType: schema.getQueryType()!,
          fragments: {},
          variableValues: {},
          schema: { extensions: { stitchingInfo }, getType: schema.getType.bind(schema) },
        } as any,
        stitchingInfo,
        new Set(['title']),
      );
      expect(resolver).toHaveBeenCalled();
      expect(resolved).toMatchObject({
        seller: { id: 's1', name: 'Ada' },
      });
    });
  });

  describe('onStitchedSchema retains stitchingInfo (75224b02a5)', () => {
    it('restores stitchingInfo when the hook returns a schema without it', () => {
      let capturedStitchingInfo: unknown;
      const schema = stitchSchemas({
        subschemas: [{ schema: buildSchema('type Query { hello: String }') }],
        onStitchedSchema(s) {
          capturedStitchingInfo = s.extensions?.stitchingInfo;
          const { stitchingInfo: _drop, ...rest } = s.extensions ?? {};
          return new GraphQLSchema({
            ...s.toConfig(),
            extensions: rest,
          });
        },
      });
      expect(capturedStitchingInfo).toBeDefined();
      expect(schema.extensions?.stitchingInfo).toBe(capturedStitchingInfo);
    });
  });

  describe('post-10171 deferred follow-ups', () => {
    it('shares compiled hydrate fragment bodies across spread occurrences', async () => {
      const { compileHydrateSelection } =
        await import('../../src/backbone/plan/hydrate/selection.js');
      const doc = parse(/* GraphQL */ `
        query {
          ...A @include(if: $a)
          ...A @include(if: $b)
        }
        fragment A on Query {
          ...B
          ...B
        }
        fragment B on Query {
          hello
        }
      `);
      const op = doc.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
      const fragments: Record<string, any> = {};
      for (const def of doc.definitions) {
        if (def.kind === Kind.FRAGMENT_DEFINITION) {
          fragments[def.name.value] = def;
        }
      }
      const compiled = compileHydrateSelection(op.selectionSet.selections, fragments);
      expect(compiled).toHaveLength(2);
      const a0 = compiled[0]!;
      const a1 = compiled[1]!;
      expect(a0.fragName).toBe('A');
      expect(a1.fragName).toBe('A');
      // Each spread keeps its own @include gate; shared body alone is not enough.
      expect(a0.gate).toEqual([[{ variable: 'a', equals: true }]]);
      expect(a1.gate).toEqual([[{ variable: 'b', equals: true }]]);
      expect(a0.children).toBe(a1.children);
      const bSpreads = a0.children ?? [];
      expect(bSpreads).toHaveLength(2);
      expect(bSpreads[0]!.children).toBe(bSpreads[1]!.children);
      expect(bSpreads[0]!.children?.[0]).toMatchObject({
        kind: 'field',
        fieldName: 'hello',
      });
    });

    it('stamps clientVariableName only when the original arg was a variable', async () => {
      const { compileDelegatedDocument } =
        await import('../../src/backbone/plan/delegate/document.js');
      const { executeDelegatedDocument } =
        await import('../../src/backbone/execute/delegateDocument.js');
      const schema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            lookup(id: ID): String
            holder(id: ID): String
            sibling(id: ID): String
          }
        `,
      });
      const captured: Array<{ field: string; variables: Record<string, unknown> | undefined }> = [];
      const subschema = {
        schema,
        name: 's',
        executor: (request: { document: unknown; variables?: Record<string, unknown> }) => {
          const printed = print(request.document as any);
          const field = printed.includes('sibling')
            ? 'sibling'
            : printed.includes('holder')
              ? 'holder'
              : printed.includes('lookup')
                ? 'lookup'
                : 'unknown';
          captured.push({ field, variables: request.variables });
          return { data: { lookup: 'ok', holder: 'ok', sibling: 'ok' } };
        },
      } as any;
      const fieldNode = parse(/* GraphQL */ `
        query ($id: ID) {
          lookup(id: "B")
        }
      `).definitions[0] as OperationDefinitionNode;
      const lookup = fieldNode.selectionSet.selections[0] as FieldNode;
      const planCtx = {
        schema,
        context: {},
        fragments: {},
        executeFragments: {},
        stitchingInfo: { mergedTypes: {} },
        operation: fieldNode,
      } as any;
      const stamp = compileDelegatedDocument(
        planCtx,
        subschema,
        'query',
        'lookup',
        undefined,
        lookup,
      );
      expect(stamp).toBeDefined();
      const binds = stamp!.sourceVariableBinds ?? [];
      const idBind = binds.find(b => b.argName === 'id');
      expect(idBind).toBeDefined();
      expect(idBind!.clientVariableName).toBeUndefined();

      // Variable name must differ from arg name so stamping argName would fail.
      const holderOp = parse(/* GraphQL */ `
        query ($clientId: ID) {
          holder(id: $clientId)
        }
      `).definitions[0] as OperationDefinitionNode;
      const holder = holderOp.selectionSet.selections[0] as FieldNode;
      const holderStamp = compileDelegatedDocument(
        { ...planCtx, operation: holderOp },
        subschema,
        'query',
        'holder',
        undefined,
        holder,
      );
      const holderBind = (holderStamp!.sourceVariableBinds ?? []).find(b => b.argName === 'id');
      expect(holderBind?.clientVariableName).toBe('clientId');

      const siblingOp = parse(/* GraphQL */ `
        query ($id: ID) {
          sibling(id: $id)
        }
      `).definitions[0] as OperationDefinitionNode;
      const sibling = siblingOp.selectionSet.selections[0] as FieldNode;
      const siblingStamp = compileDelegatedDocument(
        { ...planCtx, operation: siblingOp },
        subschema,
        'query',
        'sibling',
        undefined,
        sibling,
      );

      const info = {
        schema,
        fragments: {},
        operation: fieldNode,
        variableValues: { id: 'C', clientId: 'from-client' },
        fieldNodes: [lookup],
        fieldName: 'lookup',
        returnType: schema.getQueryType()!.getFields().lookup.type,
      } as any;
      const ctx = {
        operation: fieldNode,
        contextValue: {},
        variableValues: { id: 'C', clientId: 'from-client' },
        wireVariableValues: { id: 'C', clientId: 'from-client' },
        rootValue: undefined,
      } as any;

      captured.length = 0;
      await executeDelegatedDocument(stamp!, subschema, { id: 'B' }, ctx, info, info.returnType);
      await executeDelegatedDocument(
        siblingStamp!,
        subschema,
        { id: 'ignored-when-wire' },
        { ...ctx, operation: siblingOp },
        { ...info, operation: siblingOp, fieldNodes: [sibling], fieldName: 'sibling' },
        schema.getQueryType()!.getFields().sibling.type,
      );
      const lookupVars = captured.find(c => c.field === 'lookup')?.variables;
      const siblingVars = captured.find(c => c.field === 'sibling')?.variables;
      // Literal arg uses the execute arg value, not an unrelated client $id.
      expect(lookupVars?.[idBind!.name]).toBe('B');
      // Variable arg forwards the client variable (sibling uses $id → "C").
      const siblingBind = (siblingStamp!.sourceVariableBinds ?? []).find(b => b.argName === 'id');
      expect(siblingVars?.[siblingBind!.name]).toBe('C');
    });

    it('emits union merge keys under member inline fragments', async () => {
      const { shallowEntityBoundarySelections } =
        await import('../../src/backbone/plan/entityBoundary.js');
      const schema = buildSchema(/* GraphQL */ `
        type Book {
          id: ID!
          title: String
        }
        type Magazine {
          id: ID!
          issue: Int
        }
        union Media = Book | Magazine
        type Author {
          id: ID!
          works: Media
        }
        type Query {
          author: Author
        }
      `);
      const subschema = {
        schema,
        transformedSchema: schema,
        merge: {
          Book: { selectionSet: '{ id }' },
          Magazine: { selectionSet: '{ id }' },
          Author: { selectionSet: '{ id }' },
        },
      } as any;
      const stitchingInfo = {
        mergedTypes: {
          Book: {
            selectionSets: new Map([[subschema, parseSelectionSet('{ id }')]]),
            targetSubschemas: [subschema],
          },
          Magazine: {
            selectionSets: new Map([[subschema, parseSelectionSet('{ id }')]]),
            targetSubschemas: [subschema],
          },
          Author: {
            selectionSets: new Map([[subschema, parseSelectionSet('{ id }')]]),
            targetSubschemas: [subschema],
          },
        },
      } as unknown as StitchingInfo;
      const planCtx = {
        schema,
        fragments: {},
        stitchingInfo,
      } as any;
      const selectionSet = parseSelectionSet(/* GraphQL */ `
        {
          id
          works {
            ... on Book {
              title
            }
            ... on Magazine {
              issue
            }
          }
        }
      `);
      const shaped = shallowEntityBoundarySelections(
        selectionSet,
        subschema,
        'Author',
        planCtx,
        undefined,
        ['Author'],
      );
      const printed = print(shaped);
      expect(printed).toContain('... on Book');
      expect(printed).toContain('... on Magazine');
      // Keys survive under member fragments, not as bare union fields.
      expect(printed).toMatch(/works\s*\{\s*__typename/);
      expect(printed).toMatch(/\.\.\. on Book\s*\{\s*__typename\s+title\s+id/);
      expect(printed).toMatch(/\.\.\. on Magazine\s*\{\s*__typename\s+issue\s+id/);
      const works = shaped.selections.find(
        s => s.kind === Kind.FIELD && s.name.value === 'works',
      ) as FieldNode | undefined;
      expect(works?.selectionSet).toBeDefined();
      const directUnderWorks = (works!.selectionSet!.selections ?? []).filter(
        s => s.kind === Kind.FIELD,
      ) as FieldNode[];
      expect(directUnderWorks.map(f => f.name.value)).toEqual(['__typename']);
    });

    it('does not write {} into null flatten slots', async () => {
      const { compileFlattenCollector } =
        await import('../../src/backbone/execute/flattenProgram.js');
      const paths = [['left', 'id']] as any;
      const collector = compileFlattenCollector(paths);
      const data: Record<string, any> = { left: null };
      const out: Array<Record<string, any>> = [];
      collector.collect(data, out);
      expect(data.left).toBeNull();
      expect(out).toEqual([]);
    });

    it('keeps opaque scalar defaults as plan-time constants', async () => {
      // `default: { value }` is GraphQL 17-only; GraphQL 16 discards it.
      if (versionInfo.major < 17) {
        return;
      }
      const { compileVariableCoercers } =
        await import('../../src/backbone/plan/variableCoercers.js');

      const opaqueInstances: Array<{ read: () => string }> = [];
      const Opaque = new GraphQLScalarType({
        name: 'Opaque',
        serialize: value => value,
        parseValue(value) {
          if (typeof value === 'string') {
            const runtime = { read: () => value };
            opaqueInstances.push(runtime);
            return runtime;
          }
          return value;
        },
      });
      const Inner = new GraphQLInputObjectType({
        name: 'Inner',
        fields: () => ({
          leaf: {
            type: Opaque,
            default: { value: 'x' },
          },
        }),
      });
      const Outer = new GraphQLInputObjectType({
        name: 'Outer',
        fields: () => ({
          inner: {
            type: Inner,
            default: { value: {} },
          },
          bag: {
            type: new GraphQLInputObjectType({
              name: 'Bag',
              fields: { n: { type: GraphQLString } },
            }),
            default: { value: { n: 'keep-mutable' } },
          },
        }),
      });
      const Mode = new GraphQLEnumType({
        name: 'Mode',
        values: {
          EXTERNAL: { value: 'internal' },
        },
      });
      // `next` before `mode`: recursive default must still see sibling defaults.
      const NodeInput: GraphQLInputObjectType = new GraphQLInputObjectType({
        name: 'NodeInput',
        fields: () => ({
          next: {
            type: NodeInput,
            default: { value: { next: null } },
          },
          mode: {
            type: Mode,
            default: { value: 'EXTERNAL' },
          },
        }),
      });
      const Query = new GraphQLObjectType({
        name: 'Query',
        fields: {
          ping: {
            type: GraphQLString,
            args: {
              outer: { type: Outer },
              node: { type: NodeInput },
            },
          },
        },
      });
      const schema = new GraphQLSchema({ query: Query, types: [Outer, NodeInput, Opaque, Mode] });
      const operation = parse(/* GraphQL */ `
        query ($outer: Outer, $node: NodeInput) {
          ping
        }
      `).definitions[0] as OperationDefinitionNode;

      const coercers = compileVariableCoercers(schema, operation);
      expect(coercers).toBeDefined();
      // Multi-pass default finalize may coerce `default.value` more than once at
      // plan time; the invariant is omit does not re-enter parseValue.
      const afterCompile = opaqueInstances.length;
      expect(afterCompile).toBeGreaterThanOrEqual(1);
      const firstOuter = coercers!.get('outer')!.coerce({});
      const secondOuter = coercers!.get('outer')!.coerce({});
      expect(firstOuter.ok && secondOuter.ok).toBe(true);
      if (!firstOuter.ok || !secondOuter.ok) {
        return;
      }
      const outer = firstOuter.value as {
        inner: { leaf: { read: () => string } };
        bag: { n: string };
      };
      const outerAgain = secondOuter.value as typeof outer;
      expect(outer.inner.leaf.read()).toBe('x');
      // Defaults are schema constants: omit reuses plan-time values (no clone).
      const planOpaque = opaqueInstances[afterCompile - 1];
      expect(outer.inner.leaf).toBe(planOpaque);
      expect(outerAgain.inner.leaf).toBe(planOpaque);
      expect(opaqueInstances).toHaveLength(afterCompile);
      expect(outer.bag).toEqual({ n: 'keep-mutable' });
      expect(outer.bag).toBe(outerAgain.bag);

      const fromDefault = coercers!.get('node')!.coerce({});
      // Same shape as the recursive field default (`{ next: null }`) — sibling
      // `mode` must still apply when that object is supplied explicitly.
      const explicitNext = coercers!.get('node')!.coerce({ next: { next: null } });
      expect(fromDefault.ok && explicitNext.ok).toBe(true);
      if (!fromDefault.ok || !explicitNext.ok) {
        return;
      }
      const defaulted = fromDefault.value as { mode: string; next: { mode: string; next: null } };
      const explicit = explicitNext.value as typeof defaulted;
      expect(defaulted.mode).toBe('internal');
      expect(defaulted.next).toEqual({ mode: 'internal', next: null });
      expect(explicit).toEqual(defaulted);
    });

    it('reuses schema default object identity on omit (no deep clone)', async () => {
      const { compileVariableCoercers } =
        await import('../../src/backbone/plan/variableCoercers.js');
      const Any = new GraphQLScalarType({
        name: 'Any',
        serialize: value => value,
        parseValue: value => value,
      });
      class RichDate extends Date {
        read() {
          return this.toISOString();
        }
      }
      const planDate = new Date('2020-01-02T00:00:00.000Z');
      const planRich = new RichDate('2020-01-03T00:00:00.000Z');
      const planMap = new Map<string, unknown>([['n', 1]]);
      const planPlain = { flag: true };
      const Holder = new GraphQLInputObjectType({
        name: 'Holder',
        fields: () => ({
          when: { type: Any, defaultValue: planDate },
          bag: { type: Any, defaultValue: planMap },
          rich: { type: Any, defaultValue: planRich },
          plain: { type: Any, defaultValue: planPlain },
        }),
      });
      const Query = new GraphQLObjectType({
        name: 'Query',
        fields: {
          ping: {
            type: GraphQLString,
            args: { holder: { type: Holder } },
          },
        },
      });
      const schema = new GraphQLSchema({ query: Query, types: [Holder, Any] });
      const operation = parse(/* GraphQL */ `
        query ($holder: Holder) {
          ping
        }
      `).definitions[0] as OperationDefinitionNode;
      const coercers = compileVariableCoercers(schema, operation)!;
      const first = coercers.get('holder')!.coerce({});
      const second = coercers.get('holder')!.coerce({});
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) {
        return;
      }
      const a = first.value as {
        when: Date;
        bag: Map<string, unknown>;
        rich: RichDate;
        plain: { flag: boolean };
      };
      const b = second.value as typeof a;
      expect(a.when).toBe(planDate);
      expect(a.bag).toBe(planMap);
      expect(a.rich).toBe(planRich);
      expect(a.rich.read()).toBe(planRich.toISOString());
      expect(a.plain).toBe(planPlain);
      expect(a.when).toBe(b.when);
      expect(a.bag).toBe(b.bag);
    });

    it('finalizes nested cross-type defaults after the type graph is installed', async () => {
      if (versionInfo.major < 17) {
        return;
      }
      const { compileVariableCoercers } =
        await import('../../src/backbone/plan/variableCoercers.js');
      // Circular input types: deferred assignment needs `let`.
      // eslint-disable-next-line prefer-const -- B is filled after A for the cycle
      let B!: GraphQLInputObjectType;
      const A = new GraphQLInputObjectType({
        name: 'A',
        fields: () => ({
          b: { type: B },
          mode: { type: GraphQLString, defaultValue: 'internal' },
        }),
      });
      B = new GraphQLInputObjectType({
        name: 'B',
        fields: () => ({
          a: { type: A, default: { value: { b: null } } },
        }),
      });
      const Query = new GraphQLObjectType({
        name: 'Query',
        fields: {
          ping: {
            type: GraphQLString,
            args: { a: { type: A } },
          },
        },
      });
      const schema = new GraphQLSchema({ query: Query, types: [A, B] });
      const operation = parse(/* GraphQL */ `
        query ($a: A) {
          ping
        }
      `).definitions[0] as OperationDefinitionNode;
      const coercers = compileVariableCoercers(schema, operation)!;
      const omitted = coercers.get('a')!.coerce({ b: {} });
      const explicit = coercers.get('a')!.coerce({ b: { a: { b: null } } });
      expect(omitted.ok && explicit.ok).toBe(true);
      if (!omitted.ok || !explicit.ok) {
        return;
      }
      const fromOmitted = omitted.value as { b: { a: { b: null; mode?: string } }; mode: string };
      const fromExplicit = explicit.value as typeof fromOmitted;
      expect(fromOmitted.b.a.mode).toBe('internal');
      expect(fromExplicit.b.a.mode).toBe('internal');
    });

    it('finalizes indirect cross-type input defaults after sibling deps', async () => {
      if (versionInfo.major < 17) {
        return;
      }
      const { compileVariableCoercers } =
        await import('../../src/backbone/plan/variableCoercers.js');
      // Circular input types: deferred assignment needs `let`.
      // eslint-disable-next-line prefer-const -- BoxInput filled after NodeInput
      let BoxInput!: GraphQLInputObjectType;
      const NodeInput = new GraphQLInputObjectType({
        name: 'NodeInput',
        fields: () => ({
          next: {
            type: NodeInput,
            default: { value: { next: null, box: null } },
          },
          box: {
            type: BoxInput,
            default: { value: { node: { box: null } } },
          },
        }),
      });
      BoxInput = new GraphQLInputObjectType({
        name: 'BoxInput',
        fields: () => ({
          node: { type: NodeInput },
        }),
      });
      const Query = new GraphQLObjectType({
        name: 'Query',
        fields: {
          ping: {
            type: GraphQLString,
            args: { node: { type: NodeInput } },
          },
        },
      });
      const schema = new GraphQLSchema({ query: Query, types: [NodeInput, BoxInput] });
      const operation = parse(/* GraphQL */ `
        query ($node: NodeInput) {
          ping
        }
      `).definitions[0] as OperationDefinitionNode;
      const coercers = compileVariableCoercers(schema, operation)!;
      const omitted = coercers.get('node')!.coerce({});
      const explicit = coercers.get('node')!.coerce({ box: { node: { box: null } } });
      expect(omitted.ok && explicit.ok).toBe(true);
      if (!omitted.ok || !explicit.ok) {
        return;
      }
      const fromDefault = omitted.value as {
        next: unknown;
        box: { node: { next: unknown; box: null } };
      };
      const fromExplicit = explicit.value as typeof fromDefault;
      expect(fromDefault.box.node.next).toEqual({ next: null, box: null });
      expect(fromExplicit.box.node.next).toEqual(fromDefault.box.node.next);
    });

    it('does not forward inherited Object.constructor as a wire value', async () => {
      const { nodeWireValue, shouldForwardRawNodeVariable } =
        await import('../../src/backbone/execute/variables.js');
      const ctx = {
        wireVariableValues: {},
        variableValues: Object.create(null),
      } as any;
      expect(shouldForwardRawNodeVariable(ctx, 'constructor')).toBe(false);
      expect(nodeWireValue(ctx, 'constructor')).toBeUndefined();
      expect(shouldForwardRawNodeVariable(ctx, 'toString')).toBe(false);
      expect(nodeWireValue(ctx, 'toString')).toBeUndefined();

      ctx.wireVariableValues = { constructor: null };
      expect(shouldForwardRawNodeVariable(ctx, 'constructor')).toBe(true);
      expect(nodeWireValue(ctx, 'constructor')).toBeNull();
    });
  });

  describe('post-10171 sticky deferred follow-ups', () => {
    it('matches plan-stamped reuse sources by merge-key identity, not id alone', async () => {
      const { tryReuseFromPlanSources } = await import('../../src/backbone/execute/entityReuse.js');
      const { compileReuseSelection } = await import('../../src/backbone/plan/selection/reuse.js');
      const subschema = {
        name: 'inventory',
        merge: {
          Product: {
            selectionSet: '{ id tenant }',
            fieldName: '_entities',
            key: (obj: { id: string; tenant: string }) => ({
              __typename: 'Product',
              id: obj.id,
              tenant: obj.tenant,
            }),
            argsFromKeys: (keys: readonly unknown[]) => ({ representations: keys }),
          },
        },
      } as any;
      const reuseSelection = compileReuseSelection(parseSelectionSet('{ price }'));
      const parent: {
        __typename: string;
        id: string;
        tenant: string;
        price?: number;
      } = { __typename: 'Product', id: '1', tenant: 'b' };
      const sourceA = { __typename: 'Product', id: '1', tenant: 'a', price: 10 };
      const sourceB = { __typename: 'Product', id: '1', tenant: 'b', price: 20 };
      const ctx = {
        errors: [],
        schema: buildSchema('type Query { ping: String }'),
        reuseProducersById: new Map([['prod', [sourceA, sourceB]]]),
      } as any;

      expect(
        tryReuseFromPlanSources(ctx, parent, ['prod'], reuseSelection, subschema, 'Product'),
      ).toBe(true);
      expect(parent.price).toBe(20);
    });

    it('does not treat raw single-field equality as identity when the key callback differs', async () => {
      const { tryReuseFromPlanSources } = await import('../../src/backbone/execute/entityReuse.js');
      const { compileReuseSelection } = await import('../../src/backbone/plan/selection/reuse.js');
      // selectionSet is `{ sku }` but identity includes variant via key callback.
      const subschema = {
        name: 'inventory',
        merge: {
          Product: {
            selectionSet: '{ sku }',
            fieldName: '_entities',
            key: (obj: { sku: string; variant?: string }) => ({
              __typename: 'Product',
              id: obj.sku,
              variant: obj.variant ?? 'default',
            }),
            argsFromKeys: (keys: readonly unknown[]) => ({ representations: keys }),
          },
        },
      } as any;
      const reuseSelection = compileReuseSelection(parseSelectionSet('{ price }'));
      const parent: {
        __typename: string;
        sku: string;
        variant: string;
        price?: number;
      } = { __typename: 'Product', sku: 'S1', variant: 'b' };
      const wrong = { __typename: 'Product', sku: 'S1', variant: 'a', price: 10 };
      const ctx = {
        errors: [],
        schema: buildSchema('type Query { ping: String }'),
        reuseProducersById: new Map([['prod', [wrong]]]),
      } as any;

      expect(
        tryReuseFromPlanSources(ctx, parent, ['prod'], reuseSelection, subschema, 'Product'),
      ).toBe(false);
      expect(parent.price).toBeUndefined();
    });

    it('declines plan-stamped reuse when multi entryPoints share a raw key namespace', async () => {
      const { tryReuseFromPlanSources } = await import('../../src/backbone/execute/entityReuse.js');
      const { compileReuseSelection } = await import('../../src/backbone/plan/selection/reuse.js');
      const subschema = {
        name: 'products',
        merge: {
          Product: {
            entryPoints: [
              {
                selectionSet: '{ upc }',
                fieldName: 'productsByUpc',
                key: (obj: { upc?: string }) => obj.upc,
                argsFromKeys: (keys: readonly unknown[]) => ({ upcs: keys }),
              },
              {
                selectionSet: '{ sku }',
                fieldName: 'productsBySku',
                key: (obj: { sku?: string }) => obj.sku,
                argsFromKeys: (keys: readonly unknown[]) => ({ skus: keys }),
              },
            ],
          },
        },
      } as any;
      const reuseSelection = compileReuseSelection(parseSelectionSet('{ price }'));
      const parent: { __typename: string; sku: string; price?: number } = {
        __typename: 'Product',
        sku: '1',
      };
      const upcSource = { __typename: 'Product', upc: '1', price: 10 };
      const ctx = {
        errors: [],
        schema: buildSchema('type Query { ping: String }'),
        reuseProducersById: new Map([['prod', [upcSource]]]),
      } as any;

      expect(
        tryReuseFromPlanSources(ctx, parent, ['prod'], reuseSelection, subschema, 'Product'),
      ).toBe(false);
      expect(parent.price).toBeUndefined();
    });

    it('treats rejecting incomplete key callbacks as a reuse miss', async () => {
      const { tryReuseFromPlanSources } = await import('../../src/backbone/execute/entityReuse.js');
      const { compileReuseSelection } = await import('../../src/backbone/plan/selection/reuse.js');
      const subschema = {
        name: 'inventory',
        merge: {
          Product: {
            selectionSet: '{ id region }',
            fieldName: '_entities',
            key: (obj: { id?: string; region?: string }) => {
              if (obj.region == null) {
                throw new Error('incomplete key');
              }
              return { __typename: 'Product', id: obj.id, region: obj.region };
            },
            argsFromKeys: (keys: readonly unknown[]) => ({ representations: keys }),
          },
        },
      } as any;
      const reuseSelection = compileReuseSelection(parseSelectionSet('{ price }'));
      const parent: { __typename: string; id: string; region: string; price?: number } = {
        __typename: 'Product',
        id: '1',
        region: 'eu',
      };
      const incomplete = { __typename: 'Product', id: '1', price: 10 };
      const ctx = {
        errors: [],
        schema: buildSchema('type Query { ping: String }'),
        reuseProducersById: new Map([['prod', [incomplete]]]),
      } as any;
      expect(
        tryReuseFromPlanSources(ctx, parent, ['prod'], reuseSelection, subschema, 'Product'),
      ).toBe(false);
      expect(parent.price).toBeUndefined();
      expect(ctx.errors).toHaveLength(0);
    });

    it('declines classic string selectionSet identity when aliases are present', async () => {
      const { representationKeyParts } = await import('../../src/backbone/execute/entityReuse.js');
      const subschema = {
        name: 'inventory',
        merge: {
          Product: {
            selectionSet: '{ alias: sku }',
          },
        },
      } as any;
      expect(
        representationKeyParts(
          { __typename: 'Product', alias: 'A', sku: 'S1' },
          subschema,
          'Product',
        ),
      ).toBeNull();
    });

    it('uses cacheKeyFn for plan-source representation identity', async () => {
      const { tryReuseFromPlanSources } = await import('../../src/backbone/execute/entityReuse.js');
      const { compileReuseSelection } = await import('../../src/backbone/plan/selection/reuse.js');
      // Composite selection bypasses the single-field prefilter; key returns
      // only id so identity hits the single-scalar cacheKeyFn branch.
      const subschema = {
        name: 'inventory',
        merge: {
          Product: {
            selectionSet: '{ id tenant }',
            fieldName: '_entities',
            key: (obj: { id: string | number; tenant: string }) => ({
              __typename: 'Product',
              id: obj.id,
            }),
            argsFromKeys: (keys: readonly unknown[]) => ({ representations: keys }),
            dataLoaderOptions: {
              cacheKeyFn: (key: { id: string | number }) => `id:${typeof key.id}:${key.id}`,
            },
          },
        },
      } as any;
      const reuseSelection = compileReuseSelection(parseSelectionSet('{ price }'));
      const parent: { __typename: string; id: number; tenant: string; price?: number } = {
        __typename: 'Product',
        id: 1,
        tenant: 'eu',
      };
      const source = { __typename: 'Product', id: '1', tenant: 'eu', price: 10 };
      const ctx = {
        errors: [],
        schema: buildSchema('type Query { ping: String }'),
        reuseProducersById: new Map([['prod', [source]]]),
      } as any;
      expect(
        tryReuseFromPlanSources(ctx, parent, ['prod'], reuseSelection, subschema, 'Product'),
      ).toBe(false);
      expect(parent.price).toBeUndefined();
    });

    it('keeps number vs string key identity without cacheKeyFn', async () => {
      const { tryReuseFromPlanSources } = await import('../../src/backbone/execute/entityReuse.js');
      const { compileReuseSelection } = await import('../../src/backbone/plan/selection/reuse.js');
      // Composite selection forces representationKeyParts (not stamped-field
      // fast path). No cacheKeyFn — identity must still distinguish 1 from "1".
      const subschema = {
        name: 'inventory',
        merge: {
          Product: {
            selectionSet: '{ id tenant }',
            fieldName: '_entities',
            key: (obj: { id: string | number; tenant: string }) => ({
              __typename: 'Product',
              id: obj.id,
            }),
            argsFromKeys: (keys: readonly unknown[]) => ({ representations: keys }),
          },
        },
      } as any;
      const reuseSelection = compileReuseSelection(parseSelectionSet('{ price }'));
      const parent: { __typename: string; id: number; tenant: string; price?: number } = {
        __typename: 'Product',
        id: 1,
        tenant: 'eu',
      };
      const source = { __typename: 'Product', id: '1', tenant: 'eu', price: 10 };
      const ctx = {
        errors: [],
        schema: buildSchema('type Query { ping: String }'),
        reuseProducersById: new Map([['prod', [source]]]),
      } as any;
      expect(
        tryReuseFromPlanSources(ctx, parent, ['prod'], reuseSelection, subschema, 'Product'),
      ).toBe(false);
      expect(parent.price).toBeUndefined();
    });

    it('treats rejecting cacheKeyFn on a producer as a reuse miss', async () => {
      const { tryReuseFromPlanSources } = await import('../../src/backbone/execute/entityReuse.js');
      const { compileReuseSelection } = await import('../../src/backbone/plan/selection/reuse.js');
      const subschema = {
        name: 'inventory',
        merge: {
          Product: {
            selectionSet: '{ id region }',
            fieldName: '_entities',
            key: (obj: { id: string; region?: string | null }) => ({
              __typename: 'Product',
              id: obj.id,
              region: obj.region ?? null,
            }),
            argsFromKeys: (keys: readonly unknown[]) => ({ representations: keys }),
            dataLoaderOptions: {
              cacheKeyFn: (key: { id: string; region: string | null }) => {
                if (key.region == null) {
                  throw new Error('incomplete cache key');
                }
                return `${key.id}:${key.region}`;
              },
            },
          },
        },
      } as any;
      const reuseSelection = compileReuseSelection(parseSelectionSet('{ price }'));
      const parent: { __typename: string; id: string; region: string; price?: number } = {
        __typename: 'Product',
        id: '1',
        region: 'eu',
      };
      const incomplete = { __typename: 'Product', id: '1', region: null, price: 10 };
      const ctx = {
        errors: [],
        schema: buildSchema('type Query { ping: String }'),
        reuseProducersById: new Map([['prod', [incomplete]]]),
      } as any;
      expect(
        tryReuseFromPlanSources(ctx, parent, ['prod'], reuseSelection, subschema, 'Product'),
      ).toBe(false);
      expect(parent.price).toBeUndefined();
      expect(ctx.errors).toHaveLength(0);
    });

    it('declines plan-source reuse when classic selectionSet coexists with args()', async () => {
      const { tryReuseFromPlanSources } = await import('../../src/backbone/execute/entityReuse.js');
      const { compileReuseSelection } = await import('../../src/backbone/plan/selection/reuse.js');
      const subschema = {
        name: 'inventory',
        merge: {
          Product: {
            selectionSet: '{ sku }',
            args: (obj: { sku: string; variant?: string }) => ({
              sku: obj.sku,
              variant: obj.variant,
            }),
          },
        },
      } as any;
      const reuseSelection = compileReuseSelection(parseSelectionSet('{ price }'));
      const parent: { __typename: string; sku: string; variant: string; price?: number } = {
        __typename: 'Product',
        sku: 'S1',
        variant: 'b',
      };
      const source = { __typename: 'Product', sku: 'S1', variant: 'a', price: 10 };
      const ctx = {
        errors: [],
        schema: buildSchema('type Query { ping: String }'),
        reuseProducersById: new Map([['prod', [source]]]),
      } as any;
      expect(
        tryReuseFromPlanSources(ctx, parent, ['prod'], reuseSelection, subschema, 'Product'),
      ).toBe(false);
      expect(parent.price).toBeUndefined();
    });

    it('declines plan-source reuse when classic selectionSet coexists with resolve()', async () => {
      const { tryReuseFromPlanSources } = await import('../../src/backbone/execute/entityReuse.js');
      const { compileReuseSelection } = await import('../../src/backbone/plan/selection/reuse.js');
      const subschema = {
        name: 'inventory',
        merge: {
          Product: {
            selectionSet: '{ sku }',
            resolve: () => {
              throw new Error('custom resolve must own the lookup');
            },
          },
        },
      } as any;
      const reuseSelection = compileReuseSelection(parseSelectionSet('{ price }'));
      const parent: { __typename: string; sku: string; id: string; price?: number } = {
        __typename: 'Product',
        sku: 'S1',
        id: 'b',
      };
      const source = { __typename: 'Product', sku: 'S1', id: 'a', price: 10 };
      const ctx = {
        errors: [],
        schema: buildSchema('type Query { ping: String }'),
        reuseProducersById: new Map([['prod', [source]]]),
      } as any;
      expect(
        tryReuseFromPlanSources(ctx, parent, ['prod'], reuseSelection, subschema, 'Product'),
      ).toBe(false);
      expect(parent.price).toBeUndefined();
    });

    it('compares stamped merge keys, not aliased display values, on the prefilter', async () => {
      const { tryReuseFromPlanSources } = await import('../../src/backbone/execute/entityReuse.js');
      const { compileReuseSelection } = await import('../../src/backbone/plan/selection/reuse.js');
      const { STITCH_KEY_VALUES } = await import('../../src/backbone/stitchKeyAlias.js');
      const subschema = {
        name: 'inventory',
        merge: {
          Product: {
            selectionSet: '{ sku }',
            fieldName: '_entities',
            key: (obj: { sku: string }) => ({ __typename: 'Product', id: obj.sku }),
            argsFromKeys: (keys: readonly unknown[]) => ({ representations: keys }),
          },
        },
      } as any;
      const reuseSelection = compileReuseSelection(parseSelectionSet('{ price }'));
      // Client selected `sku: name` — raw sku is display text; stamped key differs.
      const parent: Record<string, any> = { __typename: 'Product', sku: 'Widget' };
      Object.defineProperty(parent, STITCH_KEY_VALUES, {
        value: { sku: 'SKU-B' },
        enumerable: false,
        configurable: true,
      });
      const wrong: Record<string, any> = {
        __typename: 'Product',
        sku: 'Widget',
        price: 10,
      };
      Object.defineProperty(wrong, STITCH_KEY_VALUES, {
        value: { sku: 'SKU-A' },
        enumerable: false,
        configurable: true,
      });
      const right: Record<string, any> = {
        __typename: 'Product',
        sku: 'Other',
        price: 20,
      };
      Object.defineProperty(right, STITCH_KEY_VALUES, {
        value: { sku: 'SKU-B' },
        enumerable: false,
        configurable: true,
      });
      const ctx = {
        errors: [],
        schema: buildSchema('type Query { ping: String }'),
        reuseProducersById: new Map([['prod', [wrong, right]]]),
      } as any;

      expect(
        tryReuseFromPlanSources(ctx, parent, ['prod'], reuseSelection, subschema, 'Product'),
      ).toBe(true);
      expect(parent.price).toBe(20);
    });

    it('keeps independently gated same-key fields when flattening selections', async () => {
      const { flattenSameTypeSelections } =
        await import('../../src/backbone/plan/selection/setBasics.js');
      const sel = parseSelectionSet(/* GraphQL */ `
        {
          name @include(if: $a)
          ... {
            name @include(if: $b)
          }
        }
      `);
      const flat = flattenSameTypeSelections(sel);
      const names = flat.selections.filter(
        (s): s is FieldNode => s.kind === Kind.FIELD && s.name.value === 'name',
      );
      expect(names.length).toBe(2);
      const gates = names.map(n => n.directives?.map(d => print(d)).join(' ') ?? '');
      expect(gates.some(g => g.includes('$a'))).toBe(true);
      expect(gates.some(g => g.includes('$b'))).toBe(true);
    });

    it('does not elide a Fetch covered only by a gated producer field', async () => {
      const { elideCoveredEntityFetches } =
        await import('../../src/backbone/plan/optimize/elideCoveredEntityFetches.js');
      const subschema = { name: 'S' } as any;
      const draft = {
        kind: 'Parallel' as const,
        nodes: [
          {
            kind: 'Fetch' as const,
            id: 'P',
            subschema,
            entityTypeName: 'Product',
            flattenPaths: [['items']],
            selectionSet: {
              kind: Kind.SELECTION_SET,
              selections: [
                {
                  kind: Kind.FIELD,
                  name: { kind: Kind.NAME, value: 'related' },
                  selectionSet: {
                    kind: Kind.SELECTION_SET,
                    selections: [
                      {
                        kind: Kind.FIELD,
                        name: { kind: Kind.NAME, value: 'score' },
                        directives: [
                          {
                            kind: Kind.DIRECTIVE,
                            name: { kind: Kind.NAME, value: 'include' },
                            arguments: [
                              {
                                kind: Kind.ARGUMENT,
                                name: { kind: Kind.NAME, value: 'if' },
                                value: {
                                  kind: Kind.VARIABLE,
                                  name: { kind: Kind.NAME, value: 'show' },
                                },
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          },
          {
            kind: 'Fetch' as const,
            id: 'F',
            subschema,
            entityTypeName: 'Product',
            dependsOn: ['P'],
            flattenPaths: [['items', 'related']],
            selectionSet: {
              kind: Kind.SELECTION_SET,
              selections: [
                {
                  kind: Kind.FIELD,
                  name: { kind: Kind.NAME, value: 'score' },
                },
              ],
            },
          },
        ],
      };
      const out = elideCoveredEntityFetches(draft as any, {} as any);
      const walk = (n: any, acc: any[] = []): any[] => {
        if (n.kind === 'Fetch' && n.id === 'F') acc.push(n);
        if (n.nodes) for (const c of n.nodes) walk(c, acc);
        if (n.continue) walk(n.continue, acc);
        return acc;
      };
      expect(walk(out).length).toBe(1);
    });

    it('rewrites dependents onto covering producers when eliding a Fetch', async () => {
      const { elideCoveredEntityFetches } =
        await import('../../src/backbone/plan/optimize/elideCoveredEntityFetches.js');
      const subschema = { name: 'S' } as any;
      const draft = {
        kind: 'Parallel' as const,
        nodes: [
          {
            kind: 'Fetch' as const,
            id: 'P',
            subschema,
            entityTypeName: 'Product',
            flattenPaths: [['items']],
            selectionSet: {
              kind: Kind.SELECTION_SET,
              selections: [
                {
                  kind: Kind.FIELD,
                  name: { kind: Kind.NAME, value: 'related' },
                  selectionSet: {
                    kind: Kind.SELECTION_SET,
                    selections: [
                      {
                        kind: Kind.FIELD,
                        name: { kind: Kind.NAME, value: 'score' },
                      },
                      {
                        kind: Kind.FIELD,
                        name: { kind: Kind.NAME, value: 'detail' },
                        selectionSet: {
                          kind: Kind.SELECTION_SET,
                          selections: [
                            {
                              kind: Kind.FIELD,
                              name: { kind: Kind.NAME, value: 'id' },
                            },
                          ],
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
          {
            kind: 'Fetch' as const,
            id: 'F',
            subschema,
            entityTypeName: 'Product',
            dependsOn: ['P'],
            flattenPaths: [['items', 'related']],
            selectionSet: {
              kind: Kind.SELECTION_SET,
              selections: [
                {
                  kind: Kind.FIELD,
                  name: { kind: Kind.NAME, value: 'score' },
                },
              ],
            },
          },
          {
            kind: 'Fetch' as const,
            id: 'G',
            subschema,
            entityTypeName: 'Product',
            dependsOn: ['F'],
            flattenPaths: [['items', 'related', 'detail']],
            selectionSet: {
              kind: Kind.SELECTION_SET,
              selections: [
                {
                  kind: Kind.FIELD,
                  name: { kind: Kind.NAME, value: 'title' },
                },
              ],
            },
          },
        ],
      };
      const out = elideCoveredEntityFetches(draft as any, {} as any);
      const find = (n: any, id: string): any => {
        if (n.id === id) return n;
        if (n.nodes) {
          for (const c of n.nodes) {
            const hit = find(c, id);
            if (hit) return hit;
          }
        }
        return null;
      };
      expect(find(out, 'F')).toBeNull();
      const g = find(out, 'G');
      expect(g).toBeTruthy();
      expect(g.dependsOn).toContain('P');
      expect(g.dependsOn).not.toContain('F');
    });

    describe('entity fetches covered by a root field', () => {
      const carts = {
        name: 'CARTS',
        schema: buildSchema(/* GraphQL */ `
          type Query {
            cart: Cart
            other: Cart
          }
          type Mutation {
            cart: Cart
          }
          type Cart {
            id: ID!
            items: [Item]
            node: Node
          }
          interface Node {
            id: ID!
          }
          type Item implements Node {
            id: ID!
            label(size: Int): String
            quantity: Int
            product: Product
            variant: Variant
          }
          type Bundle implements Node {
            id: ID!
          }
          interface Product {
            id: ID!
          }
          type Book implements Product {
            id: ID!
          }
          type Toy implements Product {
            id: ID!
          }
          type Variant {
            id: ID!
          }
        `),
      } as any;
      const other = { ...carts, name: 'OTHER' };
      const stitchingInfo = {
        mergedTypes: {
          Variant: { selectionSets: new Map([[other, parseSelectionSet('{ sku }')]]) },
        },
      };

      const rootFetch = (selection: string, extra: object = {}) => {
        const rootField = parseSelectionSet(`{ ${selection} }`).selections[0] as FieldNode;
        return {
          kind: 'Fetch',
          id: 'root',
          subschema: carts,
          rootField,
          selectionSet: rootField.selectionSet,
          ...extra,
        };
      };
      const entityFetch = (selection: string, extra: object = {}) => ({
        kind: 'Fetch',
        id: 'entity',
        subschema: carts,
        entityTypeName: 'Item',
        flattenPaths: [['cart', 'items']],
        dependsOn: ['root'],
        selectionSet: parseSelectionSet(selection),
        ...extra,
      });
      const elide = async (nodes: any[], operation = 'query') => {
        const { elideCoveredEntityFetches } =
          await import('../../src/backbone/plan/optimize/elideCoveredEntityFetches.js');
        const out: any = elideCoveredEntityFetches(
          { kind: 'Parallel', nodes } as any,
          { operation: { operation }, fragments: {}, stitchingInfo } as any,
        );
        return out.kind === 'Parallel' ? out.nodes : [out];
      };
      const idsOf = (nodes: any[]) => nodes.map(node => node.id);

      it('drops the fetch and lets its dependents wait on the root fetch', async () => {
        const nodes = await elide([
          rootFetch(
            'cart { items { __typename id variant { __typename id } product { __typename id } } }',
          ),
          // CARTS has no `sku`, so the request never asks for it.
          entityFetch(`{
            variant { __typename id sku }
            product { __typename ... on Book { id } ... on Toy { id } }
          }`),
          entityFetch('{ sku stock }', {
            id: 'dependent',
            subschema: { ...other },
            entityTypeName: 'Variant',
            flattenPaths: [['cart', 'items', 'variant']],
            dependsOn: ['entity'],
          }),
        ]);
        expect(idsOf(nodes)).toEqual(['root', 'dependent']);
        expect(nodes[1].dependsOn).toEqual(['root']);
      });

      it.each([
        [
          'the same alias and arguments',
          'cart { items { a: label(size: 1) } }',
          '{ a: label(size: 1) }',
        ],
        [
          'the same gate',
          'cart { items { quantity @include(if: $a) } }',
          '{ quantity @include(if: $a) }',
        ],
        ['a gated need', 'cart { items { quantity } }', '{ quantity @skip(if: $a) }'],
      ])('drops the fetch when the root has %s', async (_, root, needed) => {
        expect(idsOf(await elide([rootFetch(root), entityFetch(needed)]))).toEqual(['root']);
      });

      it.each([
        ['misses a field', 'cart { items { id } }', '{ id quantity }'],
        [
          'misses a nested field',
          'cart { items { variant { __typename } } }',
          '{ variant { id } }',
        ],
        ['misses __typename', 'cart { items { id } }', '{ __typename id }'],
        ['uses another alias', 'cart { items { a: quantity } }', '{ quantity }'],
        ['aliases another field', 'cart { items { quantity: id } }', '{ quantity }'],
        ['uses other arguments', 'cart { items { label(size: 1) } }', '{ label(size: 2) }'],
        [
          'covers only some possible types',
          'cart { items { product { ... on Book { id } } } }',
          '{ product { ... on Book { id } ... on Toy { id } } }',
        ],
        ['skips the field', 'cart { items { id @skip(if: $a) } }', '{ id }'],
        [
          'includes the field under another variable',
          'cart { items { id @include(if: $a) } }',
          '{ id @include(if: $b) }',
        ],
        ['gates the path', 'cart { items @include(if: $a) { id } }', '{ id }'],
        ['gates a fragment', 'cart { ... @include(if: $a) { items { id } } }', '{ id }'],
        ['has another response key', 'renamed: cart { items { id } }', '{ id }'],
      ])('keeps the fetch when the root %s', async (_, root, needed) => {
        expect(idsOf(await elide([rootFetch(root), entityFetch(needed)]))).toEqual([
          'root',
          'entity',
        ]);
      });

      const root = () => rootFetch('cart { items { __typename id quantity variant { id } } }');

      it('keeps the fetch when the root reaches other types at the path', async () => {
        const fetch = entityFetch('{ id quantity }', { flattenPaths: [['cart', 'node']] });
        const partial = rootFetch('cart { node { id ... on Bundle { __typename } } }');
        const full = rootFetch('cart { node { id ... on Item { quantity } } }');
        expect(idsOf(await elide([partial, fetch]))).toEqual(['root', 'entity']);
        expect(idsOf(await elide([full, fetch]))).toEqual(['root']);
      });

      it.each([
        ['from another subgraph', { subschema: other }],
        ['with context arguments', { contextArguments: [] }],
        ['that writes a resolveTo field', { resolveToWrite: { responseKey: 'x' } }],
        [
          'with an uncovered second path',
          {
            flattenPaths: [
              ['cart', 'items'],
              ['other', 'items'],
            ],
          },
        ],
      ])('keeps a fetch %s', async (_, extra) => {
        expect(idsOf(await elide([root(), entityFetch('{ quantity }', extra)]))).toEqual([
          'root',
          'entity',
        ]);
      });

      it('keeps a fetch for a field computed from its keys', async () => {
        const computed = {
          ...carts,
          merge: { Item: { fields: { quantity: { computed: true } } } },
        };
        expect(
          idsOf(
            await elide([
              rootFetch('cart { items { quantity } }', { subschema: computed }),
              entityFetch('{ quantity }', { subschema: computed }),
            ]),
          ),
        ).toEqual(['root', 'entity']);
      });

      it.each(['mutation', 'subscription'])('keeps the fetch in a %s', async operation => {
        expect(idsOf(await elide([root(), entityFetch('{ quantity }')], operation))).toEqual([
          'root',
          'entity',
        ]);
      });

      it.each([
        [
          'an overlapping root field',
          rootFetch('cart { items { id } }', { id: 'writer', subschema: other }),
        ],
        [
          'a parent entity fetch',
          entityFetch('{ items { id } }', {
            id: 'writer',
            subschema: other,
            entityTypeName: 'Cart',
            flattenPaths: [['cart']],
          }),
        ],
        [
          'a resolveTo write',
          entityFetch('{ id }', {
            id: 'writer',
            flattenPaths: [['cart']],
            resolveToWrite: { responseKey: 'items' },
          }),
        ],
      ])('keeps the fetch when %s can add objects at the path', async (_, writer) => {
        expect(idsOf(await elide([root(), writer, entityFetch('{ quantity }')]))).toEqual([
          'root',
          'writer',
          'entity',
        ]);
      });

      it('keeps the fetch while a nested reader has no other source for its keys', async () => {
        const reader = (dependsOn: string[]) =>
          entityFetch('{ stock }', {
            id: 'reader',
            subschema: other,
            entityTypeName: 'Variant',
            flattenPaths: [['cart', 'items', 'variant']],
            dependsOn,
          });
        const fetch = entityFetch('{ variant { id } }');
        expect(idsOf(await elide([root(), fetch, reader(['entity'])]))).toEqual([
          'root',
          'entity',
          'reader',
        ]);

        const catalog = {
          name: 'CATALOG',
          schema: buildSchema('type Query { v: Variant } type Variant { id: ID! sku: ID }'),
        };
        const keySource = entityFetch('{ sku }', {
          id: 'keys',
          subschema: catalog,
          entityTypeName: 'Variant',
          flattenPaths: [['cart', 'items', 'variant']],
        });
        const nodes = await elide([root(), fetch, keySource, reader(['entity', 'keys'])]);
        expect(idsOf(nodes)).toEqual(['root', 'keys', 'reader']);
        expect(nodes[2].dependsOn).toEqual(['root', 'keys']);
      });

      it('drops a chain of covered fetches together', async () => {
        const nodes = await elide([
          root(),
          entityFetch('{ items { variant { id } } }', {
            id: 'parent',
            entityTypeName: 'Cart',
            flattenPaths: [['cart']],
          }),
          entityFetch('{ variant { id } }', { dependsOn: ['root', 'parent'] }),
          entityFetch('{ id }', {
            id: 'dependent',
            subschema: { ...other, name: 'LATER' },
            dependsOn: ['parent', 'entity'],
          }),
        ]);
        expect(idsOf(nodes)).toEqual(['root', 'dependent']);
        expect(nodes[1].dependsOn).toEqual(['root']);
      });
    });

    it('lean wire keeps first-writer on conflicting shareable-list typenames', async () => {
      const { leanMergeEntityIntoParent } = await import('../../src/backbone/execute/leanWire.js');
      const parent = {
        items: [
          { __typename: 'OnlyA', a: 1 },
          { __typename: 'Common', c: 1 },
        ],
      };
      leanMergeEntityIntoParent(
        parent,
        {
          items: [
            { __typename: 'OnlyB', b: 2 },
            { __typename: 'Common', c: 2 },
          ],
        },
        { name: 'S' } as any,
      );
      expect(parent.items[0]).toMatchObject({ __typename: 'OnlyA', a: 1 });
      expect(parent.items[1]).toMatchObject({ __typename: 'Common', c: 2 });
    });

    it('leanSkipHashRemember skips non-forced hash remember', async () => {
      const { rememberEntityForReuse, createEntityReuseStore } =
        await import('../../src/backbone/execute/entityReuse.js');
      const subschema = {
        name: 'INV',
        merge: {
          Product: {
            selectionSet: '{ upc }',
            fieldName: '_entities',
            key: (p: any) => ({ upc: p.upc }),
          },
        },
      } as any;
      const ctx: any = {
        operation: { operation: 'query' },
        errors: [],
        leanSkipHashRemember: true,
        entityByRepHash: undefined,
        entityReusePlanIndex: new Map([
          ['INV\0Product', { entityNodeCount: 2, topKeys: new Set(['inStock']) }],
        ]),
      };
      rememberEntityForReuse(ctx, subschema, 'Product', {
        __typename: 'Product',
        upc: '1',
        inStock: true,
      });
      expect(ctx.entityByRepHash).toBeUndefined();
      rememberEntityForReuse(
        ctx,
        subschema,
        'Product',
        { __typename: 'Product', upc: '1', inStock: true },
        undefined,
        'entity',
        true,
      );
      // force still seeds when leanSkipHashRemember (prefetch legacy path)
      expect(ctx.entityByRepHash?.size).toBe(1);
      // restore empty for createEntityReuseStore smoke
      ctx.entityByRepHash = createEntityReuseStore();
      expect(ctx.entityByRepHash.size).toBe(0);
    });

    function sharedRootSchemas(
      itemA: () => unknown = () => ({ a: 'from-a' }),
      itemB: () => unknown = () => null,
    ) {
      const schemaA = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Item {
            a: String
          }
          type Query {
            item: Item
          }
        `,
        resolvers: {
          Query: {
            item: itemA,
          },
        },
      });
      const schemaB = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Item {
            b: String
          }
          type Query {
            item: Item
          }
        `,
        resolvers: {
          Query: {
            item: async () => {
              await Promise.resolve();
              return itemB();
            },
          },
        },
      });
      return stitchSchemas({
        subschemas: [{ schema: schemaA }, { schema: schemaB }],
        typeMergingOptions: {
          validationSettings: { validationLevel: ValidationLevel.Off },
        },
      });
    }

    const sharedRootDocument = parse(/* GraphQL */ `
      {
        item {
          a
          b
        }
      }
    `);

    it('shared-root keeps prior non-null when another owner returns null (classic execute)', async () => {
      const result = await execute({
        schema: sharedRootSchemas(),
        document: sharedRootDocument,
      });
      expect(result.errors).toBeUndefined();
      expect(result.data).toEqual({
        item: { a: 'from-a', b: null },
      });
    });

    it('shared-root keeps prior non-null via direct backbone executor (dataflow)', async () => {
      // Concurrent same-key roots compile as dataflow (not lean syncTopo).
      const { buildQueryPlan, getBackboneExecutorBySchema } =
        await import('../../src/backbone/index.js');
      const schema = sharedRootSchemas();
      const plan = buildQueryPlan(
        schema,
        sharedRootDocument.definitions[0] as OperationDefinitionNode,
        {},
      );
      expect(plan.plan?.mode).toBe('dataflow');
      const executor = getBackboneExecutorBySchema(schema);
      const result = (await executor({
        document: sharedRootDocument,
        variables: {},
        context: {},
      })) as { data?: unknown; errors?: unknown };
      expect(result.errors).toBeUndefined();
      expect(result.data).toEqual({
        item: { a: 'from-a', b: null },
      });
    });

    const returnsNull = () => null;
    const throwsError = () => {
      throw new Error('item failed');
    };

    it.each([
      {
        name: 'both owners return null',
        itemA: returnsNull,
        itemB: returnsNull,
        source: '{ item { a b } }',
        data: { item: null },
      },
      {
        name: 'both owners return null for an aliased field',
        itemA: returnsNull,
        itemB: returnsNull,
        source: '{ renamed: item { a b } }',
        data: { renamed: null },
      },
      {
        name: 'the first owner fails and the second returns null',
        itemA: throwsError,
        itemB: returnsNull,
        source: '{ item { a b } }',
        data: { item: null },
        errorPaths: [['item']],
      },
      {
        name: 'the first owner returns null and the second fails',
        itemA: returnsNull,
        itemB: throwsError,
        source: '{ item { a b } }',
        data: { item: null },
        errorPaths: [['item']],
      },
      {
        name: 'the first owner returns null and the second returns data',
        itemA: returnsNull,
        itemB: () => ({ b: 'from-b' }),
        source: '{ item { a b } }',
        data: { item: { a: null, b: 'from-b' } },
      },
    ])(
      'shared-root sets the only root field when $name',
      async ({ itemA, itemB, source, data, errorPaths = [] }) => {
        const { getBackboneExecutorBySchema } = await import('../../src/backbone/index.js');
        const result = (await getBackboneExecutorBySchema(sharedRootSchemas(itemA, itemB))({
          document: parse(source),
          variables: {},
          context: {},
        })) as { data?: unknown; errors?: Array<{ path?: unknown }> };
        expect(result.data).toEqual(data);
        expect((result.errors ?? []).map(error => error.path)).toEqual(errorPaths);
      },
    );

    it('leanWire root assign preserves non-null and uses own-property writes', () => {
      // Mirrors leanSchedule runRootFetch assign + setOwnDataField (not reachable
      // for concurrent same-key roots, which stay on dataflow).
      const data: Record<string, any> = {};
      const assign = (responseKey: string, v: unknown) => {
        const existing = Object.prototype.hasOwnProperty.call(data, responseKey)
          ? data[responseKey]
          : undefined;
        if (existing != null && v != null) {
          Object.assign(data, { [responseKey]: { ...existing, ...(v as object) } });
        } else if (v !== undefined && !(existing != null && v == null)) {
          Object.defineProperty(data, responseKey, {
            value: v,
            writable: true,
            enumerable: true,
            configurable: true,
          });
        }
      };
      assign('item', { a: 'from-a' });
      assign('item', null); // must not wipe
      expect(data.item).toEqual({ a: 'from-a' });
      assign('__proto__', { id: 'p1' });
      expect(Object.getPrototypeOf(data)).toBe(Object.prototype);
      expect(Object.prototype.hasOwnProperty.call(data, '__proto__')).toBe(true);
      expect(Object.getOwnPropertyDescriptor(data, '__proto__')?.value).toEqual({ id: 'p1' });
      assign('id', null);
      expect(Object.prototype.hasOwnProperty.call(data, 'id')).toBe(true);
      expect(data.id).toBeNull();
    });

    it('applies valuesFromResults once across mixed batch aliases', async () => {
      const { createDefaultExecutor } = await import('@graphql-tools/delegate');
      const { makeExecutableSchema } = await import('@graphql-tools/schema');
      const { getBackboneExecutorBySchema } = await import('../../src/backbone/index.js');
      let calls = 0;
      const reverseResults = (results: unknown[]) => {
        calls += 1;
        return [...results].reverse();
      };
      const entities = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          scalar _Any
          type User {
            id: ID!
            email: String
          }
          type Product {
            upc: ID!
            name: String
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
                    ? { __typename: 'User', id: rep.id, email: `${rep.id}@batch.com` }
                    : { __typename: 'Product', upc: rep.upc, name: `p-${rep.upc}` },
                ),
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
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: entities,
            executor: createDefaultExecutor(entities),
            batch: true,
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
      });
      const result = await graphql({
        schema,
        source: /* GraphQL */ `
          query ($on: Boolean!) {
            users {
              id
              email @include(if: $on)
            }
            products {
              upc
              name @include(if: $on)
            }
          }
        `,
        variableValues: { on: true },
      });
      expect(result.errors).toBeUndefined();
      expect(result.data).toEqual({
        users: [
          { id: 'u1', email: 'u1@batch.com' },
          { id: 'u2', email: 'u2@batch.com' },
        ],
        products: [
          { upc: 'a', name: 'p-a' },
          { upc: 'b', name: 'p-b' },
        ],
      });
      expect(calls).toBe(1);
    });

    it('retries merged roots with only the variables that root uses', async () => {
      const { createDefaultExecutor } = await import('@graphql-tools/delegate');
      const { makeExecutableSchema } = await import('@graphql-tools/schema');
      const remote = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            good(id: ID!): String
            broken(id: ID!): String
          }
        `,
        resolvers: {
          Query: {
            good: (_: unknown, { id }: { id: string }) => `good-${id}`,
            broken: (_: unknown, { id }: { id: string }) => `broken-${id}`,
          },
        },
      });
      const document = parse(/* GraphQL */ `
        query ($a: ID!, $b: ID!) {
          good(id: $a)
          broken(id: $b)
        }
      `);
      const { buildQueryPlan, collectExecutableNodes } =
        await import('../../src/backbone/index.js');
      const { planTree } = await import('../backbone/planTree.js');
      for (const batch of [false, true]) {
        const docs: string[] = [];
        const inner = createDefaultExecutor(remote);
        const schema = stitchSchemas({
          subschemas: [
            {
              schema: remote,
              batch,
              executor: request => {
                const printed =
                  typeof request.document === 'string' ? request.document : print(request.document);
                docs.push(printed);
                const fields = new Set(printed.match(/\b(good|broken)\b/g) ?? []);
                if (fields.has('good') && fields.has('broken')) {
                  return {
                    data: null,
                    errors: [new GraphQLError('combined rejected')],
                  };
                }
                if (fields.has('broken')) {
                  return {
                    data: null,
                    errors: [new GraphQLError('broken rejected')],
                  };
                }
                return inner(request);
              },
            },
          ],
        });
        const plan = buildQueryPlan(schema, document.definitions[0] as OperationDefinitionNode, {});
        const nodes: Array<{ rootFields?: unknown[] }> = [];
        collectExecutableNodes(planTree(plan), nodes as any, {});
        expect(nodes.some(node => (node.rootFields?.length ?? 0) > 1)).toBe(true);
        const result = await graphql({
          schema,
          source: print(document),
          variableValues: { a: '1', b: '2' },
        });
        const retryDocs = docs.slice(1);
        expect(retryDocs).toHaveLength(2);
        expect(
          retryDocs.some(doc => /\$a\b/.test(doc) && !/\$b\b/.test(doc) && /\bgood\b/.test(doc)),
        ).toBe(true);
        expect(
          retryDocs.some(doc => /\$b\b/.test(doc) && !/\$a\b/.test(doc) && /\bbroken\b/.test(doc)),
        ).toBe(true);
        expect(result.data?.good).toBe('good-1');
        expect(
          result.errors?.some(error =>
            /Variable "\$a" is never used|Variable "\$b" is never used/.test(error.message),
          ),
        ).toBe(false);
      }
    });

    it('retries each merged root when the combined executor throws', async () => {
      const { createDefaultExecutor } = await import('@graphql-tools/delegate');
      const { makeExecutableSchema } = await import('@graphql-tools/schema');
      const { parse: parseDoc, print } = await import('graphql');
      const { getBackboneExecutorBySchema } = await import('../../src/backbone/index.js');
      const remote = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            alpha: String
            beta: String
          }
        `,
        resolvers: {
          Query: {
            alpha: () => 'A',
            beta: () => 'B',
          },
        },
      });
      const inner = createDefaultExecutor(remote);
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: remote,
            executor: request => {
              const printed =
                typeof request.document === 'string' ? request.document : print(request.document);
              const fields = printed.match(/\b(alpha|beta)\b/g) ?? [];
              if (new Set(fields).size > 1) {
                throw new Error('combined document rejected');
              }
              return inner(request);
            },
          },
        ],
      });
      const result = await graphql({
        schema,
        source: /* GraphQL */ `
          {
            alpha
            beta
          }
        `,
      });
      expect(result.errors).toBeUndefined();
      expect(result.data).toEqual({ alpha: 'A', beta: 'B' });
    });

    it('expands a merged shared-root failure onto the payload leaf', async () => {
      const { makeExecutableSchema } = await import('@graphql-tools/schema');
      const failureSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type User {
            id: ID!
            fail: Boolean
          }
          type Query {
            userById(id: ID!): User
            ping: String
          }
        `,
        resolvers: {
          Query: {
            userById: () => {
              throw new Error('failure message');
            },
            ping: () => 'pong',
          },
        },
      });
      const healthySchema = makeExecutableSchema({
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
          {
            schema: failureSchema,
            merge: {
              User: {
                fieldName: 'userById',
                selectionSet: '{ id }',
                args: (originalResult: { id: string }) => ({ id: originalResult.id }),
              },
            },
            batch: true,
          },
          {
            schema: healthySchema,
            merge: {
              User: {
                fieldName: 'userById',
                selectionSet: '{ id }',
                args: (originalResult: { id: string }) => ({ id: originalResult.id }),
              },
            },
            batch: true,
          },
        ],
      });
      const result = await graphql({
        schema,
        source: /* GraphQL */ `
          {
            ping
            userById(id: 5) {
              id
              email
              fail
            }
          }
        `,
      });
      expect(result.data).toMatchObject({
        ping: 'pong',
        userById: { id: '5', email: 'healthy@example.com', fail: null },
      });
      expect(result.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: 'failure message',
            path: ['userById', 'fail'],
          }),
        ]),
      );
    });

    it('keeps both gated nested fields after alias restore', async () => {
      const { buildBatchedMergeDocument, restoreMergeFieldAliases } =
        await import('../../src/backbone/mergeEntry.js');
      const schema = buildSchema(/* GraphQL */ `
        scalar _Any
        type InfoA {
          x: String
          y: String
        }
        type InfoB {
          x: String
          y: String
        }
        type EntityA {
          id: ID!
          info: InfoA!
        }
        type EntityB {
          id: ID!
          info: InfoB
        }
        union _Entity = EntityA | EntityB
        type Query {
          _entities(representations: [_Any!]!): [_Entity]!
        }
      `);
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
            selectionSet: parseSelectionSet(
              '{ info @include(if: $a) { x } info @include(if: $b) { y } }',
            ),
          },
          {
            entityTypeName: 'EntityB',
            selectionSet: parseSelectionSet('{ info { x y } }'),
          },
        ],
      );
      expect(built).not.toBeNull();
      const restore = built!.fieldAliasRestores?.[0];
      expect(restore).toBeDefined();
      const payload: Record<string, unknown> = {};
      const selection = (built!.document.definitions[0] as OperationDefinitionNode).selectionSet
        .selections[0] as FieldNode;
      const fragment = selection.selectionSet!.selections.find(
        sel => sel.kind === Kind.INLINE_FRAGMENT && sel.typeCondition?.name.value === 'EntityA',
      );
      expect(fragment?.kind).toBe(Kind.INLINE_FRAGMENT);
      if (fragment?.kind === Kind.INLINE_FRAGMENT) {
        for (const sel of fragment.selectionSet.selections) {
          if (sel.kind !== Kind.FIELD) continue;
          const response = sel.alias?.value ?? sel.name.value;
          const nested: Record<string, unknown> = {};
          for (const child of sel.selectionSet?.selections ?? []) {
            if (child.kind !== Kind.FIELD) continue;
            nested[child.alias?.value ?? child.name.value] = child.name.value === 'x' ? 'X' : 'Y';
          }
          payload[response] = nested;
        }
      }
      restoreMergeFieldAliases(payload, restore);
      expect(payload.info).toEqual({ x: 'X', y: 'Y' });
    });

    it('keeps both gated nested list fields after alias restore', async () => {
      const { buildBatchedMergeDocument, restoreMergeFieldAliases } =
        await import('../../src/backbone/mergeEntry.js');
      const schema = buildSchema(/* GraphQL */ `
        scalar _Any
        type InfoA {
          x: String
          y: String
        }
        type InfoB {
          x: String
          y: String
        }
        type EntityA {
          id: ID!
          info: [InfoA!]!
        }
        type EntityB {
          id: ID!
          info: InfoB
        }
        union _Entity = EntityA | EntityB
        type Query {
          _entities(representations: [_Any!]!): [_Entity]!
        }
      `);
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
            selectionSet: parseSelectionSet(
              '{ info @include(if: $a) { x } info @include(if: $b) { y } }',
            ),
          },
          {
            entityTypeName: 'EntityB',
            selectionSet: parseSelectionSet('{ info { x y } }'),
          },
        ],
      );
      expect(built).not.toBeNull();
      const restore = built!.fieldAliasRestores?.[0];
      expect(restore).toBeDefined();
      const payload: Record<string, unknown> = {};
      const selection = (built!.document.definitions[0] as OperationDefinitionNode).selectionSet
        .selections[0] as FieldNode;
      const fragment = selection.selectionSet!.selections.find(
        sel => sel.kind === Kind.INLINE_FRAGMENT && sel.typeCondition?.name.value === 'EntityA',
      );
      expect(fragment?.kind).toBe(Kind.INLINE_FRAGMENT);
      if (fragment?.kind === Kind.INLINE_FRAGMENT) {
        for (const sel of fragment.selectionSet.selections) {
          if (sel.kind !== Kind.FIELD) continue;
          const response = sel.alias?.value ?? sel.name.value;
          const nested: Record<string, unknown> = {};
          for (const child of sel.selectionSet?.selections ?? []) {
            if (child.kind !== Kind.FIELD) continue;
            nested[child.alias?.value ?? child.name.value] = child.name.value === 'x' ? 'X' : 'Y';
          }
          payload[response] = [nested];
        }
      }
      restoreMergeFieldAliases(payload, restore);
      expect(payload.info).toEqual([{ x: 'X', y: 'Y' }]);
    });

    it('keeps a toString error path when no rename exists', async () => {
      const { restoreMergeFieldErrorPath } = await import('../../src/backbone/mergeEntry.js');
      expect(restoreMergeFieldErrorPath(['toString'], { renames: { a0_name: 'name' } })).toEqual([
        'toString',
      ]);
      expect(
        restoreMergeFieldErrorPath(['toString', 'id'], {
          fields: { name: { renames: { a0_id: 'id' } } },
        }),
      ).toEqual(['toString', 'id']);
    });

    it('keeps the resolveTo parent-argument wait after key-dep pruning', async () => {
      const { RESOLVE_TO_DIRECTIVE_SDL } = await import('@graphql-mesh/json-selection');
      const { createDefaultExecutor } = await import('@graphql-tools/delegate');
      const { makeExecutableSchema } = await import('@graphql-tools/schema');
      const { buildQueryPlan, collectExecutableNodes } =
        await import('../../src/backbone/index.js');
      const { planTree } = await import('../backbone/planTree.js');
      const books = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Book {
            id: ID!
          }
          type Query {
            book(id: ID!): Book
          }
        `,
        resolvers: { Query: { book: () => ({ id: 'b1' }) } },
      });
      const details = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Book {
            id: ID!
            authorId: ID!
          }
          type Query {
            bookById(id: ID!): Book
          }
        `,
        resolvers: {
          Query: {
            bookById: (_: unknown, { id }: { id: string }) => ({ id, authorId: 'a9' }),
          },
        },
      });
      const authors = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Author {
            id: ID!
            name: String
          }
          type Query {
            author(id: ID!): Author
          }
        `,
        resolvers: {
          Query: { author: (_: unknown, { id }: { id: string }) => ({ id, name: id }) },
        },
      });
      const schema = stitchSchemas({
        subschemas: [
          { name: 'Books', schema: books, executor: createDefaultExecutor(books) },
          {
            name: 'Details',
            schema: details,
            executor: createDefaultExecutor(details),
            merge: {
              Book: {
                selectionSet: '{ id }',
                fieldName: 'bookById',
                args: (original: { id: string }) => ({ id: original.id }),
              },
            },
          },
          { name: 'Authors', schema: authors, executor: createDefaultExecutor(authors) },
        ],
        typeDefs: /* GraphQL */ `
          ${RESOLVE_TO_DIRECTIVE_SDL}
          extend type Book {
            author: Author
              @resolveTo(
                sourceName: "Authors"
                sourceTypeName: "Query"
                sourceFieldName: "author"
                sourceArgs: { id: "{$this.authorId}" }
              )
          }
        `,
      });
      const document = parse(/* GraphQL */ `
        {
          book(id: "b1") {
            id
            authorId
            author {
              id
              name
            }
          }
        }
      `);
      const plan = buildQueryPlan(schema, document.definitions[0] as OperationDefinitionNode, {});
      const nodes: Array<{
        kind: string;
        id?: string;
        resolveToWrite?: { responseKey?: string };
        dependsOn?: string[];
        selectionSet?: unknown;
        rootField?: { name?: { value?: string } };
      }> = [];
      collectExecutableNodes(planTree(plan), nodes as any, {});
      const write = nodes.find(node => node.resolveToWrite?.responseKey === 'author');
      const root = nodes.find(node => node.rootField?.name?.value === 'book');
      expect(JSON.stringify(root?.selectionSet ?? {})).not.toContain('authorId');
      const provider = nodes.find(
        node =>
          node.id != null &&
          node.id !== root?.id &&
          JSON.stringify(node.selectionSet ?? {}).includes('authorId'),
      );
      expect(provider?.id).toBeDefined();
      expect(write?.dependsOn).toContain(provider!.id);
    });

    it('stamps typename injects when only a later merged root owns __typename', async () => {
      const { makeExecutableSchema } = await import('@graphql-tools/schema');
      const { buildQueryPlan, collectExecutableNodes } =
        await import('../../src/backbone/index.js');
      const { planTree } = await import('../backbone/planTree.js');
      const remote = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          interface Node {
            id: ID!
          }
          type Product implements Node {
            id: ID!
            name: String
          }
          type Query {
            shop: Product
            node: Node
          }
        `,
        resolvers: {
          Query: {
            shop: () => ({ id: '1', name: 'hat' }),
            node: () => ({ id: '1', name: 'hat' }),
          },
          Node: {
            __resolveType: () => 'Product',
          },
        },
      });
      const schema = stitchSchemas({ subschemas: [{ schema: remote }] });
      const document = parse(/* GraphQL */ `
        {
          shop {
            name
          }
          node {
            ... on Product {
              __typename
              name
            }
          }
        }
      `);
      const plan = buildQueryPlan(schema, document.definitions[0] as OperationDefinitionNode, {});
      const nodes: Array<{
        kind: string;
        rootFields?: unknown[];
        rootFieldTypenameInjects?: Array<unknown>;
      }> = [];
      collectExecutableNodes(planTree(plan), nodes as any, {});
      const merged = nodes.find(node => (node.rootFields?.length ?? 0) > 1);
      expect(merged).toBeDefined();
      expect(merged!.rootFieldTypenameInjects?.some(injects => injects != null)).toBe(true);
    });

    it('stamped merge keys win over aliased response fields for entity key()', async () => {
      const { stampStitchKeysFromSelection } =
        await import('../../src/backbone/execute/stitchKeySelection.js');
      const { parentWithStitchKeysAsFields, STITCH_KEY_VALUES } =
        await import('../../src/backbone/stitchKeyAlias.js');
      // Client `upc: name` plus planner inject `__stitch_key_upc_0: upc`.
      const parent: Record<string, any> = {
        __typename: 'Product',
        upc: 'Table',
        __stitch_key_upc_0: '1',
      };
      stampStitchKeysFromSelection(parent, [
        {
          responseKey: '__stitch_key_upc_0',
          fieldName: 'upc',
          inject: true,
        },
      ]);
      expect((parent as any)[STITCH_KEY_VALUES]).toEqual({ upc: '1' });
      const keyed = parentWithStitchKeysAsFields(parent);
      expect(keyed.upc).toBe('1');
      expect(parent.upc).toBe('Table');
      const key = ((obj: { upc: string }) => obj.upc)(keyed as { upc: string });
      expect(key).toBe('1');
    });
  });

  describe('deferred runtime follow-ups', () => {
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

    describe('merged root that shares a response key with another subgraph', () => {
      const typeDefs = /* GraphQL */ `
        type Profile {
          email: String
        }
        type User {
          id: ID!
          email: String
          nick: String
          profile: Profile
        }
      `;
      const fail = () => {
        throw new Error('accounts failed');
      };

      async function run(
        accountsOnlyField: string,
        accountsQuery: Record<string, () => unknown>,
        profilesQuery: Record<string, () => unknown>,
        source: string,
        scalars: Record<string, GraphQLScalarType> = {},
      ) {
        const scalarDefs = Object.keys(scalars).map(name => `scalar ${name}`);
        const build = (extraField: string, Query: Record<string, () => unknown>) =>
          makeExecutableSchema({
            typeDefs: [
              ...scalarDefs,
              typeDefs,
              `type Query { ${extraField} userById: User users: [User] }`,
            ],
            resolvers: { ...scalars, Query },
          });
        const accounts = build(accountsOnlyField, accountsQuery);
        const profiles = build('', profilesQuery);
        const schema = stitchSchemas({
          subschemas: [
            { name: 'Accounts', schema: accounts, executor: createDefaultExecutor(accounts) },
            { name: 'Profiles', schema: profiles, executor: createDefaultExecutor(profiles) },
          ],
          resolvers: scalars,
          typeMergingOptions: { validationSettings: { validationLevel: ValidationLevel.Off } },
        });
        const result = (await getBackboneExecutorBySchema(schema)({
          document: parse(source),
          variables: {},
          context: {},
        })) as { data?: unknown; errors?: GraphQLError[] };
        return {
          // Wire output: a list slot that only one subgraph fills can be undefined in memory.
          data: JSON.parse(JSON.stringify(result.data)),
          errorPaths: (result.errors ?? []).map(error => error.path),
        };
      }

      it('does not serialize a subgraph scalar root a second time', async () => {
        const millis = 1700000000000;
        const EpochMillis = new GraphQLScalarType({
          name: 'EpochMillis',
          serialize(value) {
            if (typeof value !== 'number') {
              throw new TypeError('EpochMillis.serialize expects number');
            }
            return new Date(value).toISOString();
          },
        });
        const result = await run(
          'now: EpochMillis',
          { now: () => millis, userById: () => ({ id: '5' }) },
          { userById: () => ({ id: '5', email: 'e' }) },
          '{ now userById { id email } }',
          { EpochMillis },
        );
        expect(result).toEqual({
          data: { now: new Date(millis).toISOString(), userById: { id: '5', email: 'e' } },
          errorPaths: [],
        });
      });

      it('keeps explicit nulls that no writer replaces', async () => {
        const result = await run(
          'ping: String',
          { ping: () => null, userById: () => null },
          { userById: () => null },
          '{ ping userById { id } }',
        );
        expect(result).toEqual({ data: { ping: null, userById: null }, errorPaths: [] });
      });

      it.each([
        {
          name: 'keeps the error of an unrecovered nested field',
          accounts: { userById: () => ({ id: '5', profile: { email: fail } }) },
          profiles: { userById: () => ({ id: '5', profile: { email: null } }) },
          selection: 'userById { id profile { email } }',
          data: { userById: { id: '5', profile: { email: null } } },
          errorPaths: [['userById', 'profile', 'email']],
        },
        {
          name: 'keeps the error of an unrecovered list item field',
          accounts: { users: () => [{ id: '1', email: fail }] },
          profiles: { users: () => [{ id: '1', email: null }] },
          selection: 'users { id email }',
          data: { users: [{ id: '1', email: null }] },
          errorPaths: [['users', 0, 'email']],
        },
        {
          name: 'keeps the error of a list item the other subgraph does not return',
          accounts: { users: () => [{ id: '1' }, new Error('accounts failed')] },
          profiles: { users: () => [{ id: '1' }] },
          selection: 'users { id }',
          data: { users: [{ id: '1' }, null] },
          errorPaths: [['users', 1]],
        },
        {
          name: 'drops the error of a recovered field next to an unrelated null',
          accounts: { userById: () => ({ id: '5', email: fail, nick: null }) },
          profiles: { userById: () => ({ id: '5', email: 'e', nick: null }) },
          selection: 'userById { id email nick }',
          data: { userById: { id: '5', email: 'e', nick: null } },
          errorPaths: [],
        },
        {
          name: 'drops the error of a recovered list root',
          accounts: { users: fail },
          profiles: { users: () => [{ id: '1', email: 'e' }] },
          selection: 'users { id email }',
          data: { users: [{ id: '1', email: 'e' }] },
          errorPaths: [],
        },
      ])('$name', async ({ accounts, profiles, selection, data, errorPaths }) => {
        const result = await run(
          'ping: String',
          { ping: () => 'pong', ...accounts },
          profiles,
          `{ ping ${selection} }`,
        );
        expect(result).toEqual({ data: { ping: 'pong', ...data }, errorPaths });
      });

      describe('when each subgraph owns different fields', () => {
        type Resolvers = Record<string, unknown>;
        const byIds = (user: (id: string) => object) => ({
          _users: (_root: unknown, { ids }: { ids: string[] }) => ids.map(user),
        });

        async function runSplit(
          source: string,
          options: {
            accounts: Resolvers;
            profiles: Resolvers;
            slow?: string;
            /** Lets the gateway look users up in Accounts by id. */
            mergeAccounts?: boolean;
            /** Lets Profiles resolve `User.email` too. */
            shareEmail?: boolean;
          },
        ) {
          const requests: string[] = [];
          const lookup = 'type Query { _users(ids: [ID!]!): [User] }';
          const roots = 'extend type Query { userById: User users: [User] }';
          const build = (name: string, typeDefs: string[], Query: Resolvers, merged: boolean) => {
            const schema = makeExecutableSchema({
              typeDefs: [lookup, ...typeDefs],
              resolvers: { Query },
            });
            const execute = createDefaultExecutor(schema);
            return {
              name,
              schema,
              executor: async (request: ExecutionRequest) => {
                const query = print(request.document).replace(/\s+/g, ' ');
                requests.push(`${name} ${JSON.stringify(request.variables ?? {})} ${query}`);
                if (name === options.slow) {
                  await new Promise(resolve => setTimeout(resolve, 10));
                }
                return execute(request);
              },
              ...(merged && {
                merge: {
                  User: {
                    selectionSet: '{ id }',
                    fieldName: '_users',
                    key: ({ id }: { id: string }) => id,
                    argsFromKeys: (ids: readonly string[]) => ({ ids }),
                  },
                },
              }),
            };
          };
          const schema = stitchSchemas({
            subschemas: [
              build(
                'Accounts',
                [
                  roots,
                  'extend type Query { ping: String }',
                  'type Profile { email: String }',
                  'type User { id: ID! email: String profile: Profile friends: [User] }',
                ],
                {
                  ping: () => 'pong',
                  ...byIds(id => ({ id, email: 'fetched' })),
                  ...options.accounts,
                },
                options.mergeAccounts === true,
              ),
              build(
                'Profiles',
                [
                  roots,
                  'type Profile { nick: String }',
                  `type User {
                    id: ID!
                    nick: String
                    profile: Profile
                    friends: [User]
                    ${options.shareEmail ? 'email: String' : ''}
                  }`,
                ],
                options.profiles,
                false,
              ),
              build(
                'Reviews',
                ['type User { id: ID! bio: String bestFriend: User }'],
                byIds(id => ({ id, bio: `bio-${id}`, bestFriend: { id } })),
                true,
              ),
            ],
            typeMergingOptions: { validationSettings: { validationLevel: ValidationLevel.Off } },
          });
          const result = (await getBackboneExecutorBySchema(schema)({
            document: parse(source),
            variables: {},
            context: {},
          })) as { data?: unknown; errors?: GraphQLError[] };
          return {
            data: JSON.parse(JSON.stringify(result.data)),
            errorPaths: (result.errors ?? []).map(error => error.path),
            requests,
          };
        }

        const user = {
          accounts: {
            userById: () => ({ id: '5', email: 'a@x', friends: [{ id: '7', email: 'f@x' }] }),
          },
          profiles: {
            userById: () => ({ id: '5', nick: 'n', friends: [{ id: '7', nick: 'fn' }] }),
          },
        };

        it.each([
          { name: 'overlapping roots', ping: 'ping', slow: 'Accounts' },
          { name: 'overlapping roots', ping: 'ping', slow: 'Profiles' },
          { name: 'a single shared root', ping: '', slow: 'Accounts' },
          { name: 'a single shared root', ping: '', slow: 'Profiles' },
        ])(
          'looks up by the merge key when an alias hides it on $name ($slow is slow)',
          async ({ ping, slow }) => {
            const { data, errorPaths, requests } = await runSplit(
              `{ ${ping} userById { id: email nick bio friends { id: email nick bio } } }`,
              { ...user, slow },
            );
            expect(data.userById).toEqual({
              id: 'a@x',
              nick: 'n',
              bio: 'bio-5',
              friends: [{ id: 'f@x', nick: 'fn', bio: 'bio-7' }],
            });
            expect(errorPaths).toEqual([]);
            expect(requests.filter(request => request.includes('@x'))).toEqual([]);
          },
        );

        it('looks up by the merge key when an alias hides it on a root with one owner', async () => {
          const { data } = await runSplit('{ userById { id: email bio } }', user);
          expect(data).toEqual({ userById: { id: 'a@x', bio: 'bio-5' } });
        });

        it.each([
          {
            name: 'keeps the error of a list whose items lack the failed fields',
            accounts: { users: fail },
            profiles: { users: () => [{ id: '1', nick: 'n' }] },
            selection: 'users { id email nick }',
            data: { users: [{ id: '1', email: null, nick: 'n' }] },
            errorPaths: [['users']],
          },
          {
            name: 'drops the error of a list whose items are complete',
            accounts: { users: fail },
            profiles: { users: () => [{ id: '1', nick: 'n' }] },
            selection: 'users { id nick email @skip(if: true) }',
            data: { users: [{ id: '1', nick: 'n' }] },
            errorPaths: [],
          },
          {
            name: 'keeps the root error when a nested object lacks the failed fields',
            accounts: { userById: fail },
            profiles: { userById: () => ({ id: '5', profile: { nick: 'n' } }) },
            selection: 'userById { id profile { email nick } }',
            data: { userById: { id: '5', profile: { email: null, nick: 'n' } } },
            errorPaths: [['userById']],
          },
          {
            name: 'keeps the error of an object the other subgraph fills only in part',
            accounts: { userById: () => ({ id: '5', profile: fail }) },
            profiles: { userById: () => ({ id: '5', profile: { nick: 'n' } }) },
            selection: 'userById { id profile { email nick } }',
            data: { userById: { id: '5', profile: { email: null, nick: 'n' } } },
            errorPaths: [['userById', 'profile']],
          },
          {
            name: 'keeps the root error when the failed fields are inside a fragment',
            accounts: { userById: fail },
            profiles: { userById: () => ({ id: '5', nick: 'n' }) },
            selection: 'userById { nick ... on User { email } }',
            data: { userById: { nick: 'n', email: null } },
            errorPaths: [['userById']],
          },
          {
            name: 'drops the error of a skipped field when the failed subgraph has merge keys',
            accounts: { userById: fail },
            profiles: { userById: () => ({ id: '5', nick: 'n' }) },
            mergeAccounts: true,
            selection: 'userById { id nick email @skip(if: true) }',
            data: { userById: { id: '5', nick: 'n' } },
            errorPaths: [],
          },
          {
            name: 'keeps the merged object when a later lookup returns null for it',
            accounts: { userById: fail },
            profiles: { userById: () => ({ id: '5', profile: { nick: 'n' } }) },
            mergeAccounts: true,
            selection: 'userById { id profile { email nick } }',
            data: { userById: { id: '5', profile: { email: null, nick: 'n' } } },
            errorPaths: [['userById', 'profile']],
          },
        ])('$name', async ({ selection, data, errorPaths, ...options }) => {
          const result = await runSplit(`{ ping ${selection} }`, options);
          expect(result.data).toEqual({ ping: 'pong', ...data });
          expect(result.errorPaths).toEqual(errorPaths);
        });

        it.each(['ping', ''])(
          'reuses an entity that a merged root already fetched (%j)',
          async ping => {
            const { data, requests } = await runSplit(
              `{ ${ping} userById { id email nick bestFriend { id email } } }`,
              { ...user, mergeAccounts: true },
            );
            expect(data.userById.bestFriend).toEqual({ id: '5', email: 'a@x' });
            expect(requests.filter(request => request.startsWith('Accounts'))).toHaveLength(1);
          },
        );

        it.each(['ping', ''])(
          'does not reuse a failed field whose error the merge dropped (%j)',
          async ping => {
            const { data, errorPaths } = await runSplit(
              `{ ${ping} userById { id email bestFriend { id email } } }`,
              {
                accounts: { userById: () => ({ id: '5', email: fail }) },
                profiles: { userById: () => ({ id: '5', email: 'e' }) },
                mergeAccounts: true,
                shareEmail: true,
              },
            );
            expect(data.userById).toEqual({
              id: '5',
              email: 'e',
              bestFriend: { id: '5', email: 'fetched' },
            });
            expect(errorPaths).toEqual([]);
          },
        );
      });
    });

    describe('batch error paths when valuesFromResults hides the row owner', () => {
      const copyRows = (rows: any[]) => rows.map(row => ({ ...row }));
      const sameRows = (rows: any[]) => rows;

      it.each([
        { name: 'compiled, copied rows', raw: false, nullRow: false },
        { name: 'raw, copied rows', raw: true, nullRow: false },
        { name: 'compiled, null row', raw: false, nullRow: true },
        { name: 'raw, null row', raw: true, nullRow: true },
        { name: 'lean, copied rows', raw: false, nullRow: false, lean: true },
      ])('restores the client field name ($name)', async ({ raw, nullRow, lean }) => {
        const schema = mixedBatchSchemas({
          valuesFromResults: nullRow ? sameRows : copyRows,
          executor: request => {
            expect(print(request.document)).toContain('a1_note: note');
            const { representations } = request.variables as { representations: any[] };
            const _entities: any[] = representations.map(rep => ({
              ...rep,
              [rep.__typename === 'User' ? 'a0_note' : 'a1_note']: null,
            }));
            if (nullRow) {
              _entities[3] = null;
            }
            return {
              data: { _entities },
              errors: [new GraphQLError('note failed', { path: ['_entities', 3, 'a1_note'] })],
            };
          },
        });
        // `@include` selects the raw runner, see the provenance cases above.
        const note = raw ? 'note @include(if: $on)' : 'note';
        const result = (await getBackboneExecutorBySchema(schema)({
          document: parse(
            `query ${raw ? '($on: Boolean!)' : ''} { users { id ${note} } products { upc ${note} } }`,
          ),
          variables: raw ? { on: true } : {},
          context: {},
          ...(lean ? {} : { info: { schema } as any }),
        })) as { errors?: GraphQLError[] };
        // A null row is the only one without a row object, so its key is known.
        // Copied rows have no known owner; their error must not name `_entities`.
        expect(result.errors?.map(error => error.path)).toEqual([
          nullRow ? ['products', 1, 'note'] : undefined,
        ]);
        expect(result.errors?.[0]?.message).toBe('note failed');
      });

      it.each([
        { name: 'compiled, thrown', raw: false, thrown: true },
        { name: 'compiled, returned', raw: false, thrown: false },
        { name: 'raw, thrown', raw: true, thrown: true },
        { name: 'raw, returned', raw: true, thrown: false },
      ])('leaves skipped fields out of batch failures ($name)', async ({ raw, thrown }) => {
        const schema = mixedBatchSchemas({
          valuesFromResults: sameRows,
          executor: request => {
            if (thrown) {
              throw new Error('down');
            }
            return {
              data: { _entities: null },
              errors: [new GraphQLError('failed', { path: ['_entities'] })],
            };
          },
        });
        const product = raw ? 'note @include(if: $on)' : 'note';
        const document = parse(
          `query ($b: Boolean!${raw ? ', $on: Boolean!' : ''}) { users { note extra: note @include(if: $b) ... @include(if: $b) { more: note } } products { ${product} } }`,
        );
        for (const b of [false, true]) {
          const result = (await getBackboneExecutorBySchema(schema)({
            document,
            variables: raw ? { b, on: true } : { b },
            context: {},
            info: { schema } as any,
          })) as { errors?: GraphQLError[] };
          const fields = b ? ['note', 'extra', 'more'] : ['note'];
          expect(result.errors?.map(error => error.path)).toEqual([
            ...[0, 1].flatMap(i => fields.map(field => ['users', i, field])),
            ['products', 0, 'note'],
            ['products', 1, 'note'],
          ]);
          if (thrown) {
            expect(result.errors?.[0]?.message).toBe('down');
            expect(result.errors?.[0]?.extensions?.code).toBeUndefined();
          }
        }
      });

      function remappedPaths(
        rows: any[],
        valuesFromResults: (rows: any[]) => any[],
        errorIndices: number[],
      ) {
        const { rawToKeyIndices } = applyValuesFromResultsOnce(valuesFromResults, rows, rows, true);
        const errors: GraphQLError[] = [];
        const parents = rows.map(() => ({ __typename: 'User' }));
        pushEntityErrors(
          {
            errors,
            wireFinalResult: true,
            schema: buildSchema('type Query { note: String }'),
          } as any,
          errorIndices.map(i => new GraphQLError('failed', { path: ['_entities', i, 'note'] })),
          '_entities',
          [
            {
              parents,
              parentKeyIndex: parents.map((_, i) => i),
              keyOffset: 0,
              entityTypeName: 'User',
              flattenPaths: [],
              selectionSet: parseSelectionSet('{ note }'),
              leafKeySelection: [{ key: 'note' }],
              gatewayPaths: new Map(parents.map((parent, i) => [parent, [['users', i]]])),
            },
          ],
          rawToKeyIndices,
        );
        return errors.map(error => error.path);
      }

      it('leaves a discarded row unowned when one requested field remains', () => {
        const other = { id: 'other' };
        const requested = { id: 'requested' };
        const { rawToKeyIndices } = applyValuesFromResultsOnce(
          () => [requested],
          [other, requested],
          [requested],
          true,
        );
        const parent = { __typename: 'User' };
        const errors: GraphQLError[] = [];
        pushEntityErrors(
          {
            errors,
            wireFinalResult: true,
            schema: buildSchema('type Query { note: String }'),
          } as any,
          [new GraphQLError('failed', { path: ['_entities', 0, 'note'] })],
          '_entities',
          [
            {
              parents: [parent],
              parentKeyIndex: [0],
              keyOffset: 0,
              entityTypeName: 'User',
              flattenPaths: [],
              selectionSet: parseSelectionSet('{ note }'),
              leafKeySelection: [{ key: 'note' }],
              gatewayPaths: new Map([[parent, [['users', 0]]]]),
            },
          ],
          rawToKeyIndices,
        );
        expect(errors.map(error => error.path)).toEqual([undefined]);
      });

      it('leaves a null row unowned when the remaining key holds a new object', () => {
        const row = { id: 'b' };
        expect(remappedPaths([null, row], () => [row, { ...row }], [0])).toEqual([undefined]);
        expect(remappedPaths([null, row], () => [row, null], [0])).toEqual([['users', 1, 'note']]);
      });

      it('reports the error for every key that consumes the failed row', () => {
        const [rowA, rowB] = [{ id: 'a' }, { id: 'b' }];
        expect(remappedPaths([rowA, rowB], () => [rowA, rowA], [0])).toEqual([
          ['users', 0, 'note'],
          ['users', 1, 'note'],
        ]);
      });

      describe('in a request for one type', () => {
        const reverse = (rows: any[]) => [...rows].reverse();
        const field = ['score'];

        it.each([
          { name: 'reordered rows', rows: [3, 2, 1], at: 0, field, path: ['touch', 2, 'score'] },
          { name: 'one null row', rows: [null, 2, 1], at: 0, path: ['touch', 2, 'score'] },
          { name: 'several null rows', rows: [null, null, 1], at: 0, path: undefined },
          {
            name: 'a null that can stand for a dropped row',
            rows: [1, null, 3],
            at: 1,
            valuesFromResults: ([first]: any[]) => [first, first, null],
            path: undefined,
          },
        ])(
          'names an entity only when the row owner is known ($name)',
          async ({ rows, at, field = [], valuesFromResults = reverse, path }) => {
            const users = makeExecutableSchema({
              typeDefs: /* GraphQL */ `
                type User {
                  id: ID!
                }
                type Query {
                  ping: String
                }
                type Mutation {
                  touch: [User]
                }
              `,
              resolvers: { Mutation: { touch: () => [{ id: '1' }, { id: '2' }, { id: '3' }] } },
            });
            const scores = buildSchema(/* GraphQL */ `
              type User {
                id: ID!
                score: Int
              }
              type Query {
                usersByIds(ids: [ID!]!): [User]
              }
            `);
            const schema = stitchSchemas({
              subschemas: [
                { schema: users },
                {
                  schema: scores,
                  executor: async () =>
                    ({
                      data: {
                        usersByIds: rows.map(
                          (id, i) =>
                            id && {
                              __typename: 'User',
                              id: String(id),
                              score: i === at ? null : id * 10,
                            },
                        ),
                      },
                      errors: [new GraphQLError('failed', { path: ['usersByIds', at, ...field] })],
                    }) as any,
                  merge: {
                    User: {
                      selectionSet: '{ id }',
                      fieldName: 'usersByIds',
                      key: ({ id }: any) => id,
                      argsFromKeys: (ids: readonly string[]) => ({ ids }),
                      valuesFromResults,
                    },
                  },
                },
              ],
            });
            const { errors } = (await getBackboneExecutorBySchema(schema)({
              document: parse('mutation { touch { score } }'),
              context: {},
            })) as { errors?: GraphQLError[] };
            expect(errors?.map(({ message, path }) => ({ message, path }))).toEqual([
              { message: 'failed', path },
            ]);
          },
        );
      });

      it('does not spread an error across keys that share one row object', () => {
        const [row, other] = [{ id: 'a' }, { id: 'b' }];
        expect(remappedPaths([row, row], sameRows, [1])).toEqual([['users', 1, 'note']]);
        // Reordered in place: a repeated row has no known owner and gets no
        // path, while the distinct row (raw 2) still maps to key 0.
        expect(remappedPaths([row, row, other], rows => rows.reverse(), [1, 2])).toEqual([
          undefined,
          ['users', 0, 'note'],
        ]);
      });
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
});
