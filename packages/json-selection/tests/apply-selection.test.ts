import {
  applyPubSubSelection,
  applySelection,
  pubSubSelectionExtras,
  toPubSubTopicKey,
  type JSONSelectionExtras,
} from '../src/index.js';

function extrasWithArgs(args: Record<string, any> = {}): JSONSelectionExtras {
  return {
    status: 200,
    vars: {
      args,
      thisValue: undefined,
      env: {},
      context: {},
    },
  };
}

const extras = extrasWithArgs();

describe('TJSON @connect selection (Hive Mesh eval)', () => {
  it('$(null) returns null on empty body; bare null is a field path', () => {
    expect(applySelection('$(null)', {}, extras)).toBeNull();
    expect(applySelection('null', {}, extras)).toEqual({ null: undefined });
  });

  it('TJSON bool match encodes true/false as integer 1/0', () => {
    const expr = '$args.enabled->match([true, 1], [false, 0], [@, 0])';
    expect(applySelection(expr, {}, extrasWithArgs({ enabled: true }))).toBe(1);
    expect(applySelection(expr, {}, extrasWithArgs({ enabled: false }))).toBe(0);
  });

  it('TJSON union throw-id discriminator survives shared message fields', () => {
    const sel = `$({
  value: $->get(4)->get("0")->get("tf"),
  __throw_First: $->get(4)->get("1")->ne(null),
  __throw_Second: $->get(4)->get("2")->ne(null),
  message: $($->get(4)->get("1")->ne(null)->match([true, $->get(4)->get("1")->get("rec")->get("1")->get("str")], [@, null]) ?? $->get(4)->get("2")->ne(null)->match([true, $->get(4)->get("2")->get("rec")->get("1")->get("str")], [@, null]))
})`;
    const firstThrown = [1, 'go', 2, 1, { '1': { rec: { '1': { str: 'from-first' } } } }];
    expect(applySelection(sel, firstThrown, extras)).toEqual({
      value: undefined,
      __throw_First: true,
      __throw_Second: false,
      message: 'from-first',
    });
    const secondThrown = [1, 'go', 2, 1, { '2': { rec: { '1': { str: 'from-second' } } } }];
    expect(applySelection(sel, secondThrown, extras)).toEqual({
      value: undefined,
      __throw_First: false,
      __throw_Second: true,
      message: 'from-second',
    });
  });

  it('TJSON union gates shared struct fields on active throw before coalesce', () => {
    // Absent throw still builds `$({ text: undefined })` — without throw-gating that
    // object is non-nullish and `??` would hide the active exception's struct.
    const sel = `$({
  field0: $->get(4)->get("0")->ne(null),
  value: $({
    left: $->get(4)->get("0")->get("rec")->get("1")->get("i32")
  }),
  __throw_First: $->get(4)->get("1")->ne(null),
  __throw_Second: $->get(4)->get("2")->ne(null),
  detail: $($->get(4)->get("1")->ne(null)->match([true, $({
    text: $->get(4)->get("1")->get("rec")->get("1")->get("rec")->get("1")->get("str"),
    code: $->get(4)->get("1")->get("rec")->get("1")->get("rec")->get("2")->get("i32")
  })], [@, null]) ?? $->get(4)->get("2")->ne(null)->match([true, $({
    text: $->get(4)->get("2")->get("rec")->get("1")->get("rec")->get("1")->get("str"),
    code: $->get(4)->get("2")->get("rec")->get("1")->get("rec")->get("2")->get("i32")
  })], [@, null]))
})`;
    const firstThrown = [
      1,
      'go',
      2,
      1,
      { '1': { rec: { '1': { rec: { '1': { str: 'from-first' }, '2': { i32: 7 } } } } } },
    ];
    expect(applySelection(sel, firstThrown, extras)).toEqual({
      field0: false,
      value: {},
      __throw_First: true,
      __throw_Second: false,
      detail: { text: 'from-first', code: 7 },
    });
    const secondThrown = [
      1,
      'go',
      2,
      1,
      { '2': { rec: { '1': { rec: { '1': { str: 'from-second' }, '2': { i32: 9 } } } } } },
    ];
    expect(applySelection(sel, secondThrown, extras)).toEqual({
      field0: false,
      value: {},
      __throw_First: false,
      __throw_Second: true,
      detail: { text: 'from-second', code: 9 },
    });
  });

  it('does not map $() / $-> selection over TJSON array envelopes', () => {
    const envelope = [1, 'divide', 2, 1, { '0': { i32: 5 } }];
    const sel = `$({
  value: $->get(4)->get("0")->get("i32"),
  message: $->get(4)->get("1")->get("rec")->get("1")->get("str")
})`;
    expect(applySelection(sel, envelope, extras)).toEqual({ value: 5 });

    const thrown = [1, 'divide', 2, 1, { '1': { rec: { '1': { str: 'division by zero' } } } }];
    expect(applySelection(sel, thrown, extras)).toEqual({ message: 'division by zero' });
  });

  it('void union ok follows empty result map; throws set message', () => {
    const sel = `$({
  ok: $->get(4)->size->eq(0),
  message: $->get(4)->get("1")->get("rec")->get("1")->get("str")
})`;
    expect(applySelection(sel, [1, 'flush', 2, 1, {}], extras)).toEqual({
      ok: true,
      message: undefined,
    });
    expect(
      applySelection(sel, [1, 'flush', 2, 1, { '1': { rec: { '1': { str: 'boom' } } } }], extras),
    ).toEqual({ ok: false, message: 'boom' });
  });

  it('->concat builds TJSON list envelopes without LitArray spreads', () => {
    const listExtras = extrasWithArgs({ ids: [10, 20] });
    expect(
      applySelection('$([ "i32", $args.ids->size ])->concat($args.ids)', {}, listExtras),
    ).toEqual(['i32', 2, 10, 20]);
  });

  it('keeps trailing subselection on $($args.x) roots', () => {
    const userExtras = extrasWithArgs({ user: { id: 1, name: 'a' } });
    expect(applySelection('$($args.user) { id }', {}, userExtras)).toEqual({ id: 1 });
  });

  it('missing nested object is omitted (GraphQL yields null; not an object of null leaves) (#10198)', () => {
    expect(applySelection('id\naddress { city }', { id: 'bare' }, extras)).toEqual({
      id: 'bare',
    });
    expect(applySelection('$.address { city }', { id: 'bare' }, extras)).toBeNull();
    expect(
      applySelection('address { city }', { id: 'x', address: { city: 'Haifa' } }, extras),
    ).toEqual({ address: { city: 'Haifa' } });
  });

  it('enum match fallback [@, @] passes through null / omits missing left (#10198)', () => {
    const sel = 'terms: terms->match([0, "_0"], [30, "_30"], [60, "_60"], [@, @])';
    expect(applySelection(sel, { id: 'bare' }, extras)).toStrictEqual({});
    expect(applySelection(sel, { terms: 30 }, extras)).toEqual({ terms: '_30' });
    expect(applySelection(sel, { terms: null }, extras)).toEqual({ terms: null });
  });

  it('nullable remapped nested object: null stays, missing omits, populated projects', () => {
    const sel = 'settings: settings->match([null, null], [@, {\n  "postal-code": postal_code\n}])';
    expect(applySelection(sel, { settings: { postal_code: '123' } }, extras)).toEqual({
      settings: { 'postal-code': '123' },
    });
    expect(applySelection(sel, { settings: null }, extras)).toEqual({ settings: null });
    expect(applySelection(sel, {}, extras)).toStrictEqual({});
  });

  it('object match arms keep $ on the enclosing root while bare fields use left', () => {
    const sel = 'out: item->match([@, { sibling: $.sibling, id }])';
    expect(applySelection(sel, { item: { id: 1 }, sibling: 2 }, extras)).toEqual({
      out: { sibling: 2, id: 1 },
    });
  });

  it('clears objectLitRoot when a match arm enters a lone child path', () => {
    // `$.child { id }` must read id from child, not from the match-arm left (`item`).
    const sel = 'out: item->match([@, { $.child { id } }])';
    expect(applySelection(sel, { item: { id: 1 }, child: { id: 2 } }, extras)).toEqual({
      out: { id: 2 },
    });
  });

  it('keeps explicit match defaults when the left value is missing', () => {
    const sel = 'label: missing->match([null, null], [@, $("fallback")])';
    expect(applySelection(sel, {}, extras)).toEqual({ label: 'fallback' });
    // Constant object defaults still evaluate; operand projections / `@` omit.
    expect(
      applySelection('out: missing->match([@, { label: $("fallback") }])', {}, extras),
    ).toEqual({ out: { label: 'fallback' } });
    // Enclosing-root paths in object defaults remain when left is missing.
    expect(
      applySelection(
        'out: missing->match([@, { label: $("fallback"), name: $.name }])',
        { name: 'from-root' },
        extras,
      ),
    ).toEqual({ out: { label: 'fallback', name: 'from-root' } });
    expect(
      applySelection('out: missing->match([@, { name: $.name }])', { name: 'from-root' }, extras),
    ).toEqual({ out: { name: 'from-root' } });
    expect(
      applySelection(
        'out: missing->match([@, { name: $["name"] }])',
        { name: 'from-root' },
        extras,
      ),
    ).toEqual({ out: { name: 'from-root' } });
    // Quoted field shorthands are operand projections (omit when left is missing).
    expect(
      applySelection(
        'out: missing->match([@, { name: $.name, "id" }])',
        { name: 'root-name', id: 99 },
        extras,
      ),
    ).toStrictEqual({});
    expect(applySelection('n: missing->match([@, @])', {}, extras)).toStrictEqual({});
    expect(applySelection('n: missing->match([@, { id }])', {}, extras)).toStrictEqual({});
  });

  it('enum match with [@,@] passthrough remaps JSON enum and keeps sibling Int', () => {
    const sel = 'code: code->match([30, "_30"], [@, @])';
    expect(applySelection(sel, { code: 30 }, extras)).toEqual({ code: '_30' });
    expect(applySelection(sel, { code: 7 }, extras)).toEqual({ code: 7 });
  });

  it('match null arm does not treat string "null" as JSON null', () => {
    const sel =
      '... $(id ?? null)->match([null, { __typename: $("Error"), errorCode }], [@, { __typename: $("Customer"), id }])';
    expect(applySelection(sel, { id: 'null' }, extras)).toEqual({
      __typename: 'Customer',
      id: 'null',
    });
    expect(applySelection(sel, { errorCode: 400 }, extras)).toEqual({
      __typename: 'Error',
      errorCode: 400,
    });
  });

  it('preserves match @ wildcard inside map element rewrite', () => {
    const items = [{ code: 2 }];
    expect(
      applySelection('$.items->map(@.code->match([1, "one"], [@, "other"]))', { items }, extras),
    ).toEqual(['other']);
  });

  it('rewrites element @ inside ordinary lit arrays (not match arms)', () => {
    expect(applySelection('$.items->map(@->[@])', { items: [7] }, extras)).toEqual([[7]]);
  });

  it('keeps $ as the enclosing root inside map and filter args', () => {
    const payload = {
      title: 'root-title',
      items: [{ name: 'a' }, { name: 'b' }],
      users: [{ active: true }, { active: false }],
    };
    expect(applySelection('$.items->map({ n: @.name, t: $.title })', payload, extras)).toEqual([
      { n: 'a', t: 'root-title' },
      { n: 'b', t: 'root-title' },
    ]);
    expect(applySelection('$.items->map($.title)', payload, extras)).toEqual([
      'root-title',
      'root-title',
    ]);
    expect(applySelection('$.users->filter($.title)', payload, extras)).toEqual([
      { active: true },
      { active: false },
    ]);
    expect(applySelection('$.users->filter(@.active)', payload, extras)).toEqual([
      { active: true },
    ]);
    // `$(@.…)` and `@["…"]` must resolve against the bound element, not as literals.
    expect(applySelection('$.items->map($(@.name))', payload, extras)).toEqual(['a', 'b']);
    expect(applySelection('$.users->filter(@["active"])', payload, extras)).toEqual([
      { active: true },
    ]);
    expect(
      applySelection(
        '$.items->map(@.code->match([200, @.name]))',
        { items: [{ code: 200, name: 'ok' }] },
        extras,
      ),
    ).toEqual(['ok']);
    // `@.path` match keys compare against the left value; bare `@` stays the fallback.
    expect(
      applySelection(
        '$.items->map(@.code->match([@.expected, "yes"], [@, "no"]))',
        {
          items: [
            { code: 1, expected: 1 },
            { code: 2, expected: 9 },
          ],
        },
        extras,
      ),
    ).toEqual(['yes', 'no']);
    expect(
      applySelection(
        '$.items->filter(@.code->match([@.expected, true], [@, false]))',
        {
          items: [
            { code: 1, expected: 1 },
            { code: 2, expected: 9 },
          ],
        },
        extras,
      ),
    ).toEqual([{ code: 1, expected: 1 }]);
  });

  it('struct union field0 is false when reply has no success field', () => {
    const sel = `$({
  field0: $->get(4)->get("0")->ne(null),
  value: $({
    left: $->get(4)->get("0")->get("rec")->get("1")->get("i32")
  }),
  __throw_DivByZero: $->get(4)->get("1")->ne(null),
  message: $->get(4)->get("1")->get("rec")->get("1")->get("str")
})`;
    const thrown = [1, 'divide', 2, 1, { '1': { rec: { '1': { str: 'division by zero' } } } }];
    expect(applySelection(sel, thrown, extras)).toEqual({
      field0: false,
      value: {},
      __throw_DivByZero: true,
      message: 'division by zero',
    });
  });

  it('list/set success inside match uses ->map expression, not trailing braces', () => {
    // Apache TJSON list-of-struct: elements are bare field maps (no per-element `rec`).
    const reply = [
      1,
      'items',
      2,
      1,
      {
        '0': {
          lst: [
            'rec',
            2,
            { '1': { i32: 1 }, '2': { str: 'a' } },
            { '1': { i32: 2 }, '2': { str: 'b' } },
          ],
        },
      },
    ];
    const gatedMap = `$({
  value: $($->get(4)->get("0")->ne(null)->match([true, $->get(4)->get("0")->get("lst")->slice(2)->map(@->{ left: @->get("1")->get("i32"), text: @->get("2")->get("str") })], [@, null])),
  __throw_Boom: $->get(4)->get("1")->ne(null)
})`;
    expect(applySelection(gatedMap, reply, extras)).toEqual({
      value: [
        { left: 1, text: 'a' },
        { left: 2, text: 'b' },
      ],
      __throw_Boom: false,
    });
    // Trailing NamedSelection braces inside match do not project list elements.
    const gatedBraced = `$({
  value: $($->get(4)->get("0")->ne(null)->match([true, $->get(4)->get("0")->get("lst")->slice(2) { left: $->get("1")->get("i32") }], [@, null]))
})`;
    expect(applySelection(gatedBraced, reply, extras)).toEqual({});
  });

  it('nested list-of-struct fields project via ->map from @', () => {
    const reply = [
      1,
      'items',
      2,
      1,
      {
        '0': {
          lst: [
            'rec',
            1,
            {
              '1': { i32: 10 },
              '2': { lst: ['rec', 2, { '1': { i32: 7 } }, { '1': { i32: 9 } }] },
            },
          ],
        },
      },
    ];
    const sel = `$({
  value: $($->get(4)->get("0")->ne(null)->match([true, $->get(4)->get("0")->get("lst")->slice(2)->map(@->{ left: @->get("1")->get("i32"), children: @->get("2")->get("lst")->slice(2)->map(@->{ n: @->get("1")->get("i32") }) })], [@, null]))
})`;
    expect(applySelection(sel, reply, extras)).toEqual({
      value: [{ left: 10, children: [{ n: 7 }, { n: 9 }] }],
    });
  });

  it('gates success value/ok so exception fields with the same name cannot clobber', () => {
    // Success + exception both emit `value` / `ok` — one LitObject key, gated then `??`.
    const valueSel = `$({
  field0: $->get(4)->get("0")->ne(null),
  value: $($->get(4)->get("0")->ne(null)->match([true, $({
    left: $->get(4)->get("0")->get("rec")->get("1")->get("i32")
  })], [@, null]) ?? $->get(4)->get("1")->ne(null)->match([true, $->get(4)->get("1")->get("rec")->get("1")->get("str")], [@, null])),
  __throw_ValueBoom: $->get(4)->get("1")->ne(null)
})`;
    expect(
      applySelection(valueSel, [1, 'go', 2, 1, { '0': { rec: { '1': { i32: 42 } } } }], extras),
    ).toEqual({
      field0: true,
      value: { left: 42 },
      __throw_ValueBoom: false,
    });
    expect(
      applySelection(
        valueSel,
        [1, 'go', 2, 1, { '1': { rec: { '1': { str: 'from-boom' } } } }],
        extras,
      ),
    ).toEqual({
      field0: false,
      value: 'from-boom',
      __throw_ValueBoom: true,
    });

    const okSel = `$({
  ok: $($->get(4)->size->eq(0)->match([true, true], [@, null]) ?? $->get(4)->get("1")->ne(null)->match([true, $->get(4)->get("1")->get("rec")->get("1")->get("tf")], [@, null])),
  __throw_OkBoom: $->get(4)->get("1")->ne(null)
})`;
    expect(applySelection(okSel, [1, 'flush', 2, 1, {}], extras)).toEqual({
      ok: true,
      __throw_OkBoom: false,
    });
    expect(
      applySelection(okSel, [1, 'flush', 2, 1, { '1': { rec: { '1': { tf: 1 } } } }], extras),
    ).toEqual({
      ok: 1,
      __throw_OkBoom: true,
    });
  });

  it('void+throws isSuccess: empty result succeeds; declared throw fails', () => {
    const isSuccess = '$->get(2)->eq(2)->and($->get(4)->size->eq(0))';
    expect(applySelection(isSuccess, [1, 'flush', 2, 1, {}], extras)).toBe(true);
    expect(
      applySelection(
        isSuccess,
        [1, 'flush', 2, 1, { '1': { rec: { '1': { str: 'boom' } } } }],
        extras,
      ),
    ).toBe(false);
  });

  it('scalar union success and throw-id paths', () => {
    const sel = `$({
  value: $->get(4)->get("0")->get("tf"),
  __throw_First: $->get(4)->get("1")->ne(null),
  __throw_Second: $->get(4)->get("2")->ne(null),
  message: $->get(4)->get("2")->get("rec")->get("1")->get("str")
})`;
    expect(applySelection(sel, [1, 'go', 2, 1, { '0': { tf: 1 } }], extras)).toEqual({
      value: 1,
      __throw_First: false,
      __throw_Second: false,
      message: undefined,
    });
    expect(
      applySelection(sel, [1, 'go', 2, 1, { '2': { rec: { '1': { str: 'x' } } } }], extras),
    ).toEqual({
      value: undefined,
      __throw_First: false,
      __throw_Second: true,
      message: 'x',
    });
  });

  it('quoted "(" in a key does not hide ->get', () => {
    expect(
      applySelection(
        '$args.records["("]->get("id")',
        {},
        extrasWithArgs({ records: { '(': { id: 7 } } }),
      ),
    ).toBe(7);
  });

  it('filter and projection still run when a quoted "{}" appears earlier', () => {
    expect(
      applySelection(
        '$.items->filter(@.value->eq("{}")) { id }',
        {
          items: [
            { id: 1, value: '{}' },
            { id: 2, value: 'x' },
          ],
        },
        extras,
      ),
    ).toEqual([{ id: 1 }]);
  });

  it('raw apostrophe in an unquoted get arg does not break a following ->get', () => {
    const root = { records: { "O'Reilly": { id: 7 } } };
    expect(applySelection(`$.records->get(O'Reilly)->get("id")`, root, extras)).toBe(7);
  });

  it('raw apostrophe in an unquoted bracket key does not hide ->get', () => {
    const root = { records: { "O'Reilly": { id: 7 } } };
    expect(applySelection(`$.records[O'Reilly]->get("id")`, root, extras)).toBe(7);
  });

  it('quoted ")" object value does not hide a following ->get', () => {
    expect(applySelection('$({"message":")"})->get("message")', {}, extras)).toBe(')');
  });

  it('quoted ")" after ?? does not hide ->size', () => {
    expect(applySelection('$($.missing ?? ")")->size', {}, extras)).toBe(1);
  });

  it('quoted ")" after ?! does not hide ->size', () => {
    expect(applySelection('$($.missing ?! ")")->size', {}, extras)).toBe(1);
  });

  it("single-quoted ')' after ?? does not hide ->size", () => {
    expect(applySelection("$($.missing ?? ')')->size", {}, extras)).toBe(1);
  });

  it("single-quoted ')' after ?! does not hide ->size", () => {
    expect(applySelection("$($.missing ?! ')')->size", {}, extras)).toBe(1);
  });
});

