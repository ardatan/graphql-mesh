import { parse } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionResult } from '@graphql-tools/utils';
import { extractResolveToResultFromSelection } from '../../../../src/backbone/execute/resolveTo/write';
import {
  buildStitchPlan,
  getBackboneExecutorBySchema,
  type StitchPlanNode,
} from '../../../../src/backbone/index';
import {
  normalizePrefixedBrackets,
  parseResolveToArgPath,
} from '../../../../src/backbone/plan/resolveTo/args';
import { remapRootPathsInResolveToTemplates } from '../../../../src/backbone/plan/resolveTo/deps';
import { applyResolveToJsonSelection } from '../../../../src/backbone/plan/resolveTo/jsonSelection';
import { stitchSchemas } from '../../../../src/stitchSchemas';

async function exec(
  executor: ReturnType<typeof getBackboneExecutorBySchema>,
  request: Parameters<typeof executor>[0],
): Promise<ExecutionResult> {
  return (await executor(request)) as ExecutionResult;
}

function findResolveToHop(
  node: StitchPlanNode | undefined,
  responseKey: string,
  parentTypeName?: string,
): StitchPlanNode | null {
  if (!node) return null;
  if (node.kind === 'Fetch' && node.resolveToWrite?.responseKey === responseKey) {
    if (!parentTypeName || node.parentTypeName === parentTypeName) {
      return node;
    }
  }
  if (node.kind === 'BatchFetch' && node.resolveToBatch?.responseKey === responseKey) {
    if (!parentTypeName || node.resolveToBatch.parentTypeName === parentTypeName) {
      return node;
    }
  }
  if ('continue' in node && node.continue) {
    const found = findResolveToHop(node.continue, responseKey, parentTypeName);
    if (found) return found;
  }
  if ('nodes' in node) {
    for (const child of node.nodes) {
      const found = findResolveToHop(child, responseKey, parentTypeName);
      if (found) return found;
    }
  }
  if (node.kind === 'Condition') {
    return (
      findResolveToHop(node.ifClause, responseKey, parentTypeName) ??
      findResolveToHop(node.elseClause, responseKey, parentTypeName)
    );
  }
  return null;
}

function makeTargetSchema(resolveToDirective: Record<string, unknown>, extraFieldArgs = '') {
  const source = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      scalar JSON
      type Item {
        key: String
      }
      input FilterInput {
        id: String
        ids: [String!]
        days: Int
        active: Boolean
        cursor: String
        tags: [String!]
      }
      type Query {
        complexData(
          id: String
          ids: [String!]
          days: Int
          active: Boolean
          cursor: String
          tags: [String!]
          counts: [Int!]
          flags: [Boolean!]
          input: FilterInput
          filters: [FilterInput!]
          payload: JSON
        ): Item
        batchData(ids: [String!], filters: [FilterInput!], active: Boolean, limit: Int): [Item]
      }
    `,
    resolvers: {
      Query: {
        complexData: (_: unknown, args: Record<string, any>) => ({
          key: JSON.stringify(args),
        }),
        batchData: (_: unknown, args: Record<string, any>) => {
          const ids: string[] = args.ids ?? args.filters?.[0]?.ids ?? [];
          return ids.map(id => ({
            key: JSON.stringify({
              id,
              active: args.active,
              limit: args.limit,
              filters: args.filters,
            }),
          }));
        },
      },
    },
  });

  const parentSubgraph = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Target {
        id: String!
        tag: String
        authorId: String
      }
      type Query {
        targets: [Target]
      }
    `,
    resolvers: {
      Query: {
        targets: () => [{ id: 't1', tag: 'news', authorId: 'a1' }],
      },
    },
  });

  const schema = stitchSchemas({
    subschemas: [
      {
        name: 'Parent',
        schema: parentSubgraph,
        executor: createDefaultExecutor(parentSubgraph),
      },
      {
        name: 'Subgraph1',
        schema: source,
        executor: createDefaultExecutor(source),
      },
    ],
    typeDefs: /* GraphQL */ `
      input GatewayFilter {
        id: String
        ids: [String!]
      }
      extend type Target {
        complexDataItem${extraFieldArgs}: Item
      }
    `,
    resolvers: {
      Target: {
        complexDataItem: () => null,
      },
    },
  });

  const field = (schema.getType('Target') as any).getFields().complexDataItem;
  field.extensions = {
    ...field.extensions,
    directives: {
      resolveTo: [resolveToDirective],
    },
  };
  return schema;
}

