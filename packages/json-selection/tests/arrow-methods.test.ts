import {
  applyArrowMethod,
  applyArrowMethods,
  ARROW_METHOD_HANDLERS,
  hasArrowMethod,
  splitArrowMethods,
} from '../src/arrow-methods.js';
import {
  applyFallbackOperator,
  needsFallback,
  splitFallbackOperator,
} from '../src/fallback-operators.js';

describe('splitArrowMethods / applyArrowMethods', () => {
  it('peels trailing ->first / ->last / ->size', () => {
    expect(splitArrowMethods('$request.headers.x->first')).toEqual({
      key: '$request.headers.x',
      arrowMethods: ['first'],
    });
    expect(splitArrowMethods('items->size->first')).toEqual({
      key: 'items',
      arrowMethods: ['size', 'first'],
    });
    expect(splitArrowMethods('items->map(@.id)')).toEqual({
      key: 'items->map(@.id)',
      arrowMethods: [],
    });
    // Arg-taking methods stay on the key; peel is no-arg only.
    expect(splitArrowMethods('items->slice(1,2)')).toEqual({
      key: 'items->slice(1,2)',
      arrowMethods: [],
    });
  });

  it('applies first / last / size', () => {
    expect(applyArrowMethods(['first'], [10, 20])).toBe(10);
    expect(applyArrowMethods(['last'], [10, 20])).toBe(20);
    expect(applyArrowMethods(['size'], [10, 20])).toBe(2);
    expect(applyArrowMethods(['size'], { a: 1 })).toBe(1);
    expect(applyArrowMethods(['size'], 'ab')).toBe(2);
    expect(applyArrowMethods(['first', 'size'], [[1, 2], [3]])).toBe(2);
  });

  it('registers the Connectors arrow set used by evalPath', () => {
    for (const name of [
      'first',
      'last',
      'size',
      'slice',
      'split',
      'match',
      'get',
      'entries',
      'filter',
      'ne',
      'eq',
      'has',
      'and',
      'contains',
      'map',
      'joinNotNull',
      'concat',
      'jsonStringify',
      'toString',
    ]) {
      expect(hasArrowMethod(name)).toBe(true);
      expect(typeof ARROW_METHOD_HANDLERS[name]).toBe('function');
    }
    expect(hasArrowMethod('notARealMethod')).toBe(false);
  });

  it('dispatches arg-taking methods through applyArrowMethod', () => {
    expect(applyArrowMethod('slice', [1, 2, 3, 4], '1, 3')).toEqual([2, 3]);
    expect(applyArrowMethod('slice', 'abcd', '1, 3')).toBe('bc');
    expect(applyArrowMethod('entries', { a: 1, b: 2 })).toEqual([
      { key: 'a', value: 1 },
      { key: 'b', value: 2 },
    ]);
    expect(applyArrowMethod('joinNotNull', [1, null, 2], '","')).toBe('1,2');
    expect(applyArrowMethod('jsonStringify', { x: 1 })).toBe('{"x":1}');
    expect(applyArrowMethod('toString', null)).toBe('');
    expect(applyArrowMethod('toString', 9)).toBe('9');
  });
});

