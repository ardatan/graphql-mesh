import {
  buildSchema,
  GraphQLDirective,
  GraphQLSchema,
  GraphQLString,
  Kind,
  parse,
  print,
  type FieldNode,
  type OperationDefinitionNode,
} from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { parseSelectionSet } from '@graphql-tools/utils';
import { entryPointAppliesToParent } from '../src/entryPointAppliesToParent.js';
import { mergeDirectives } from '../src/mergeDirectives.js';
import { resolveLocalFieldResult } from '../src/resolveLocalFieldResult.js';
import { forwardArgsToSelectionSet } from '../src/selectionSetArgs.js';
import { stitchSchemas } from '../src/stitchSchemas.js';
import { ValidationLevel } from '../src/types.js';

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
      const { handleRelaySubschemas } = await import('../src/relay.js');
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
      const { buildBatchedMergeDocument } = await import('../src/backbone/mergeEntry.js');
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

  describe('resolveTo JSONSelection helpers (#10023)', () => {
    const {
      applyResolveToJsonSelection,
      argsFromParentFromJsonSelection,
      batchFieldPathsFromJsonSelection,
      isResolveToDottedResultSelection,
      joinKeyFieldFromBatchSourceArgs,
      parentPathsFromJsonSelection,
      remapJsonSelectionParentRefs,
      resolveToBatchVar,
      resolveToJsonSourceArgsUsesBatch,
    } = jest.requireActual('../src/backbone/plan/resolveTo/jsonSelection.js');
    const {
      jsonBatchParentIdentity,
      peelJsonResultSelectionListEnvelope,
      stableBatchArgsIdentity,
    } = jest.requireActual('../src/backbone/execute/resolveTo/batch.js');
    const { validateResolveToConfig } = jest.requireActual(
      '../src/backbone/plan/resolveTo/args.js',
    );

    it('treats quoted $batch as a literal, not a namespace', () => {
      expect(resolveToJsonSourceArgsUsesBatch('label: "$batch"')).toBe(false);
      expect(resolveToJsonSourceArgsUsesBatch('ids: $batch.authorId')).toBe(true);
    });

    it('collects every $batch field path for plan deps', () => {
      expect(
        batchFieldPathsFromJsonSelection('ids: $batch.authorId regions: $batch.region'),
      ).toEqual(['authorId', 'region']);
      expect(batchFieldPathsFromJsonSelection('inputs: $batch { authorId locale }').sort()).toEqual(
        ['authorId', 'locale'],
      );
      expect(batchFieldPathsFromJsonSelection('inputs: $batch.author { id name }').sort()).toEqual([
        'author',
        'author.id',
        'author.name',
      ]);
    });

    it('collects nested $this.<path> { … } leaves for plan deps', () => {
      expect(parentPathsFromJsonSelection('input: $this.authorObj { id name }')).toEqual([
        ['authorObj'],
        ['authorObj', 'id'],
        ['authorObj', 'name'],
      ]);
      expect(joinKeyFieldFromBatchSourceArgs('inputs: $batch { authorId }')).toBe('authorId');
      expect(joinKeyFieldFromBatchSourceArgs('inputs: $batch { authorId locale }')).toBeUndefined();
      expect(joinKeyFieldFromBatchSourceArgs('inputs: $batch.author { id }')).toBe('author.id');
      expect(joinKeyFieldFromBatchSourceArgs('inputs: $batch.author { id name }')).toBeUndefined();
    });

    it('routes alias resultSelection through JSONSelection, not dotted extract', () => {
      expect(isResolveToDottedResultSelection('name: displayName')).toBe(false);
      expect(isResolveToDottedResultSelection('items.0.name')).toBe(true);
    });

    it('evaluates whole-array $batch inline selections without throwing', () => {
      const parents = [{ authorId: 'a1' }, { authorId: 'a2' }];
      const batch = resolveToBatchVar(parents);
      expect(typeof batch.map).toBe('function');
      const mapped = applyResolveToJsonSelection(
        'inputs: $batch { authorId }',
        { root: {}, args: {}, context: {}, env: {} },
        {},
        parents,
      );
      expect(mapped).toEqual({ inputs: [{ authorId: 'a1' }, { authorId: 'a2' }] });
    });

    it('remaps $this/$batch parent heads onto requiredSelectionSet aliases', () => {
      const remaps = { profile: '__mesh_rss_profile' };
      expect(remapJsonSelectionParentRefs('id: $this.profile.id', remaps)).toBe(
        'id: $this.__mesh_rss_profile.id',
      );
      expect(remapJsonSelectionParentRefs('ids: $batch.profile.id', remaps)).toBe(
        'ids: $batch.__mesh_rss_profile.id',
      );
      expect(remapJsonSelectionParentRefs('id: $this["profile"].id', remaps)).toBe(
        'id: $this["__mesh_rss_profile"].id',
      );
      expect(remapJsonSelectionParentRefs('input: $this { profile { id } }', remaps)).toBe(
        'input: $this { profile: __mesh_rss_profile { id } }',
      );
      expect(remapJsonSelectionParentRefs('input: $this { profile: profile { id } }', remaps)).toBe(
        'input: $this { profile: __mesh_rss_profile { id } }',
      );
      expect(remapJsonSelectionParentRefs('label: "$this.profile"', remaps)).toBe(
        'label: "$this.profile"',
      );
      expect(argsFromParentFromJsonSelection('id: $this.__mesh_rss_profile.id')).toEqual({
        id: '__mesh_rss_profile.id',
      });
    });

    it('builds a composite batch identity when multiple $batch fields are read', () => {
      const selection = 'ids: $batch.authorId locales: $batch.locale';
      const en = jsonBatchParentIdentity({ authorId: 'a1', locale: 'en' }, 'authorId', selection);
      const fr = jsonBatchParentIdentity({ authorId: 'a1', locale: 'fr' }, 'authorId', selection);
      expect(stableBatchArgsIdentity(en)).not.toBe(stableBatchArgsIdentity(fr));
      expect(en).toEqual({ authorId: 'a1', locale: 'en' });
      expect(jsonBatchParentIdentity({ authorId: 'a1' }, 'authorId', 'ids: $batch.authorId')).toBe(
        'a1',
      );
    });

    it('peels $.rows envelopes before valueKeyField capture', () => {
      const peeled = peelJsonResultSelectionListEnvelope(
        { rows: [{ id: 'a1', displayName: 'A' }] },
        '$.rows { id name: displayName }',
      );
      expect(peeled?.rows).toEqual([{ id: 'a1', displayName: 'A' }]);
      expect(peeled?.body.replace(/\s+/g, ' ').trim()).toBe('id name: displayName');
      expect(peelJsonResultSelectionListEnvelope([{ id: 'a1' }], '$.rows { id }')).toBeUndefined();
    });

    it('rejects $this in resultSelection on batch hops', () => {
      const errors = validateResolveToConfig(
        {
          sourceName: 'Authors',
          sourceTypeName: 'Query',
          sourceFieldName: 'authors',
          sourceArgs: 'ids: $batch.authorId',
          resultSelection: 'label: $this.locale',
        },
        'Book.author',
      );
      expect(errors.some((e: string) => e.includes('$this in resultSelection'))).toBe(true);
    });

    it('projects parent length fields through $batch instead of array length', () => {
      const batch = resolveToBatchVar([{ length: 10 }, { length: 20 }]);
      expect(batch.length).toEqual([10, 20]);
      expect(resolveToBatchVar([{ id: 'a' }, { id: 'b' }]).length).toBe(2);
    });

    it('keeps $batch->size as batch cardinality when parents own length', () => {
      const parents = [
        { length: 10, id: 'a' },
        { length: 20, id: 'b' },
      ];
      expect(
        applyResolveToJsonSelection(
          'n: $batch->size',
          { root: {}, args: {}, context: {}, env: {} },
          {},
          parents,
        ),
      ).toEqual({ n: 2 });
      expect(
        applyResolveToJsonSelection(
          'ids: $batch { id }',
          { root: {}, args: {}, context: {}, env: {} },
          {},
          parents,
        ),
      ).toEqual({ ids: [{ id: 'a' }, { id: 'b' }] });
    });

    it('collects remote fields read by JSON resultSelection', () => {
      const {
        remoteFieldPathsFromResultJsonSelection,
        topLevelResultFieldMappings,
        nestedResultSelectionForField,
        parentPathsFromJsonSelection,
      } = jest.requireActual('../src/backbone/plan/resolveTo/jsonSelection.js');
      expect(remoteFieldPathsFromResultJsonSelection('name: displayName')).toEqual([
        ['displayName'],
      ]);
      expect(
        remoteFieldPathsFromResultJsonSelection('profile: account { name: displayName }'),
      ).toEqual([['account', 'displayName']]);
      expect(remoteFieldPathsFromResultJsonSelection('profile: { name: displayName }')).toEqual([
        ['displayName'],
      ]);
      expect(remoteFieldPathsFromResultJsonSelection('name: $.displayName')).toEqual([
        ['displayName'],
      ]);
      expect(remoteFieldPathsFromResultJsonSelection('name: $args.label')).toEqual([]);
      // Whitespace-separated `$` mappings must not swallow the next sibling.
      expect(
        remoteFieldPathsFromResultJsonSelection('label: $args.label\nname: $.displayName'),
      ).toEqual([['displayName']]);
      expect(
        remoteFieldPathsFromResultJsonSelection('id: key\nprofile: account { name: displayName }'),
      ).toEqual([['key'], ['account', 'displayName']]);
      expect(remoteFieldPathsFromResultJsonSelection('flag: active->and($.enabled)')).toEqual([
        ['active'],
        ['enabled'],
      ]);
      // `$` inside `->map` / `->filter` stays the enclosing payload; `@` is the
      // element and does not add an outer remote field.
      expect(remoteFieldPathsFromResultJsonSelection('names: items->map($.name)')).toEqual([
        ['items'],
        ['name'],
      ]);
      expect(remoteFieldPathsFromResultJsonSelection('names: $.items->map($.name)')).toEqual([
        ['items'],
        ['name'],
      ]);
      expect(remoteFieldPathsFromResultJsonSelection('names: items->map(@.name)')).toEqual([
        ['items'],
      ]);
      expect(remoteFieldPathsFromResultJsonSelection('kept: users->filter($.active)')).toEqual([
        ['users'],
        ['active'],
      ]);
      expect(remoteFieldPathsFromResultJsonSelection('kept: users->filter(@.active)')).toEqual([
        ['users'],
      ]);
      expect(
        remoteFieldPathsFromResultJsonSelection('pairs: items->map({ n: @.name, t: $.title })'),
      ).toEqual([['items'], ['title']]);
      expect(
        remoteFieldPathsFromResultJsonSelection('label: title->and($.items->map($.name))'),
      ).toEqual([['title'], ['items'], ['name']]);
      expect(topLevelResultFieldMappings('name profile { name: displayName displayName }')).toEqual(
        {},
      );
      expect(topLevelResultFieldMappings('name: displayName')).toEqual({
        name: 'displayName',
      });
      const nestedSel = 'id: key\nprofile: account { name: displayName }';
      expect(nestedResultSelectionForField(nestedSel, 'id')).toBeUndefined();
      expect(nestedResultSelectionForField(nestedSel, 'profile')?.replace(/\s+/g, ' ').trim()).toBe(
        'name: displayName',
      );
      expect(parentPathsFromJsonSelection('locale: $this.preferences.locale')).toEqual([
        ['preferences', 'locale'],
      ]);
      expect(parentPathsFromJsonSelection('marker: "$this.preferences.locale"')).toEqual([]);
      expect(
        parentPathsFromJsonSelection(
          'locale: $this.preferences.locale marker: "$this.ignored.path"',
        ),
      ).toEqual([['preferences', 'locale']]);
      // Bracket keys are quoted; blanking must not drop the live `$this[...]` dep.
      expect(parentPathsFromJsonSelection('id: $this["profile"]')).toEqual([['profile']]);
      expect(parentPathsFromJsonSelection("id: $this['profile']")).toEqual([['profile']]);
      expect(parentPathsFromJsonSelection('id: $this["profile"].id')).toEqual([['profile', 'id']]);
      expect(parentPathsFromJsonSelection("id: $this['profile'].nested.id")).toEqual([
        ['profile', 'nested', 'id'],
      ]);
      expect(parentPathsFromJsonSelection('marker: "$this[\'profile\']"')).toEqual([]);
      expect(
        parentPathsFromJsonSelection('id: $this["profile"] marker: "$this[\'ignored\']"'),
      ).toEqual([['profile']]);
    });

    it('keeps raw valueKeyField after JSON resultSelection rewrite', () => {
      const { resolveToSourceSelection } = jest.requireActual(
        '../src/backbone/plan/resolveTo/config.js',
      );
      const client = parseSelectionSet('{ name }');
      const printed = print(
        resolveToSourceSelection(client, {
          resultSelection: 'id: publicId name: displayName',
          valueKeyField: 'id',
        }),
      );
      // Raw join key must remain `id` (not rewritten to `publicId`).
      expect(printed).toMatch(/\bid\b/);
      expect(printed).toMatch(/\bdisplayName\b/);
    });

    it('rewrites nested mappings under shorthand resultSelection parents', () => {
      const { resolveToSourceSelection } = jest.requireActual(
        '../src/backbone/plan/resolveTo/config.js',
      );
      const client = parseSelectionSet('{ profile { name } }');
      const printed = print(
        resolveToSourceSelection(client, {
          resultSelection: 'profile { name: displayName }',
        }),
      );
      expect(printed).toMatch(/profile/);
      expect(printed).toMatch(/displayName/);
      expect(printed).not.toMatch(/\bname\b/);
    });

    it('ignores nested aliases inside braces for argsFromParent', () => {
      expect(
        argsFromParentFromJsonSelection(`input: {
  id: $this.authorId
}`),
      ).toEqual({});
      expect(
        argsFromParentFromJsonSelection(`{
  id: $this.authorId
  locale: $this.locale
}`),
      ).toEqual({ id: 'authorId', locale: 'locale' });
    });

    it('clones $batch arrays without calling a projected map field', () => {
      const { clonePlainBatchArgs } = jest.requireActual(
        '../src/backbone/execute/resolveTo/batch.js',
      );
      const parents = [{ map: 'x' }, { map: 'y' }];
      const batch = resolveToBatchVar(parents);
      const cloned = clonePlainBatchArgs({ inputs: batch });
      expect(cloned.inputs).toEqual([{ map: 'x' }, { map: 'y' }]);
      expect(cloned.inputs).not.toBe(batch);
    });

    it('projects parent map fields while array sub-selections still iterate', () => {
      const parents = [{ map: 'a' }, { map: 'b' }];
      const batch = resolveToBatchVar(parents);
      expect(batch.map).toEqual(['a', 'b']);
      const mapped = applyResolveToJsonSelection(
        'inputs: $batch { map }',
        { root: {}, args: {}, context: {}, env: {} },
        {},
        parents,
      );
      expect(mapped).toEqual({ inputs: [{ map: 'a' }, { map: 'b' }] });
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
});