describe('resolveTo arg shapes and validation', () => {
  describe('parseResolveToArgPath', () => {
    it('parses dotted and bracketed argument paths', () => {
      expect(parseResolveToArgPath('id')).toEqual(['id']);
      expect(parseResolveToArgPath('input.id')).toEqual(['input', 'id']);
      expect(parseResolveToArgPath('input.ids.0')).toEqual(['input', 'ids', '0']);
      expect(parseResolveToArgPath('input.ids[0]')).toEqual(['input', 'ids', '0']);
      expect(parseResolveToArgPath('ids[0]')).toEqual(['ids', '0']);
      expect(parseResolveToArgPath('filters[0].id')).toEqual(['filters', '0', 'id']);
      expect(parseResolveToArgPath('filters[0][1].id')).toEqual(['filters', '0', '1', 'id']);
      expect(parseResolveToArgPath("payload['a.b']")).toEqual(['payload', 'a.b']);
      expect(parseResolveToArgPath('payload["a.b"]')).toEqual(['payload', 'a.b']);
      expect(parseResolveToArgPath('input[id]')).toEqual(['input', 'id']);
    });

    it('rejects malformed argument paths', () => {
      expect(parseResolveToArgPath('')).toBeNull();
      expect(parseResolveToArgPath('[0]')).toBeNull();
      expect(parseResolveToArgPath('input[0')).toBeNull();
      expect(parseResolveToArgPath('input[]')).toBeNull();
      expect(parseResolveToArgPath('input[0]foo')).toBeNull();
      expect(parseResolveToArgPath('input[0]]')).toBeNull();
      expect(parseResolveToArgPath('input..id')).toBeNull();
      expect(parseResolveToArgPath('input.')).toBeNull();
      expect(parseResolveToArgPath("input['']")).toBeNull();
      expect(parseResolveToArgPath('input[`x`]')).toBeNull();
      expect(parseResolveToArgPath('0.id')).toBeNull();
    });
  });

  describe('bracketed source arg names', () => {
    it('plans and executes sourceArgs containing bracket paths as Fetch', async () => {
      const schema = makeTargetSchema({
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'complexData',
        sourceArgs: {
          'ids[0]': '{root.id}',
          'input.ids[0]': '{root.id}',
          'filters[0].id': '{root.id}',
          "payload['a.b']": '{root.tag}',
        },
      });
      const document = parse(/* GraphQL */ `
        {
          targets {
            complexDataItem {
              key
            }
          }
        }
      `);
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([]);
      const hop = findResolveToHop(plan.root, 'complexDataItem');
      expect(hop?.kind).toBe('Fetch');

      const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
      expect(result.errors).toBeUndefined();
      expect(JSON.parse((result.data as any).targets[0].complexDataItem.key)).toEqual({
        ids: ['t1'],
        input: { ids: ['t1'] },
        filters: [{ id: 't1' }],
        payload: { 'a.b': 'news' },
      });
    });

    it('plans and executes BatchFetch with bracketed keysArg and additionalArgs', async () => {
      const schema = makeTargetSchema({
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'batchData',
        keyField: 'authorId',
        keysArg: 'filters[0].ids',
        additionalArgs: {
          'filters[0].active': true,
          limit: 5,
        },
      });
      const document = parse(/* GraphQL */ `
        {
          targets {
            complexDataItem {
              key
            }
          }
        }
      `);
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([]);
      const hop = findResolveToHop(plan.root, 'complexDataItem');
      expect(hop?.kind).toBe('BatchFetch');

      const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
      expect(result.errors).toBeUndefined();
      expect(JSON.parse((result.data as any).targets[0].complexDataItem.key)).toEqual({
        id: 'a1',
        limit: 5,
        filters: [{ ids: ['a1'], active: true }],
      });
    });

    it('reports a clear incomplete reason for malformed bracket arg paths', () => {
      const schema = makeTargetSchema({
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'complexData',
        sourceArgs: {
          'ids[0': '{root.id}',
        },
      });
      const document = parse('{ targets { complexDataItem { key } } }');
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([
        expect.stringContaining('invalid argument path "ids[0" in sourceArgs'),
      ]);
    });
  });

  describe("quoted-bracket args['x'] keys", () => {
    it('plans and executes args[\'x\'], args["x"], and nested quoted brackets as Fetch', async () => {
      const schema = makeTargetSchema(
        {
          sourceName: 'Subgraph1',
          sourceTypeName: 'Query',
          sourceFieldName: 'complexData',
          sourceArgs: {
            id: "{args['x']}",
            cursor: '{args["y"]}',
            tags: ["{args['filter']['id']}", "{args.filter['id']}"],
          },
        },
        '(x: String, y: String, filter: GatewayFilter)',
      );
      const document = parse(/* GraphQL */ `
        {
          targets {
            id
            complexDataItem(x: "v1", y: "v2", filter: { id: "f1" }) {
              key
            }
          }
        }
      `);
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([]);
      const hop = findResolveToHop(plan.root, 'complexDataItem');
      expect(hop?.kind).toBe('Fetch');
      if (hop?.kind === 'Fetch') {
        expect(hop.resolveToWrite?.argsFromFieldArgs).toEqual({
          id: 'x',
          cursor: 'y',
          tags: 'filter.id',
        });
      }

      const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
      expect(result.errors).toBeUndefined();
      expect(JSON.parse((result.data as any).targets[0].complexDataItem.key)).toEqual({
        id: 'v1',
        cursor: 'v2',
        tags: ['f1', 'f1'],
      });
    });

    it("plans and executes quoted-bracket args['x'] in BatchFetch additionalArgs", async () => {
      const schema = makeTargetSchema(
        {
          sourceName: 'Subgraph1',
          sourceTypeName: 'Query',
          sourceFieldName: 'batchData',
          keyField: 'authorId',
          keysArg: 'ids',
          additionalArgs: {
            limit: "{args['lim']}",
          },
        },
        '(lim: Int)',
      );
      const document = parse(/* GraphQL */ `
        {
          targets {
            complexDataItem(lim: 3) {
              key
            }
          }
        }
      `);
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([]);
      const hop = findResolveToHop(plan.root, 'complexDataItem');
      expect(hop?.kind).toBe('BatchFetch');

      const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
      expect(result.errors).toBeUndefined();
      expect(JSON.parse((result.data as any).targets[0].complexDataItem.key)).toEqual({
        id: 'a1',
        limit: 3,
      });
    });
  });

  describe('array, number, boolean, and null leaf values', () => {
    it('plans and executes primitive and array leaves in Fetch sourceArgs with parent dep injection', async () => {
      const schema = makeTargetSchema({
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'complexData',
        sourceArgs: {
          days: 1,
          active: false,
          cursor: null,
          tags: ['{root.tag}', 'static'],
          counts: [0, 2, 4],
          flags: [true, false],
          filters: [{ id: '{root.id}', days: 0, active: true, tags: ['{root.tag}'] }],
          input: { days: 7, active: true, tags: [] },
        },
      });
      // Client does not select id or tag; planner must infer parent deps from array templates.
      const document = parse(/* GraphQL */ `
        {
          targets {
            complexDataItem {
              key
            }
          }
        }
      `);
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([]);
      const hop = findResolveToHop(plan.root, 'complexDataItem');
      expect(hop?.kind).toBe('Fetch');

      const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
      expect(result.errors).toBeUndefined();
      expect(JSON.parse((result.data as any).targets[0].complexDataItem.key)).toEqual({
        days: 1,
        active: false,
        cursor: null,
        tags: ['news', 'static'],
        counts: [0, 2, 4],
        flags: [true, false],
        filters: [{ id: 't1', days: 0, active: true, tags: ['news'] }],
        input: { days: 7, active: true, tags: [] },
      });
    });

    it('plans and executes number, boolean, and array leaves in BatchFetch additionalArgs', async () => {
      const schema = makeTargetSchema({
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'batchData',
        keyField: 'authorId',
        keysArg: 'ids',
        additionalArgs: {
          active: true,
          limit: 10,
          filters: [{ id: '{root.id}', tags: ['{root.tag}', 'batch'] }],
        },
      });
      const document = parse(/* GraphQL */ `
        {
          targets {
            complexDataItem {
              key
            }
          }
        }
      `);
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([]);
      const hop = findResolveToHop(plan.root, 'complexDataItem');
      expect(hop?.kind).toBe('BatchFetch');

      const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
      expect(result.errors).toBeUndefined();
      expect(JSON.parse((result.data as any).targets[0].complexDataItem.key)).toEqual({
        id: 'a1',
        active: true,
        limit: 10,
        filters: [{ id: 't1', tags: ['news', 'batch'] }],
      });
    });
  });

  describe('short @resolveTo names (subgraph/coordinate/args)', () => {
    it('plans the short form like the classic sourceName/sourceTypeName/sourceFieldName/sourceArgs form', () => {
      const classic = makeTargetSchema({
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'complexData',
        sourceArgs: { id: '{root.id}' },
      });
      const short = makeTargetSchema({
        subgraph: 'Subgraph1',
        coordinate: 'Query.complexData',
        args: { id: '{root.id}' },
      });
      const document = parse('{ targets { id complexDataItem { key } } }');
      const classicPlan = buildStitchPlan(classic, document.definitions[0] as any, {}, undefined);
      const shortPlan = buildStitchPlan(short, document.definitions[0] as any, {}, undefined);
      expect(shortPlan.incompleteReasons).toEqual([]);
      expect(classicPlan.incompleteReasons).toEqual([]);
      const classicHop = findResolveToHop(classicPlan.root, 'complexDataItem', 'Target');
      const shortHop = findResolveToHop(shortPlan.root, 'complexDataItem', 'Target');
      expect(shortHop?.kind).toBe('Fetch');
      expect(classicHop?.kind).toBe('Fetch');
      if (shortHop?.kind === 'Fetch' && classicHop?.kind === 'Fetch') {
        expect(shortHop.subschema.name).toBe(classicHop.subschema.name);
        expect(shortHop.resolveToWrite?.sourceArgsJsonSelection).toBe(
          classicHop.resolveToWrite?.sourceArgsJsonSelection,
        );
      }
    });

    it('reports conflict when both subgraph and sourceName are set', () => {
      const schema = makeTargetSchema({
        subgraph: 'Subgraph1',
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'complexData',
      });
      const document = parse('{ targets { id complexDataItem { key } } }');
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([
        '@resolveTo on field Target.complexDataItem sets both subgraph and sourceName; use one',
      ]);
    });

    it('reports conflict when coordinate is mixed with sourceTypeName/sourceFieldName', () => {
      const schema = makeTargetSchema({
        sourceName: 'Subgraph1',
        coordinate: 'Query.complexData',
        sourceTypeName: 'Query',
        sourceFieldName: 'complexData',
      });
      const document = parse('{ targets { id complexDataItem { key } } }');
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([
        '@resolveTo on field Target.complexDataItem sets both coordinate and sourceTypeName/sourceFieldName; use one',
      ]);
    });

    it('reports conflict when both args and sourceArgs are set', () => {
      const schema = makeTargetSchema({
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'complexData',
        args: { id: '{root.id}' },
        sourceArgs: { id: '{root.id}' },
      });
      const document = parse('{ targets { id complexDataItem { key } } }');
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([
        '@resolveTo on field Target.complexDataItem sets both args and sourceArgs; use one',
      ]);
    });

    it('rejects bare Type, Type.field(arg:), and @directive coordinates', () => {
      for (const coordinate of ['Query', 'Query.complexData(id:)', '@resolveTo']) {
        const schema = makeTargetSchema({
          subgraph: 'Subgraph1',
          coordinate,
        });
        const document = parse('{ targets { id complexDataItem { key } } }');
        const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
        expect(plan.incompleteReasons).toEqual([
          `@resolveTo on field Target.complexDataItem has invalid coordinate "${coordinate}"; expected Type.field`,
        ]);
      }
    });
  });

  describe('rejected invalid shapes report clear diagnostics', () => {
    it('reports keyField without keysArg', () => {
      const schema = makeTargetSchema({
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'complexData',
        keyField: 'authorId',
      });
      const document = parse('{ targets { complexDataItem { key } } }');
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([
        '@resolveTo on field Target.complexDataItem specifies a batch join key without keysArg; batch @resolveTo requires keysArg',
      ]);
    });

    it('reports keysArg without keyField', () => {
      const schema = makeTargetSchema({
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'batchData',
        keysArg: 'ids',
      });
      const document = parse('{ targets { id complexDataItem { key } } }');
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([
        '@resolveTo on field Target.complexDataItem specifies keysArg without keyField; batch @resolveTo requires a join key',
      ]);
    });

    it('reports $batch brace sourceArgs without an unambiguous join key', () => {
      const schema = makeTargetSchema({
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'batchData',
        sourceArgs: 'inputs: $batch { authorId locale }',
      });
      const document = parse('{ targets { id complexDataItem { key } } }');
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([
        '@resolveTo on field Target.complexDataItem uses $batch in sourceArgs without an unambiguous join key; set keyField, use $batch.<path>, or a single-field $batch { key }',
      ]);
    });

    it('reports valueKeyField without keyField and keysArg', () => {
      const schema = makeTargetSchema({
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'complexData',
        valueKeyField: 'id',
      });
      const document = parse('{ targets { id complexDataItem { key } } }');
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([
        '@resolveTo on field Target.complexDataItem specifies valueKeyField without a batch @resolveTo configuration',
      ]);
    });

    it('reports interpolation roots outside root, args, context, env, info, request', () => {
      const schema = makeTargetSchema({
        sourceName: 'Subgraph1',
        sourceTypeName: 'Query',
        sourceFieldName: 'complexData',
        sourceArgs: {
          id: '{parent.id}',
          tags: ['{headers.x}'],
        },
      });
      const document = parse('{ targets { id complexDataItem { key } } }');
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([
        '@resolveTo on field Target.complexDataItem uses unsupported interpolation root "parent" in sourceArgs.id (allowed roots: root, args, context, env, info, request)',
        '@resolveTo on field Target.complexDataItem uses unsupported interpolation root "headers" in sourceArgs.tags[0] (allowed roots: root, args, context, env, info, request)',
      ]);
    });

    it('rejects unclosed brackets after dotted segments while keeping mixed forms valid', async () => {
      expect(normalizePrefixedBrackets("args['filter'].ids[", 'args')).toBeNull();
      expect(normalizePrefixedBrackets('args.filter.ids[', 'args')).toBeNull();
      expect(normalizePrefixedBrackets("root['account'].ids[", 'root')).toBeNull();
      expect(normalizePrefixedBrackets("args['filter'].ids[0]", 'args')).toBe('args.filter.ids.0');
      expect(normalizePrefixedBrackets("args['filter'].ids[0]#/name", 'args')).toBe(
        'args.filter.ids.0#/name',
      );
      expect(normalizePrefixedBrackets("args['filter'].ids[0]|uppercase", 'args')).toBe(
        'args.filter.ids.0|uppercase',
      );

      const badSchema = makeTargetSchema(
        {
          sourceName: 'Subgraph1',
          sourceTypeName: 'Query',
          sourceFieldName: 'complexData',
          sourceArgs: {
            id: "{args['filter'].ids[}",
          },
        },
        '(filter: GatewayFilter)',
      );
      const badDoc = parse('{ targets { id complexDataItem(filter: { ids: ["k1"] }) { key } } }');
      const badPlan = buildStitchPlan(badSchema, badDoc.definitions[0] as any, {}, undefined);
      expect(badPlan.incompleteReasons).toEqual([
        '@resolveTo on field Target.complexDataItem has malformed args bracket expression "{args[\'filter\'].ids[}" in sourceArgs.id',
      ]);

      const goodSchema = makeTargetSchema(
        {
          sourceName: 'Subgraph1',
          sourceTypeName: 'Query',
          sourceFieldName: 'complexData',
          sourceArgs: {
            id: "{args['filter'].ids[0]}",
          },
        },
        '(filter: GatewayFilter)',
      );
      const goodDoc = parse('{ targets { id complexDataItem(filter: { ids: ["k1"] }) { key } } }');
      const goodPlan = buildStitchPlan(goodSchema, goodDoc.definitions[0] as any, {}, undefined);
      expect(goodPlan.incompleteReasons).toEqual([]);
      const result = await exec(getBackboneExecutorBySchema(goodSchema), {
        document: goodDoc,
        context: {},
      });
      expect(result.errors).toBeUndefined();
      expect(JSON.parse((result.data as any).targets[0].complexDataItem.key)).toEqual({
        id: 'k1',
      });
    });
  });

  describe('producer waits and isolation remaps', () => {
    it('adds BatchFetch producer wait for pointer-suffixed parent paths in array additionalArgs', async () => {
      const targetsSubgraph = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Target {
            id: ID!
            authorId: ID!
          }
          type Query {
            targets: [Target!]!
          }
        `,
        resolvers: {
          Query: {
            targets: () => [{ id: 't1', authorId: 'a1' }],
          },
        },
      });
      const accountsSubgraph = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Account {
            num: String!
          }
          type Target {
            id: ID!
            account: Account
          }
          type Query {
            targetById(id: ID!): Target
          }
        `,
        resolvers: {
          Query: {
            targetById: (_: unknown, { id }: { id: string }) => ({
              id,
              account: { num: `acct-${id}` },
            }),
          },
        },
      });
      const itemsSubgraph = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Item {
            key: String
          }
          type Query {
            batchItems(ids: [ID!]!, tags: [String!]): [Item]
          }
        `,
        resolvers: {
          Query: {
            batchItems: (_: unknown, args: { ids: string[]; tags?: string[] }) =>
              args.ids.map(id => ({ key: `${id}:${(args.tags ?? []).join(',')}` })),
          },
        },
      });

      const schema = stitchSchemas({
        subschemas: [
          {
            name: 'Targets',
            schema: targetsSubgraph,
            executor: createDefaultExecutor(targetsSubgraph),
          },
          {
            name: 'Accounts',
            schema: accountsSubgraph,
            executor: createDefaultExecutor(accountsSubgraph),
            merge: {
              Target: {
                selectionSet: '{ id }',
                fieldName: 'targetById',
                args: ({ id }: { id: string }) => ({ id }),
              },
            },
          },
          {
            name: 'Items',
            schema: itemsSubgraph,
            executor: createDefaultExecutor(itemsSubgraph),
          },
        ],
        typeDefs: /* GraphQL */ `
          extend type Target {
            item: Item
          }
        `,
        resolvers: {
          Target: {
            item: () => null,
          },
        },
      });

      const field = (schema.getType('Target') as any).getFields().item;
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'Items',
              sourceTypeName: 'Query',
              sourceFieldName: 'batchItems',
              keyField: 'authorId',
              keysArg: 'ids',
              additionalArgs: {
                tags: ['{root.account#/num}'],
              },
            },
          ],
        },
      };

      const document = parse(/* GraphQL */ `
        {
          targets {
            account {
              num
            }
            item {
              key
            }
          }
        }
      `);
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual([]);
      const hops: StitchPlanNode[] = [];
      const walk = (n: StitchPlanNode | undefined) => {
        if (!n) return;
        hops.push(n);
        if ('continue' in n && n.continue) walk(n.continue);
        if ('nodes' in n) {
          for (const child of n.nodes) walk(child);
        }
        if (n.kind === 'Condition') {
          walk(n.ifClause);
          walk(n.elseClause);
        }
      };
      walk(plan.root);
      const accountHop = hops.find(
        (h): h is Extract<StitchPlanNode, { kind: 'Fetch' }> =>
          h.kind === 'Fetch' && h.subschema?.name === 'Accounts',
      );
      const itemBatch = hops.find(
        (h): h is Extract<StitchPlanNode, { kind: 'BatchFetch' }> =>
          h.kind === 'BatchFetch' && h.resolveToBatch?.responseKey === 'item',
      );
      expect(accountHop?.id).toBeTruthy();
      expect(itemBatch?.dependsOn).toContain(accountHop!.id);

      const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
      expect(result.errors).toBeUndefined();
      expect(result.data).toEqual({
        targets: [{ account: { num: 'acct-t1' }, item: { key: 'a1:acct-t1' } }],
      });
    });

    it('remaps bracket-indexed {root.profile[0].id} in string and array templates', () => {
      const remapped = remapRootPathsInResolveToTemplates(
        {
          id: '{root.profile[0].id}',
          tags: ['{root.profile[0].id}', '{root.profile#/id}', '{root.other[0].id}'],
          nested: { ref: '{root.profile[1].code}' },
        },
        { profile: '__mesh_rss_profile' },
      );
      expect(remapped).toEqual({
        id: '{root.__mesh_rss_profile[0].id}',
        tags: [
          '{root.__mesh_rss_profile[0].id}',
          '{root.__mesh_rss_profile#/id}',
          '{root.other[0].id}',
        ],
        nested: { ref: '{root.__mesh_rss_profile[1].code}' },
      });
    });

    it('remaps unquoted bracket {root[profile]...} in string and array leaves', () => {
      const remapped = remapRootPathsInResolveToTemplates(
        {
          id: '{root[profile][0].id}',
          tags: ['{root[profile][0].id}', '{root[other][0].id}'],
        },
        { profile: '__mesh_rss_profile' },
      );
      expect(remapped).toEqual({
        id: '{root[__mesh_rss_profile][0].id}',
        tags: ['{root[__mesh_rss_profile][0].id}', '{root[other][0].id}'],
      });
    });

    it.each([
      ['{root.profile}', '{root.__mesh_rss_profile}'],
      ['{root.profile.id}', '{root.__mesh_rss_profile.id}'],
      ['{root.profile[0].id}', '{root.__mesh_rss_profile[0].id}'],
      ['{root.profile#/id}', '{root.__mesh_rss_profile#/id}'],
      ['{root.profile.id|uppercase}', '{root.__mesh_rss_profile.id|uppercase}'],
      ['{root.profile.id:none}', '{root.__mesh_rss_profile.id:none}'],
      ['{root[profile][0].id}', '{root[__mesh_rss_profile][0].id}'],
      ["{root['profile'].id}", "{root['__mesh_rss_profile'].id}"],
      ['{root["profile"].id}', '{root["__mesh_rss_profile"].id}'],
      ["{root['profile']|uppercase}", "{root['__mesh_rss_profile']|uppercase}"],
      ["{root['pro\\file'].id}", "{root['__mesh_rss_profile'].id}"],
      ['{root["pro\\file"].id}', '{root["__mesh_rss_profile"].id}'],
      ["{root['pro\\file']['x']}", "{root['__mesh_rss_profile']['x']}"],
      ['{root#/profile/0/id}', '{root#/__mesh_rss_profile/0/id}'],
      ['{root#/profile/id|uppercase}', '{root#/__mesh_rss_profile/id|uppercase}'],
      [
        '{root.profile.id}-{root.other.id}-{root#/profile/id}',
        '{root.__mesh_rss_profile.id}-{root.other.id}-{root#/__mesh_rss_profile/id}',
      ],
      ['{root.other.id}', '{root.other.id}'],
      ['{root.profileExtra.id}', '{root.profileExtra.id}'],
      ['{root[other][0]}', '{root[other][0]}'],
      ['{root#/other/0/id}', '{root#/other/0/id}'],
      ['{root}', '{root}'],
      ['{args.profile}', '{args.profile}'],
      ['profile', 'profile'],
    ])('remaps root reference %s', (template, expected) => {
      const remaps = { profile: '__mesh_rss_profile' };
      const remapped = remapRootPathsInResolveToTemplates(
        { str: template, list: [template, 7, true], nested: { deep: [{ leaf: template }] } },
        remaps,
      );
      expect(remapped).toEqual({
        str: expected,
        list: [expected, 7, true],
        nested: { deep: [{ leaf: expected }] },
      });
    });
  });

  it('plans and executes @resolveTo sourceArgs using {$args.*} and {$env.*}', async () => {
    const prevRegion = process.env.MESH_TEST_RESOLVETO_REGION;
    process.env.MESH_TEST_RESOLVETO_REGION = 'eu-west';
    try {
      const receivedArgs: Array<Record<string, any>> = [];
      const itemsSchema = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            item(id: ID!, region: String): Item
          }
          type Item {
            id: ID!
            label: String!
          }
        `,
        resolvers: {
          Query: {
            item: (_root, args) => {
              receivedArgs.push(args);
              return { id: args.id, label: `${args.id}@${args.region}` };
            },
          },
        },
      });
      const stitched = stitchSchemas({
        subschemas: [
          {
            name: 'Items',
            schema: itemsSchema,
            executor: createDefaultExecutor(itemsSchema),
          },
        ],
        typeDefs: /* GraphQL */ `
          scalar ResolveToSourceArgs
          directive @resolveTo(
            sourceName: String
            sourceTypeName: String
            sourceFieldName: String
            sourceArgs: ResolveToSourceArgs
          ) on FIELD_DEFINITION
          extend type Query {
            lookupItem(itemId: ID!): Item
              @resolveTo(
                sourceName: "Items"
                sourceTypeName: "Query"
                sourceFieldName: "item"
                sourceArgs: { id: "{$args.itemId}", region: "{$env.MESH_TEST_RESOLVETO_REGION}" }
              )
          }
        `,
      });
      const document = parse(/* GraphQL */ `
        query {
          lookupItem(itemId: "42") {
            id
            label
          }
        }
      `);
      const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
      const hop = findResolveToHop(plan.root, 'lookupItem');
      expect(hop?.kind).toBe('Fetch');
      if (hop?.kind === 'Fetch') {
        // Classic object form compiles to JSONSelection at plan time.
        expect(hop.resolveToWrite?.sourceArgTemplates).toBeUndefined();
        expect(hop.resolveToWrite?.sourceArgsJsonSelection).toMatch(/\$args\.itemId/);
        expect(hop.resolveToWrite?.sourceArgsJsonSelection).toMatch(
          /\$env\.MESH_TEST_RESOLVETO_REGION/,
        );
      }
      const executor = getBackboneExecutorBySchema(stitched);
      const res = await exec(executor, { document });
      expect(res.errors).toBeUndefined();
      expect(res.data).toEqual({ lookupItem: { id: '42', label: '42@eu-west' } });
      expect(receivedArgs).toEqual([{ id: '42', region: 'eu-west' }]);
    } finally {
      if (prevRegion === undefined) {
        delete process.env.MESH_TEST_RESOLVETO_REGION;
      } else {
        process.env.MESH_TEST_RESOLVETO_REGION = prevRegion;
      }
    }
  });

  it('plans and executes @resolveTo sourceArgs using {$request.headers.*}', async () => {
    const receivedArgs: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          author(id: ID!, tenant: String): Author
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          author: (_root, args) => {
            receivedArgs.push(args);
            return { id: args.id, name: `${args.id}@${args.tenant}` };
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book(id: ID!): Book
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: 'b1', authorId: 'a9' }),
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        {
          name: 'Books',
          schema: booksSchema,
          executor: createDefaultExecutor(booksSchema),
        },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "author"
              sourceArgs: { id: "{$this.authorId}", tenant: "{$request.headers.x-tenant->first}" }
            )
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        book(id: "b1") {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons ?? []).toEqual([]);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('Fetch');
    const executor = getBackboneExecutorBySchema(stitched);
    const headers = new Headers({ 'x-tenant': 'acme' });
    const res = await exec(executor, {
      document,
      context: { request: { headers } },
    });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: { id: 'b1', author: { id: 'a9', name: 'a9@acme' } },
    });
    expect(receivedArgs).toEqual([{ id: 'a9', tenant: 'acme' }]);
  });

  it('plans and executes @resolveTo sourceArgs using {$this.*} and {$context.*}', async () => {
    const receivedArgs: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          author(id: ID!, locale: String): Author
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          author: (_root, args) => {
            receivedArgs.push(args);
            return { id: args.id, name: `${args.id}@${args.locale}` };
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book(id: ID!): Book
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: 'b1', authorId: 'a9' }),
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        {
          name: 'Books',
          schema: booksSchema,
          executor: createDefaultExecutor(booksSchema),
        },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "author"
              sourceArgs: { id: "{$this.authorId}", locale: "{$context.locale}" }
            )
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        book(id: "b1") {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('Fetch');
    if (hop?.kind === 'Fetch') {
      expect(hop.resolveToWrite?.sourceArgTemplates).toBeUndefined();
      expect(hop.resolveToWrite?.sourceArgsJsonSelection).toMatch(/\$this\.authorId/);
      expect(hop.resolveToWrite?.argsFromParent).toEqual({ id: 'authorId' });
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, {
      document,
      context: { locale: 'tr' },
    });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: { id: 'b1', author: { id: 'a9', name: 'a9@tr' } },
    });
    expect(receivedArgs).toEqual([{ id: 'a9', locale: 'tr' }]);
  });

  it('object-form and string-form sourceArgs produce identical plans and results', async () => {
    const receivedObject: Array<Record<string, any>> = [];
    const receivedString: Array<Record<string, any>> = [];
    const makeAuthors = (received: Array<Record<string, any>>) =>
      makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            author(id: ID!, locale: String): Author
          }
          type Author {
            id: ID!
            name: String!
          }
        `,
        resolvers: {
          Query: {
            author: (_root, args) => {
              received.push(args);
              return {
                id: args.id,
                name: `${args.id}@${args.locale}`,
              };
            },
          },
        },
      });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book(id: ID!): Book
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: 'b1', authorId: 'a9' }),
        },
      },
    });
    const stitchWith = (sourceArgs: unknown, received: Array<Record<string, any>>) => {
      const authorsSchema = makeAuthors(received);
      return stitchSchemas({
        subschemas: [
          {
            name: 'Books',
            schema: booksSchema,
            executor: createDefaultExecutor(booksSchema),
          },
          {
            name: 'Authors',
            schema: authorsSchema,
            executor: createDefaultExecutor(authorsSchema),
          },
        ],
        typeDefs: /* GraphQL */ `
          scalar ResolveToSourceArgs
          directive @resolveTo(
            sourceName: String
            sourceTypeName: String
            sourceFieldName: String
            sourceArgs: ResolveToSourceArgs
          ) on FIELD_DEFINITION
          extend type Book {
            author: Author
              @resolveTo(
                sourceName: "Authors"
                sourceTypeName: "Query"
                sourceFieldName: "author"
                sourceArgs: ${
                  typeof sourceArgs === 'string'
                    ? `"""${sourceArgs}"""`
                    : `{ id: "{root.authorId}", locale: "{$context.locale}" }`
                }
              )
          }
        `,
      });
    };
    const objectSchema = stitchWith(
      { id: '{root.authorId}', locale: '{$context.locale}' },
      receivedObject,
    );
    const stringSchema = stitchWith(
      '{ id: $this.authorId locale: $context.locale }',
      receivedString,
    );
    const document = parse(/* GraphQL */ `
      query {
        book(id: "b1") {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const objectPlan = buildStitchPlan(objectSchema, document.definitions[0] as any, {}, undefined);
    const stringPlan = buildStitchPlan(stringSchema, document.definitions[0] as any, {}, undefined);
    expect(objectPlan.incompleteReasons).toEqual([]);
    expect(stringPlan.incompleteReasons).toEqual([]);
    const objectHop = findResolveToHop(objectPlan.root, 'author');
    const stringHop = findResolveToHop(stringPlan.root, 'author');
    expect(objectHop?.kind).toBe('Fetch');
    expect(stringHop?.kind).toBe('Fetch');
    if (objectHop?.kind === 'Fetch' && stringHop?.kind === 'Fetch') {
      expect(objectHop.resolveToWrite?.sourceArgTemplates).toBeUndefined();
      expect(stringHop.resolveToWrite?.sourceArgTemplates).toBeUndefined();
      expect(
        objectHop.resolveToWrite?.sourceArgsJsonSelection?.replace(/\s+/g, ' ').trim(),
      ).toEqual(stringHop.resolveToWrite?.sourceArgsJsonSelection?.replace(/\s+/g, ' ').trim());
      expect(objectHop.resolveToWrite?.argsFromParent).toEqual(
        stringHop.resolveToWrite?.argsFromParent,
      );
    }
    const objectRes = await exec(getBackboneExecutorBySchema(objectSchema), {
      document,
      context: { locale: 'tr' },
    });
    const stringRes = await exec(getBackboneExecutorBySchema(stringSchema), {
      document,
      context: { locale: 'tr' },
    });
    expect(objectRes.errors).toBeUndefined();
    expect(stringRes.errors).toBeUndefined();
    expect(objectRes.data).toEqual(stringRes.data);
    expect(objectRes.data).toEqual({
      book: { id: 'b1', author: { id: 'a9', name: 'a9@tr' } },
    });
    expect(receivedObject).toEqual(receivedString);
    expect(receivedObject).toEqual([{ id: 'a9', locale: 'tr' }]);
  });

  it('keeps object sourceArgs with scalar literals on the classic interpolator path', async () => {
    const schema = makeTargetSchema({
      sourceName: 'Subgraph1',
      sourceTypeName: 'Query',
      sourceFieldName: 'complexData',
      sourceArgs: {
        id: '{root.id}',
        active: true,
        cursor: 'static',
      },
    });
    const document = parse('{ targets { id complexDataItem { key } } }');
    const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'complexDataItem');
    expect(hop?.kind).toBe('Fetch');
    if (hop?.kind === 'Fetch') {
      expect(hop.resolveToWrite?.sourceArgsJsonSelection).toBeUndefined();
      expect(hop.resolveToWrite?.sourceArgTemplates).toMatchObject({
        id: '{root.id}',
        active: true,
        cursor: 'static',
      });
    }
    const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(JSON.parse((result.data as any).targets[0].complexDataItem.key)).toEqual({
      id: 't1',
      active: true,
      cursor: 'static',
    });
  });

  it('keeps mixed-text object sourceArgs on the classic path and still infers deps', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          author(label: String!): Author
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          author: (_root, args) => {
            received.push(args);
            return { id: 'a1', name: args.label };
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: 'b1', authorId: 'a9' }),
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "author"
              sourceArgs: { label: "id={root.authorId}" }
            )
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        book {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual([]);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('Fetch');
    if (hop?.kind === 'Fetch') {
      expect(hop.resolveToWrite?.sourceArgsJsonSelection).toBeUndefined();
      expect(hop.resolveToWrite?.sourceArgTemplates).toEqual({
        label: 'id={root.authorId}',
      });
    }
    const res = await exec(getBackboneExecutorBySchema(stitched), { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: { id: 'b1', author: { id: 'a1', name: 'id=a9' } },
    });
    expect(received).toEqual([{ label: 'id=a9' }]);
  });

  it('remaps {$this.profile} the same way as {root.profile}', () => {
    const remapped = remapRootPathsInResolveToTemplates(
      {
        id: '{$this.profile.id}',
        tags: ['{$this.profile[0].id}', '{root.other.id}'],
      },
      { profile: '__mesh_rss_profile' },
    );
    expect(remapped).toEqual({
      id: '{$this.__mesh_rss_profile.id}',
      tags: ['{$this.__mesh_rss_profile[0].id}', '{root.other.id}'],
    });
  });

  it('applyResolveToJsonSelection maps result payloads', () => {
    const mapped = applyResolveToJsonSelection(
      '$.items->first',
      { root: {}, args: {}, context: {}, env: {} },
      { items: [{ id: 'p9', displayName: 'name-p9' }] },
    );
    expect(mapped).toMatchObject({ id: 'p9', displayName: 'name-p9' });
  });

  it('extractResolveToResultFromSelection supports dotted paths', () => {
    expect(
      extractResolveToResultFromSelection(
        { items: [{ id: 'p9', displayName: 'name-p9' }] },
        'items.0',
        {},
      ),
    ).toEqual({ id: 'p9', displayName: 'name-p9' });
  });

  it('applyResolveToJsonSelection maps $batch field lists from parent objects', () => {
    const mapped = applyResolveToJsonSelection(
      'ids: $batch.authorId',
      { root: { authorId: 'a1' }, args: {}, context: {}, env: {} },
      Object.create(null),
      [{ authorId: 'a1' }, { authorId: 'a2' }],
    );
    expect(mapped).toEqual({ ids: ['a1', 'a2'] });
  });

  it('applyResolveToJsonSelection maps $this and $context into arg objects', () => {
    const mapped = applyResolveToJsonSelection('{ id: $this.authorId locale: $context.locale }', {
      root: { authorId: 'p9' },
      args: {},
      context: { locale: 'de' },
      env: {},
    });
    expect(mapped).toEqual({ id: 'p9', locale: 'de' });
  });

  it('plans and executes @resolveTo string sourceArgs JSONSelection', async () => {
    const receivedArgs: Array<Record<string, any>> = [];
    const itemsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          profile(id: ID!, locale: String): ProfilePayload
        }
        type ProfilePayload {
          items: [Profile!]!
        }
        type Profile {
          id: ID!
          displayName: String!
        }
      `,
      resolvers: {
        Query: {
          profile: (_root, args) => {
            receivedArgs.push(args);
            return {
              items: [{ id: args.id, displayName: `${args.id}:${args.locale}` }],
              meta: { version: 1 },
            };
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book(id: ID!): Book
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: 'b1', authorId: 'p9' }),
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        {
          name: 'Books',
          schema: booksSchema,
          executor: createDefaultExecutor(booksSchema),
        },
        {
          name: 'Profiles',
          schema: itemsSchema,
          executor: createDefaultExecutor(itemsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar JSONSelection
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          result: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Profile
            @resolveTo(
              sourceName: "Profiles"
              sourceTypeName: "Query"
              sourceFieldName: "profile"
              sourceArgs: """
              {
                id: $this.authorId
                locale: $context.locale
              }
              """
              result: "items.0"
            )
        }
        type Profile {
          id: ID!
          displayName: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        book(id: "b1") {
          id
          authorId
          author {
            id
            displayName
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('Fetch');
    if (hop?.kind === 'Fetch') {
      expect(hop.resolveToWrite?.sourceArgsJsonSelection).toMatch(/id:\s*\$this\.authorId/);
      expect(hop.resolveToWrite?.sourceArgTemplates).toBeUndefined();
      expect(hop.resolveToWrite?.resultPath).toBe('items.0');
      expect(hop.resolveToWrite?.argsFromParent).toEqual({ id: 'authorId' });
      expect(
        applyResolveToJsonSelection(hop.resolveToWrite!.sourceArgsJsonSelection!, {
          root: { authorId: 'p9' },
          args: {},
          context: { locale: 'de' },
          env: {},
        }),
      ).toEqual({ id: 'p9', locale: 'de' });
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, {
      document,
      context: { locale: 'de' },
    });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: { id: 'b1', authorId: 'p9', author: { id: 'p9', displayName: 'p9:de' } },
    });
    expect(receivedArgs).toEqual([{ id: 'p9', locale: 'de' }]);
  });

  it('plans and executes @resolveTo $batch in sourceArgs', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!): [Author!]!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args) => {
            received.push(args);
            return (args.ids as string[]).map((id: string) => ({ id, name: id.toUpperCase() }));
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1' },
            { id: 'b2', authorId: 'a2' },
          ],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        {
          name: 'Books',
          schema: booksSchema,
          executor: createDefaultExecutor(booksSchema),
        },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: "ids: $batch.authorId"
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          authorId
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      expect(hop.resolveToBatch?.sourceArgsJsonSelection).toMatch(/\$batch\.authorId/);
      expect(hop.resolveToBatch?.keyField).toBe('authorId');
      expect(hop.resolveToBatch?.keysArg).toBeUndefined();
      expect(hop.resolveToBatch?.valueKeyField).toBe('id');
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', authorId: 'a1', author: { id: 'a1', name: 'A1' } },
        { id: 'b2', authorId: 'a2', author: { id: 'a2', name: 'A2' } },
      ],
    });
    expect(received.length).toBe(1);
    expect(received[0]?.ids).toEqual(expect.arrayContaining(['a1', 'a2']));
  });

  it('packs classic keysArg alongside non-batch JSON sourceArgs', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!, locale: String): [Author!]!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args) => {
            received.push(args);
            return (args.ids as string[]).map((id: string) => ({
              id,
              name: `${id}:${args.locale ?? ''}`,
            }));
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1' },
            { id: 'b2', authorId: 'a2' },
          ],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        { name: 'Authors', schema: authorsSchema, executor: createDefaultExecutor(authorsSchema) },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          keyField: String
          keysArg: String
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              keyField: "authorId"
              keysArg: "ids"
              valueKeyField: "id"
              sourceArgs: "locale: $context.locale"
            )
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document, context: { locale: 'de' } });
    expect(res.errors).toBeUndefined();
    expect(received).toHaveLength(1);
    expect(received[0]?.ids).toEqual(expect.arrayContaining(['a1', 'a2']));
    expect(received[0]?.locale).toBe('de');
  });

  it('fetches source fields required by JSON resultSelection', async () => {
    const profilesSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          profile(id: ID!): Profile
        }
        type Profile {
          id: ID!
          displayName: String!
        }
      `,
      resolvers: {
        Query: {
          profile: (_root, { id }) => ({ id, displayName: `DN-${id}` }),
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: 'b1', authorId: 'p1' }),
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Profiles',
          schema: profilesSchema,
          executor: createDefaultExecutor(profilesSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        scalar JSONSelection
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          resultSelection: JSONSelection
        ) on FIELD_DEFINITION
        extend type Book {
          author: Profile
            @resolveTo(
              sourceName: "Profiles"
              sourceTypeName: "Query"
              sourceFieldName: "profile"
              sourceArgs: "id: $this.authorId"
              resultSelection: "name: displayName"
            )
        }
        type Profile {
          id: ID!
          name: String!
          displayName: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        book {
          id
          author {
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('Fetch');
    if (hop?.kind === 'Fetch') {
      const printed = JSON.stringify(hop.selectionSet ?? hop.rootField?.selectionSet);
      expect(printed).toMatch(/displayName/);
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: { id: 'b1', author: { name: 'DN-p1' } },
    });
  });

  it('keeps JSON $batch parents distinct when join key matches but other mapped fields differ', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!, locales: [String!]!): [Author!]!
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[]; locales: string[] }) => {
            received.push(args);
            return args.ids.map((id: string, i: number) => {
              const locale = args.locales[i]!;
              return { id, locale, name: `${id}:${locale}` };
            });
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          authorId: ID!
          locale: String!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1', locale: 'en' },
            { id: 'b2', authorId: 'a1', locale: 'fr' },
          ],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        {
          name: 'Books',
          schema: booksSchema,
          executor: createDefaultExecutor(booksSchema),
        },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: """
              {
                ids: $batch.authorId
                locales: $batch.locale
              }
              """
            )
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          authorId
          locale
          author {
            id
            locale
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        {
          id: 'b1',
          authorId: 'a1',
          locale: 'en',
          author: { id: 'a1', locale: 'en', name: 'a1:en' },
        },
        {
          id: 'b2',
          authorId: 'a1',
          locale: 'fr',
          author: { id: 'a1', locale: 'fr', name: 'a1:fr' },
        },
      ],
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.ids).toEqual(['a1', 'a1']);
    expect(received[0]?.locales).toEqual(['en', 'fr']);
  });

  it('BatchFetch JSON resultSelection fetches mapped remote fields', async () => {
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!): [Author!]!
        }
        type Author {
          id: ID!
          displayName: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[] }) =>
            args.ids.map(id => ({ id, displayName: `DN-${id}` })),
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1' },
            { id: 'b2', authorId: 'a2' },
          ],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        scalar JSONSelection
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          resultSelection: JSONSelection
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: "ids: $batch.authorId"
              resultSelection: "name: displayName"
            )
        }
        type Author {
          id: ID!
          name: String!
          displayName: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          author {
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      const printed = JSON.stringify(
        hop.resolveToBatch?.rootField?.selectionSet ?? hop.aliases?.[0]?.selectionSet,
      );
      expect(printed).toMatch(/displayName/);
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', author: { name: 'DN-a1' } },
        { id: 'b2', author: { name: 'DN-a2' } },
      ],
    });
  });

  it('BatchFetch dotted resultSelection wraps the remote selection', async () => {
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!): [AuthorPayload!]!
        }
        type AuthorPayload {
          data: AuthorData!
        }
        type AuthorData {
          author: Author!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[] }) =>
            args.ids.map(id => ({ data: { author: { id, name: `N-${id}` } } })),
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1' },
            { id: 'b2', authorId: 'a2' },
          ],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        scalar JSONSelection
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          resultSelection: JSONSelection
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: "ids: $batch.authorId"
              resultSelection: "data.author"
            )
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          author {
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      const printed = JSON.stringify(
        hop.resolveToBatch?.rootField?.selectionSet ?? hop.aliases?.[0]?.selectionSet,
      );
      expect(printed).toMatch(/"value":"data"/);
      expect(printed).toMatch(/"value":"author"/);
      expect(hop.resolveToBatch?.resultSelection).toBe('data.author');
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', author: { name: 'N-a1' } },
        { id: 'b2', author: { name: 'N-a2' } },
      ],
    });
  });

  it('keeps multi-field $batch parents distinct when valueKeyField is set', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!, locales: [String!]!): [Author!]!
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[]; locales: string[] }) => {
            received.push(args);
            return args.ids.map((id: string, i: number) => {
              const locale = args.locales[i]!;
              return { id, locale, name: `${id}:${locale}` };
            });
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          authorId: ID!
          locale: String!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1', locale: 'en' },
            { id: 'b2', authorId: 'a1', locale: 'fr' },
          ],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          keyField: String
          keysArg: String
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: """
              {
                ids: $batch.authorId
                locales: $batch.locale
              }
              """
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          locale
          author {
            id
            locale
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        {
          id: 'b1',
          locale: 'en',
          author: { id: 'a1', locale: 'en', name: 'a1:en' },
        },
        {
          id: 'b2',
          locale: 'fr',
          author: { id: 'a1', locale: 'fr', name: 'a1:fr' },
        },
      ],
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.ids).toEqual(['a1', 'a1']);
    expect(received[0]?.locales).toEqual(['en', 'fr']);
  });

  it('matches unique multi-field $batch keys by valueKeyField under reordering', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!, locales: [String!]!): [Author!]!
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[]; locales: string[] }) => {
            received.push(args);
            // Return rows in reverse order; unique ids must still map correctly.
            return args.ids
              .map((id: string, i: number) => {
                const locale = args.locales[i]!;
                return { id, locale, name: `${id}:${locale}` };
              })
              .reverse();
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          authorId: ID!
          locale: String!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1', locale: 'en' },
            { id: 'b2', authorId: 'a2', locale: 'fr' },
          ],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          keyField: String
          keysArg: String
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: """
              {
                ids: $batch.authorId
                locales: $batch.locale
              }
              """
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          locale
          author {
            id
            locale
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        {
          id: 'b1',
          locale: 'en',
          author: { id: 'a1', locale: 'en', name: 'a1:en' },
        },
        {
          id: 'b2',
          locale: 'fr',
          author: { id: 'a2', locale: 'fr', name: 'a2:fr' },
        },
      ],
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.ids).toEqual(['a1', 'a2']);
    expect(received[0]?.locales).toEqual(['en', 'fr']);
  });

  it('errors when multi-field $batch duplicate keys get too few rows', async () => {
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          authors(ids: [ID!]!, locales: [String!]!): [Author]!
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          authors: (_root, args: { ids: string[]; locales: string[] }) => {
            // Only the second composite parent gets a row.
            return [{ id: args.ids[1]!, locale: args.locales[1]!, name: 'only-fr' }];
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          authorId: ID!
          locale: String!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1', locale: 'en' },
            { id: 'b2', authorId: 'a1', locale: 'fr' },
          ],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          keyField: String
          keysArg: String
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              sourceArgs: """
              {
                ids: $batch.authorId
                locales: $batch.locale
              }
              """
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
          locale: String!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          author {
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors?.length).toBeGreaterThan(0);
    expect(res.errors?.some(e => /too few items for duplicate join keys/i.test(e.message))).toBe(
      true,
    );
  });

  it('B: injects nested $this.<path> { … } leaves when the client omits the object', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input AuthorInput {
          id: ID!
          name: String!
        }
        type Query {
          lookup(input: AuthorInput!): Author
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          lookup: (_root, args: { input: { id: string; name: string } }) => {
            received.push(args);
            return { id: args.input.id, name: args.input.name };
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          id: ID!
          authorObj: Author
        }
        type Author {
          id: ID!
          name: String!
          secret: String
        }
      `,
      resolvers: {
        Query: {
          book: () => ({
            id: 'b1',
            authorObj: { id: 'a1', name: 'Ada', secret: 'nope' },
          }),
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "lookup"
              sourceArgs: "input: $this.authorObj { id name }"
            )
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        book {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual([]);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('Fetch');
    if (hop?.kind === 'Fetch') {
      const printed = JSON.stringify(hop.resolveToWrite?.argsFromParent ?? {});
      // Nested leaves must be planned; bare authorObj alone is not enough.
      expect(printed + JSON.stringify(hop)).toMatch(/authorObj/);
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: { id: 'b1', author: { id: 'a1', name: 'Ada' } },
    });
    expect(received).toEqual([{ input: { id: 'a1', name: 'Ada' } }]);
  });

  it('B2: reuses client-selected $this.<path> { … } leaves without double-fetch gaps', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input AuthorInput {
          id: ID!
          name: String!
        }
        type Query {
          lookup(input: AuthorInput!): Author
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          lookup: (_root, args: { input: { id: string; name: string } }) => {
            received.push(args);
            return { id: args.input.id, name: args.input.name };
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          id: ID!
          authorObj: Author
        }
        type Author {
          id: ID!
          name: String!
          secret: String
        }
      `,
      resolvers: {
        Query: {
          book: () => ({
            id: 'b1',
            authorObj: { id: 'a1', name: 'Ada', secret: 'nope' },
          }),
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "lookup"
              sourceArgs: "input: $this.authorObj { id name }"
            )
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        book {
          id
          authorObj {
            id
            name
          }
          author {
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      book: {
        id: 'b1',
        authorObj: { id: 'a1', name: 'Ada' },
        author: { id: 'a1', name: 'Ada' },
      },
    });
    expect(received).toEqual([{ input: { id: 'a1', name: 'Ada' } }]);
  });

  it('injects every $batch { a b } leaf when only keyField is set', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input AuthorFilter {
          authorId: ID!
          locale: String!
        }
        type Query {
          lookup(inputs: [AuthorFilter!]!): [Author!]!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          lookup: (_root, args: { inputs: Array<{ authorId: string; locale: string }> }) => {
            received.push(args);
            return args.inputs.map(input => ({
              id: input.authorId,
              name: `${input.authorId}:${input.locale}`,
            }));
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          authorId: ID!
          locale: String!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1', locale: 'en' },
            { id: 'b2', authorId: 'a1', locale: 'fr' },
          ],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          keyField: String
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "lookup"
              sourceArgs: "inputs: $batch { authorId locale }"
              keyField: "authorId"
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
    });
    // Client selects only the join key; locale must still be injected for the body.
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          authorId
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual([]);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      expect(hop.resolveToBatch?.keyField).toBe('authorId');
      expect(hop.resolveToBatch?.sourceArgsJsonSelection).toMatch(/\$batch\s*\{\s*authorId/);
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', authorId: 'a1', author: { id: 'a1', name: 'a1:en' } },
        { id: 'b2', authorId: 'a1', author: { id: 'a1', name: 'a1:fr' } },
      ],
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.inputs).toEqual([
      { authorId: 'a1', locale: 'en' },
      { authorId: 'a1', locale: 'fr' },
    ]);
  });

  it('injects nested $batch.<path> { … } leaves for batch body args', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input AuthorRef {
          id: ID!
          name: String!
        }
        type Query {
          lookup(inputs: [AuthorRef!]!): [Author!]!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          lookup: (_root, args: { inputs: Array<{ id: string; name: string }> }) => {
            received.push(args);
            return args.inputs.map(input => ({ id: input.id, name: `N-${input.name}` }));
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          author: Author
        }
        type Author {
          id: ID!
          name: String!
          secret: String
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', author: { id: 'a1', name: 'Ada', secret: 'x' } },
            { id: 'b2', author: { id: 'a2', name: 'Bea', secret: 'y' } },
          ],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          keyField: String
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          profile: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "lookup"
              sourceArgs: "inputs: $batch.author { id name }"
              keyField: "author.id"
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          profile {
            id
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual([]);
    const hop = findResolveToHop(plan.root, 'profile');
    expect(hop?.kind).toBe('BatchFetch');
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', profile: { id: 'a1', name: 'N-Ada' } },
        { id: 'b2', profile: { id: 'a2', name: 'N-Bea' } },
      ],
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.inputs).toEqual([
      { id: 'a1', name: 'Ada' },
      { id: 'a2', name: 'Bea' },
    ]);
  });

  it('infers a join key from a single-field $batch { key } brace', async () => {
    const received: Array<Record<string, any>> = [];
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input AuthorFilter {
          authorId: ID!
        }
        type Query {
          lookup(inputs: [AuthorFilter!]!): [Author!]!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          lookup: (_root, args: { inputs: Array<{ authorId: string }> }) => {
            received.push(args);
            return args.inputs.map(input => ({
              id: input.authorId,
              name: input.authorId.toUpperCase(),
            }));
          },
        },
      },
    });
    const booksSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          books: [Book!]!
        }
        type Book {
          id: ID!
          authorId: ID!
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', authorId: 'a1' },
            { id: 'b2', authorId: 'a2' },
          ],
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        { name: 'Books', schema: booksSchema, executor: createDefaultExecutor(booksSchema) },
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar ResolveToSourceArgs
        directive @resolveTo(
          sourceName: String
          sourceTypeName: String
          sourceFieldName: String
          sourceArgs: ResolveToSourceArgs
          valueKeyField: String
        ) on FIELD_DEFINITION
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "Authors"
              sourceTypeName: "Query"
              sourceFieldName: "lookup"
              sourceArgs: "inputs: $batch { authorId }"
              valueKeyField: "id"
            )
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
    });
    const document = parse(/* GraphQL */ `
      query {
        books {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildStitchPlan(stitched, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual([]);
    const hop = findResolveToHop(plan.root, 'author');
    expect(hop?.kind).toBe('BatchFetch');
    if (hop?.kind === 'BatchFetch') {
      expect(hop.resolveToBatch?.keyField).toBe('authorId');
    }
    const executor = getBackboneExecutorBySchema(stitched);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      books: [
        { id: 'b1', author: { id: 'a1', name: 'A1' } },
        { id: 'b2', author: { id: 'a2', name: 'A2' } },
      ],
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.inputs).toEqual([{ authorId: 'a1' }, { authorId: 'a2' }]);
  });

  it('keeps concrete resultSelection when absorbing overlapping interface hop', async () => {
    // Different resultSelection on interface vs concrete → distinct contract keys →
    // unionAbstractResolveToSelectionsOntoConcrete absorbs selections onto the
    // concrete hop and must rebuild with the concrete mapping (dotted wrap +
    // shared-parent subfields).
    const authorsSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          author(id: ID!): AuthorPayload!
        }
        type AuthorPayload {
          data: AuthorData!
          displayName: String!
        }
        type AuthorData {
          author: Author!
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Query: {
          author: (_root, { id }: { id: string }) => ({
            displayName: `DN-${id}`,
            data: { author: { id, name: `N-${id}` } },
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Authors',
          schema: authorsSchema,
          executor: createDefaultExecutor(authorsSchema),
        },
      ],
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
        }
        interface Alpha {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Book implements Node & Alpha {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          items: [Node!]!
        }
      `,
      resolvers: {
        Query: {
          items: () => [
            { __typename: 'Book', id: 'b1', authorId: 'a1' },
            { __typename: 'Book', id: 'b2', authorId: 'a2' },
          ],
        },
        Node: { __resolveType: (o: { __typename: string }) => o.__typename },
        Alpha: { __resolveType: (o: { __typename: string }) => o.__typename },
      },
    });
    const attachResolveTo = (typeName: string, resultSelection: string) => {
      const type = schema.getType(typeName) as any;
      const field = type?.getFields?.()?.author;
      if (!field) {
        throw new Error(`missing ${typeName}.author`);
      }
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'Authors',
              sourceTypeName: 'Query',
              sourceFieldName: 'author',
              sourceArgs: { id: '{root.authorId}' },
              resultSelection,
            },
          ],
        },
      };
    };
    // Interface mapping differs from concrete so absorb (not same-contract merge) runs.
    attachResolveTo('Alpha', 'name: displayName');
    attachResolveTo('Book', 'data.author');

    // Interface-only `name` vs concrete-only `id` so absorb must keep both
    // exclusive client fields on the concrete hop (not only shared ones).
    const document = parse(/* GraphQL */ `
      query {
        items {
          ... on Alpha {
            author {
              name
            }
          }
          ... on Book {
            author {
              id
            }
          }
        }
      }
    `);
    const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
    const hop = findResolveToHop(plan.root, 'author', 'Book');
    expect(hop?.kind).toBe('Fetch');
    if (hop?.kind === 'Fetch') {
      expect(hop.parentTypeName).toBe('Book');
      expect(hop.resolveToWrite?.resultSelection).toBe('data.author');
      const printed = JSON.stringify(hop.rootField?.selectionSet ?? hop.selectionSet);
      // Concrete dotted wrap must survive absorb; both exclusive fields remain.
      expect(printed).toMatch(/"value":"data"/);
      expect(printed).toMatch(/"value":"author"/);
      expect(printed).toMatch(/"value":"id"/);
      expect(printed).toMatch(/"value":"name"/);
    }
    const executor = getBackboneExecutorBySchema(schema);
    const res = await exec(executor, { document });
    expect(res.errors).toBeUndefined();
    expect(res.data).toEqual({
      items: [{ author: { id: 'a1', name: 'N-a1' } }, { author: { id: 'a2', name: 'N-a2' } }],
    });
  });
});
