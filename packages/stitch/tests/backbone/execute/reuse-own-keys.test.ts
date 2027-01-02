import { parseSelectionSet } from '@graphql-tools/utils';
import {
  collectEntitiesAtPath,
  collectEntitiesAtPathWithPaths,
  collectEntitiesWithAncestorsAtPath,
} from '../../../src/backbone/execute/entitiesAtPath.js';
import {
  mergeSelectionResponseNames,
  mergeSelectionRootResponseNames,
} from '../../../src/backbone/execute/entityReuse.js';
import { compileFlattenCollector } from '../../../src/backbone/execute/flattenProgram.js';
import { routerDeepMerge } from '../../../src/backbone/execute/leanSchedule.js';
import {
  copyReuseSelection,
  reuseSelectionSatisfiedBy,
} from '../../../src/backbone/execute/reuseSelection.js';
import { copySharedEntityResult } from '../../../src/backbone/execute/sharedResults.js';
import { compileReuseSelection } from '../../../src/backbone/plan/selection/reuse.js';

describe('merge selection response names', () => {
  it('reads an alias as the response name and skips argument names', () => {
    expect(mergeSelectionResponseNames('{ id mergeKey: id }')).toEqual(['id', 'mergeKey']);
    expect(mergeSelectionResponseNames('{ store: depot { ref: code } }')).toEqual(['store', 'ref']);
    expect(mergeSelectionRootResponseNames('{ organization { name: id } }')).toEqual([
      'organization',
    ]);
    expect(mergeSelectionRootResponseNames('{ id: sku organization { name: id } }')).toEqual([
      'id',
      'organization',
    ]);
    expect(mergeSelectionResponseNames('{ id(region: "eu") }')).toEqual(['id']);
    expect(mergeSelectionResponseNames('{ __typename id }')).toEqual(['id']);
    expect(mergeSelectionResponseNames('{ mergeKey\uFEFF: id }')).toEqual(['mergeKey']);
    expect(mergeSelectionRootResponseNames('{ mergeKey\uFEFF: id }')).toEqual(['mergeKey']);
    expect(
      mergeSelectionResponseNames(String.raw`{ id(region: """before \""" after""") next }`),
    ).toEqual(['id', 'next']);
    expect(
      mergeSelectionRootResponseNames(String.raw`{ id(region: """before \""" after""") next }`),
    ).toEqual(['id', 'next']);
  });

  it('finishes a long run of opening parentheses', () => {
    const started = Date.now();
    expect(mergeSelectionResponseNames(`{ id${'('.repeat(20000)} }`)).toEqual(['id']);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('reuse copies own response keys', () => {
  it('copies a __proto__ field without changing the prototype', () => {
    const nested = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(nested, 'polluted', { value: true, enumerable: true });
    const cached = Object.create(null) as Record<string, any>;
    Object.defineProperty(cached, '__proto__', {
      value: nested,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    const parent: Record<string, any> = {};
    copyReuseSelection(parent, cached, {
      leafOnly: false,
      topKeys: [],
      hasArguments: false,
      copyNested: true,
      nodes: [{ kind: 'field', key: '__proto__', args: false, children: [{ kind: 'typename' }] }],
    });
    expect(Object.getPrototypeOf(parent)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(parent, '__proto__')).toBe(true);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(parent['__proto__'], 'polluted')).toBe(true);
  });

  it('copies a __proto__ leaf as an ordinary own property', () => {
    const cached = JSON.parse('{"__proto__": {"polluted": true}, "name": "a"}');
    const parent: Record<string, any> = {};
    copyReuseSelection(parent, cached, {
      leafOnly: true,
      topKeys: ['__proto__', 'name'],
      hasArguments: false,
      nodes: [],
    });
    expect(Object.getPrototypeOf(parent)).toBe(Object.prototype);
    expect(Object.keys(parent)).toEqual(['__proto__', 'name']);
    expect(Object.getOwnPropertyDescriptor(parent, 'name')).toEqual({
      value: 'a',
      enumerable: true,
      writable: true,
      configurable: true,
    });
    expect(parent.polluted).toBeUndefined();
  });

  it.each(['{ toString }', '{ box { constructor } }', '{ ... on Box { valueOf } }'])(
    'does not count an inherited property as present in %s',
    selection => {
      const compiled = compileReuseSelection(parseSelectionSet(selection));
      expect(compiled.plainKeys).toBe(false);
      expect(reuseSelectionSatisfiedBy({ __typename: 'Box', box: {} }, compiled)).toBe(false);
    },
  );

  it('reads and copies ordinary response keys directly', () => {
    const compiled = compileReuseSelection(parseSelectionSet('{ id box { name } }'));
    expect(compiled.plainKeys).toBe(true);
    const cached = { id: '1', box: { name: 'a' } };
    const parent: Record<string, any> = { id: '1' };
    expect(reuseSelectionSatisfiedBy(parent, compiled)).toBe(false);
    expect(reuseSelectionSatisfiedBy(cached, compiled)).toBe(true);
    copyReuseSelection(parent, cached, compiled);
    expect(parent).toEqual(cached);
  });

  it.each([
    ['{ name }', (record: Record<string, any>) => record, (record: Record<string, any>) => record],
    [
      '{ box { name } }',
      (record: Record<string, any>) => ({ box: record }),
      (record: Record<string, any>) => record.box,
    ],
    [
      '{ box { name } }',
      (record: Record<string, any>) => ({ box: [record] }),
      (record: Record<string, any>) => record.box[0],
    ],
  ])('ignores a field inherited from a custom prototype in %s', (selection, wrap, unwrap) => {
    const compiled = compileReuseSelection(parseSelectionSet(selection));
    const parent = wrap(Object.create({ name: 'placeholder' }));
    const cached = wrap({ name: 'correct' });
    expect(reuseSelectionSatisfiedBy(parent, compiled)).toBe(false);
    expect(reuseSelectionSatisfiedBy(cached, compiled)).toBe(true);
    copyReuseSelection(parent, cached, compiled);
    expect(Object.hasOwn(unwrap(parent), 'name')).toBe(true);
    expect(unwrap(parent).name).toBe('correct');
    const empty = wrap({});
    copyReuseSelection(empty, wrap(Object.create({ name: 'placeholder' })), compiled);
    expect(unwrap(empty).name).toBeUndefined();
  });

  it.each(['tags', 'toString'])('copies a scalar list leaf %s of a nested result', key => {
    const compiled = compileReuseSelection(parseSelectionSet(`{ box { ${key} } }`));
    const cached = { box: { [key]: ['a'] } };
    const parent: Record<string, any> = { box: {} };
    copyReuseSelection(parent, cached, { ...compiled, copyNested: true });
    expect(parent.box[key]).toEqual(['a']);
    expect(parent.box[key]).not.toBe(cached.box[key]);
  });

  it('follows a __proto__ path only into an own field', () => {
    const path = ['__proto__'];
    const collect = (data: Record<string, any>) => {
      const compiled: Array<Record<string, any>> = [];
      compileFlattenCollector([path]).collect(data, compiled);
      return [
        collectEntitiesAtPath(data, path),
        collectEntitiesAtPathWithPaths(data, path).map(({ entity }) => entity),
        collectEntitiesWithAncestorsAtPath(data, path).map(({ entity }) => entity),
        compiled,
      ];
    };
    expect(collect({})).toEqual([[], [], [], []]);
    const own = JSON.parse('{"__proto__": {"id": "1"}}');
    expect(collect(own)).toEqual(Array.from({ length: 4 }, () => [own['__proto__']]));
  });

  it('copies scalar lists of a shared result', () => {
    const entity = { tags: ['a'], box: { tags: ['b'] } };
    const copy = copySharedEntityResult(entity);
    routerDeepMerge(copy, { tags: ['c'], box: { tags: ['d'] } });
    expect(copy).toEqual({ tags: ['c'], box: { tags: ['d'] } });
    expect(entity).toEqual({ tags: ['a'], box: { tags: ['b'] } });
  });
});
