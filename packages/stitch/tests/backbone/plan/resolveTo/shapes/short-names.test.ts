import { parse } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { extractResolveToResultFromSelection } from '../../../../../src/backbone/execute/resolveTo/write';
import { buildStitchPlan, getBackboneExecutorBySchema } from '../../../../../src/backbone/index';
import {
  normalizePrefixedBrackets,
  parseResolveToArgPath,
} from '../../../../../src/backbone/plan/resolveTo/arg/index';
import { remapRootPathsInResolveToTemplates } from '../../../../../src/backbone/plan/resolveTo/deps';
import { applyResolveToJsonSelection } from '../../../../../src/backbone/plan/resolveTo/jsonSelection/index';
import { stitchSchemas } from '../../../../../src/stitchSchemas';
import { exec, findResolveToHop, makeTargetSchema } from './helpers';
import { planTree } from '../../../planTree';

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
    expect(shortPlan.incompleteReasons).toEqual(new Set());
    expect(classicPlan.incompleteReasons).toEqual(new Set());
    const classicHop = findResolveToHop(planTree(classicPlan), 'complexDataItem', 'Target');
    const shortHop = findResolveToHop(planTree(shortPlan), 'complexDataItem', 'Target');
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
    expect(plan.incompleteReasons).toEqual(
      new Set([
        '@resolveTo on field Target.complexDataItem sets both subgraph and sourceName; use one',
      ]),
    );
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
    expect(plan.incompleteReasons).toEqual(
      new Set([
        '@resolveTo on field Target.complexDataItem sets both coordinate and sourceTypeName/sourceFieldName; use one',
      ]),
    );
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
    expect(plan.incompleteReasons).toEqual(
      new Set([
        '@resolveTo on field Target.complexDataItem sets both args and sourceArgs; use one',
      ]),
    );
  });

  it('rejects bare Type, Type.field(arg:), and @directive coordinates', () => {
    for (const coordinate of ['Query', 'Query.complexData(id:)', '@resolveTo']) {
      const schema = makeTargetSchema({
        subgraph: 'Subgraph1',
        coordinate,
      });
      const document = parse('{ targets { id complexDataItem { key } } }');
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual(
        new Set([
          `@resolveTo on field Target.complexDataItem has invalid coordinate "${coordinate}"; expected Type.field`,
        ]),
      );
    }
  });
});