describe('toPubSubTopicKey', () => {
  it('joins header value lists like embedded interpolation', () => {
    expect(toPubSubTopicKey('plain')).toBe('plain');
    expect(toPubSubTopicKey(['acme', 'beta'])).toBe('acme, beta');
    expect(toPubSubTopicKey(null)).toBe('');
    expect(toPubSubTopicKey('')).toBe('');
    expect(toPubSubTopicKey({ id: 1 })).toBe('{"id":1}');
    expect(toPubSubTopicKey(7)).toBe('7');
  });

  it('keeps unresolved undefined distinct from explicit empty string', () => {
    expect(toPubSubTopicKey(undefined)).toBeUndefined();
  });
});

describe('applyPubSubSelection', () => {
  it('maps payload with bare paths and $args; $this is GraphQL parent not payload', () => {
    const payload = { id: '1', name: 'Lamp' };
    const parent = { tenantId: 'acme', role: 'admin' };
    const extras = pubSubSelectionExtras({
      thisValue: parent,
      args: { id: '1' },
    });
    expect(extras.vars?.args).toEqual({ id: '1' });
    expect(extras.vars?.thisValue).toEqual(parent);
    expect(
      applyPubSubSelection('id title: name', payload, {
        thisValue: parent,
        args: { id: '1' },
      }),
    ).toEqual({ id: '1', title: 'Lamp' });
    expect(
      applyPubSubSelection('id tenant: $this.tenantId argId: $args.id', payload, {
        thisValue: parent,
        args: { id: '1' },
      }),
    ).toEqual({ id: '1', tenant: 'acme', argId: '1' });
  });

  it('defaults $this to {} when GraphQL parent is omitted', () => {
    const extras = pubSubSelectionExtras({ args: { id: '1' } });
    expect(extras.vars?.thisValue).toEqual({});
    expect(applyPubSubSelection('id missing: $this.x', { id: '1' }, { args: { id: '1' } })).toEqual(
      { id: '1', missing: undefined },
    );
  });

  it('preserves legacy pubSubSelectionExtras(payload, opts) env override', () => {
    const payload = { id: '1' };
    const allowlist = { ONLY: 'yes' };
    const extras = pubSubSelectionExtras(payload, { env: allowlist, args: { id: '1' } });
    expect(extras.vars?.thisValue).toEqual(payload);
    expect(extras.vars?.env).toEqual(allowlist);
    expect(extras.vars?.env).not.toBe(process.env);
  });

  it('treats one-arg payload objects as payload, not as opts', () => {
    const payload = { id: '1', env: 'prod', args: 'nope' };
    const extras = pubSubSelectionExtras(payload);
    expect(extras.vars?.thisValue).toEqual(payload);
    expect(extras.vars?.args).toEqual({});
    expect(extras.vars?.env).not.toBe('prod');
  });

  it('applyPubSubSelection keeps typed opts with extra metadata keys', () => {
    const payload = { id: '1', name: 'Lamp' };
    const parent = { tenantId: 'acme' };
    const allowlist = { ONLY: 'yes' };
    expect(
      applyPubSubSelection(
        'id tenant: $this.tenantId argId: $args.id',
        payload,
        // Extra own key must not trigger legacy payload classification.
        {
          thisValue: parent,
          args: { id: '1' },
          env: allowlist,
          info: {},
        } as Parameters<typeof applyPubSubSelection>[2],
      ),
    ).toEqual({ id: '1', tenant: 'acme', argId: '1' });
  });
});

