import { parse } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { extractResolveToResultFromSelection } from '../../../../../../src/backbone/execute/resolveTo/write';
import { buildStitchPlan, getBackboneExecutorBySchema } from '../../../../../../src/backbone/index';
import {
  normalizePrefixedBrackets,
  parseResolveToArgPath,
} from '../../../../../../src/backbone/plan/resolveTo/arg/index';
import { remapRootPathsInResolveToTemplates } from '../../../../../../src/backbone/plan/resolveTo/deps';
import { applyResolveToJsonSelection } from '../../../../../../src/backbone/plan/resolveTo/jsonSelection/index';
import { stitchSchemas } from '../../../../../../src/stitchSchemas';
import { exec, findResolveToHop, makeTargetSchema } from '../helpers';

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
    expect(plan.incompleteReasons).toEqual(
      new Set([
        '@resolveTo on field Target.complexDataItem specifies a batch join key without keysArg; batch @resolveTo requires keysArg',
      ]),
    );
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
    expect(plan.incompleteReasons).toEqual(
      new Set([
        '@resolveTo on field Target.complexDataItem specifies keysArg without keyField; batch @resolveTo requires a join key',
      ]),
    );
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
    expect(plan.incompleteReasons).toEqual(
      new Set([
        '@resolveTo on field Target.complexDataItem uses $batch in sourceArgs without an unambiguous join key; set keyField, use $batch.<path>, or a single-field $batch { key }',
      ]),
    );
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
    expect(plan.incompleteReasons).toEqual(
      new Set([
        '@resolveTo on field Target.complexDataItem specifies valueKeyField without a batch @resolveTo configuration',
      ]),
    );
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
    expect(plan.incompleteReasons).toEqual(
      new Set([
        '@resolveTo on field Target.complexDataItem uses unsupported interpolation root "parent" in sourceArgs.id (allowed roots: root, args, context, env, info, request)',
        '@resolveTo on field Target.complexDataItem uses unsupported interpolation root "headers" in sourceArgs.tags[0] (allowed roots: root, args, context, env, info, request)',
      ]),
    );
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
    expect(badPlan.incompleteReasons).toEqual(
      new Set([
        '@resolveTo on field Target.complexDataItem has malformed args bracket expression "{args[\'filter\'].ids[}" in sourceArgs.id',
      ]),
    );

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
    expect(goodPlan.incompleteReasons).toEqual(new Set());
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
