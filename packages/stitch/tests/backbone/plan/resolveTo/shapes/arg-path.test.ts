import { parse } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { extractResolveToResultFromSelection } from '../../../../../src/backbone/execute/resolveTo/write';
import { buildQueryPlan, getBackboneExecutorBySchema } from '../../../../../src/backbone/index';
import {
  normalizePrefixedBrackets,
  parseResolveToArgPath,
} from '../../../../../src/backbone/plan/resolveTo/arg/index';
import { remapRootPathsInResolveToTemplates } from '../../../../../src/backbone/plan/resolveTo/deps';
import { applyResolveToJsonSelection } from '../../../../../src/backbone/plan/resolveTo/jsonSelection/index';
import { stitchSchemas } from '../../../../../src/stitchSchemas';
import { exec, findResolveToNode, makeTargetSchema } from './helpers';
import { planTree } from '../../../planTree';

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
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const node = findResolveToNode(planTree(plan), 'complexDataItem');
    expect(node?.kind).toBe('FetchNode');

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
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const node = findResolveToNode(planTree(plan), 'complexDataItem');
    expect(node?.kind).toBe('BatchFetchNode');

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
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(
      new Set([expect.stringContaining('invalid argument path "ids[0" in sourceArgs')]),
    );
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
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const node = findResolveToNode(planTree(plan), 'complexDataItem');
    expect(node?.kind).toBe('FetchNode');
    if (node?.kind === 'FetchNode') {
      expect(node.resolveToWrite?.argsFromFieldArgs).toEqual({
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
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const node = findResolveToNode(planTree(plan), 'complexDataItem');
    expect(node?.kind).toBe('BatchFetchNode');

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
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const node = findResolveToNode(planTree(plan), 'complexDataItem');
    expect(node?.kind).toBe('FetchNode');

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
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const node = findResolveToNode(planTree(plan), 'complexDataItem');
    expect(node?.kind).toBe('BatchFetchNode');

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