describe('evalPath / evalConnectorsVarExpr shared methods', () => {
  it('routes varExpr method chains through evalPath including ->last', async () => {
    const { evalConnectorsExpr, evalConnectorsVarExpr, evalPath } =
      await import('../src/selection.js');
    const vars = {
      args: { ids: [1, null, 2], arr: [10, 20], flag: true, text: 'a,b,c' },
      thisValue: {},
      env: {},
      context: {},
    };
    expect(evalConnectorsVarExpr('$args.ids->joinNotNull(",")', vars)).toBe('1,2');
    expect(evalPath('$args.arr->last', {}, { vars })).toBe(20);
    expect(evalConnectorsVarExpr('$args.arr->last', vars)).toBe(20);
    expect(evalConnectorsVarExpr('$args.flag->jsonStringify()', vars)).toBe('true');
    expect(evalConnectorsVarExpr('$args.arr->toString()', vars)).toBe('10,20');
    expect(evalConnectorsExpr('$args.ids->joinNotNull(",")', vars)).toBe('1,2');
    expect(evalConnectorsExpr('"static"', vars)).toBe('static');
    expect(evalConnectorsExpr("'static'", vars)).toBe('static');
    expect(evalConnectorsExpr('bare', vars)).toBe('bare');
    // Quoted static left operand keeps JSON quotes through jsonStringify.
    expect(evalConnectorsExpr('"mesh"->jsonStringify()', vars)).toBe('"mesh"');
    // Multi-method chain: keep the leading quoted operand through the full chain
    // (last-arrow split must not break the quote check).
    expect(evalConnectorsExpr('"mesh"->toString()->jsonStringify()', vars)).toBe('"mesh"');
    // Whitespace before the first arrow must not strip the leading quoted literal.
    expect(evalConnectorsExpr('"mesh" ->jsonStringify()', vars)).toBe('"mesh"');
    // Arg-taking methods share the same registry as no-arg peel helpers.
    expect(evalPath('$args.arr->slice(1)', {}, { vars })).toEqual([20]);
    expect(evalConnectorsVarExpr('$args.text->split(",")', vars)).toEqual(['a', 'b', 'c']);
    expect(evalPath('$args.arr->contains(10)', {}, { vars })).toBe(true);
    expect(evalPath('$args.arr->map(@->toString())', {}, { vars })).toEqual(['10', '20']);
  });

  it('preserves quoted -> inside variable keys and match-arm $ root for $args', async () => {
    const { evalConnectorsExpr, evalConnectorsVarExpr, evalPath } =
      await import('../src/selection.js');
    const vars = {
      args: { input: { 'a->b': ['x', 'y'] }, flag: true, agent: 'alice' },
      thisValue: {},
      env: {},
      context: {},
    };
    expect(evalPath('$args.input["a->b"]', {}, { vars })).toEqual(['x', 'y']);
    expect(evalConnectorsVarExpr('$args.input["a->b"]->joinNotNull(",")', vars)).toBe('x,y');
    expect(evalConnectorsExpr('$args.flag->match([true, $.agent], [@, "none"])', vars)).toBe(
      'alice',
    );
    expect(evalConnectorsExpr('$({"x":1})', vars)).toEqual({ x: 1 });
  });
});

describe('splitFallbackOperator / applyFallbackOperator', () => {
  it('splits top-level ?? and ?! with quote and depth awareness', () => {
    expect(splitFallbackOperator('$env.API_HOST ?? "localhost"')).toEqual({
      left: '$env.API_HOST',
      op: '??',
      right: '"localhost"',
      opIndex: 14,
    });
    expect(splitFallbackOperator('$args.x ?! null')).toEqual({
      left: '$args.x',
      op: '?!',
      right: 'null',
      opIndex: 8,
    });
    expect(splitFallbackOperator('$env.X ?? "http://localhost:4000"')).toEqual({
      left: '$env.X',
      op: '??',
      right: '"http://localhost:4000"',
      opIndex: 7,
    });
    expect(splitFallbackOperator('$a ?? $b ?? "c"')).toEqual({
      left: '$a',
      op: '??',
      right: '$b ?? "c"',
      opIndex: 3,
    });
    expect(splitFallbackOperator('$(a ?? b)')).toBeNull();
    expect(splitFallbackOperator('$env.API_HOST')).toBeNull();
  });

  it('does not treat a dotted path apostrophe as a string quote', () => {
    expect(splitFallbackOperator('$request.headers.x\'tenant->first ?? "default"')).toEqual({
      left: "$request.headers.x'tenant->first",
      op: '??',
      right: '"default"',
      opIndex: 33,
    });
    expect(splitFallbackOperator('$request.headers[\'x-tenant\'] ?? "default"')).toEqual({
      left: "$request.headers['x-tenant']",
      op: '??',
      right: '"default"',
      opIndex: 29,
    });
  });

  it('applies ?? on null/undefined and ?! only on undefined', () => {
    expect(needsFallback('??', null)).toBe(true);
    expect(needsFallback('??', undefined)).toBe(true);
    expect(needsFallback('??', '')).toBe(false);
    expect(needsFallback('??', 0)).toBe(false);
    expect(needsFallback('?!', null)).toBe(false);
    expect(needsFallback('?!', undefined)).toBe(true);
    expect(applyFallbackOperator('??', null, 'd')).toBe('d');
    expect(applyFallbackOperator('??', 0, 'd')).toBe(0);
    expect(applyFallbackOperator('?!', null, 'd')).toBe(null);
    expect(applyFallbackOperator('?!', undefined, 'd')).toBe('d');
  });
});