describe('match-arm path + object subselection', () => {
  it('applies renamed nests on $.path { alias: raw } match arms', () => {
    const sel =
      'detail: $status->match([200, $.detail { id: raw }], [500, $.detail], [@, $.detail])';
    expect(applySelection(sel, { detail: { raw: 'a' } }, { ...extras, status: 200 })).toEqual({
      detail: { id: 'a' },
    });
    expect(applySelection(sel, { detail: 'boom' }, { ...extras, status: 500 })).toEqual({
      detail: 'boom',
    });
  });

  it('applies $args.input { remap } inside match present arms', () => {
    const sel =
      'body: $args.input->match([null, null], [@, $args.input { terms: terms->match(["_30", 30], [@, @]) }])';
    expect(applySelection(sel, {}, extrasWithArgs({ input: { terms: '_30' } }))).toEqual({
      body: { terms: 30 },
    });
    expect(applySelection(sel, {}, extrasWithArgs({ input: null }))).toEqual({ body: null });
  });

  it('applies $->get("key") { nest } object getter arms', () => {
    const sel =
      'detail: $status->match([200, $->get("detail-key") { id: raw }], [500, $->get("detail-key")], [@, $->get("detail-key")])';
    expect(applySelection(sel, { 'detail-key': { raw: 'a' } }, { ...extras, status: 200 })).toEqual(
      { detail: { id: 'a' } },
    );
    expect(applySelection(sel, { 'detail-key': 'boom' }, { ...extras, status: 500 })).toEqual({
      detail: 'boom',
    });
  });

  it('match arms keep quoted keys that contain brackets', () => {
    const expr = 'status->match(["[pending", "PENDING"], ["ok", "OK"], [@, @])';
    expect(applySelection(`v: ${expr}`, { status: '[pending' }, extras)).toEqual({
      v: 'PENDING',
    });
    expect(applySelection(`v: ${expr}`, { status: 'ok' }, extras)).toEqual({ v: 'OK' });
  });
});
