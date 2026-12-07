import {
  getRequestHeaderValues,
  headerValuesFromPlainObject,
  Interpolator,
  resolveIncomingHeaderFromContext,
  stringInterpolator,
  toConnectPathTemplate,
} from '../src/index.js';

describe('parseInterpolationStrings', () => {
  it('interpolates falsy values', () => {
    const context = { boolean: false, number: 0, string: '' };
    const tmpl = 'false: {boolean}, 0: {number}, string: {string}';
    const result = stringInterpolator.parse(tmpl, context);
    expect(result).toBe('false: false, 0: 0, string: ');
  });

  it('returns object directly when entire string is a placeholder', () => {
    const context = { user: { name: 'John', age: 30 } };
    const result = stringInterpolator.parse('{user}', context);
    expect(result).toEqual({ name: 'John', age: 30 });
  });

  it('returns array directly when entire string is a placeholder', () => {
    const context = { items: [1, 2, 3] };
    const result = stringInterpolator.parse('{items}', context);
    expect(result).toEqual([1, 2, 3]);
  });

  it('JSON stringifies object when embedded in a larger string', () => {
    const context = { user: { name: 'John' } };
    const result = stringInterpolator.parse('User: {user}', context);
    expect(result).toBe('User: {"name":"John"}');
  });

  it('JSON stringifies array when embedded in a larger string', () => {
    const context = { items: [1, 2, 3] };
    const result = stringInterpolator.parse('Items: {items}', context);
    expect(result).toBe('Items: [1,2,3]');
  });
  it('returns undefined when entire string is a placeholder for undefined', () => {
    const context = {};
    const result = stringInterpolator.parse('{missing}', context);
    expect(result).toBeUndefined();
  });
  it('returns true when entire string is a placeholder', () => {
    const context = { flag: true };
    const result = stringInterpolator.parse('{flag}', context);
    expect(result).toBe(true);
  });
  it('returns false when entire string is a placeholder', () => {
    const context = { flag: false };
    const result = stringInterpolator.parse('{flag}', context);
    expect(result).toBe(false);
  });
  it('returns the float when entire string is a placeholder', () => {
    const context = { n: 1.5 };
    const result = stringInterpolator.parse('{n}', context);
    expect(result).toBe(1.5);
  });
  it('returns the integer when entire string is a placeholder', () => {
    const context = { n: 42 };
    const result = stringInterpolator.parse('{n}', context);
    expect(result).toBe(42);
  });
  it('returns the bigint when entire string is a placeholder', () => {
    const n = BigInt(9007199254740991);
    const context = { n };
    const result = stringInterpolator.parse('{n}', context);
    expect(result).toBe(BigInt(9007199254740991));
  });
  it('does not treat empty strings as falsy', () => {
    const emptyStr = '';
    const context = { emptyStr };
    const result = stringInterpolator.parse('{emptyStr}', context);
    expect(result).toBe(emptyStr);
  });

  it('path_head / path_rest split Type/id references on the first slash', () => {
    const context = { root: { reference: 'Patient/16020' } };
    expect(stringInterpolator.parse('{root.reference|path_head}', context)).toBe('Patient');
    expect(stringInterpolator.parse('{root.reference|path_rest}', context)).toBe('16020');
    expect(
      stringInterpolator.parse('{root.reference|path_head}', { root: { reference: 'Device' } }),
    ).toBe('Device');
    expect(
      stringInterpolator.parse('{root.reference|path_rest}', { root: { reference: 'Device' } }),
    ).toBe('');
  });

  it('resolves root. before this. for method chains when both exist', () => {
    const data = {
      root: { reference: 'Patient/1' },
      this: { reference: 'Other/9' },
    };
    expect(stringInterpolator.parse('{root.reference}', data)).toBe('Patient/1');
    expect(stringInterpolator.parse('{root.reference->split("/")->get(0)}', data)).toBe('Patient');
  });

  it('keeps arrows inside quoted keys as property lookups', () => {
    const data = {
      user: { 'a->b': ['x'] },
    };
    expect(stringInterpolator.parse('{user["a->b"]->first}', data)).toBe('x');
  });

  it('supports $env and $args aliases alongside env and args', () => {
    const data = {
      env: { API_HOST: 'api.example.com', TOKEN: 'secret' },
      args: { id: '42', count: 0, nested: { key: 'val' }, 'a.b': 'bracketed' },
    };
    expect(stringInterpolator.parse('https://{$env.API_HOST}/users/{$args.id}', data)).toBe(
      'https://api.example.com/users/42',
    );
    expect(stringInterpolator.parse('https://{env.API_HOST}/users/{args.id}', data)).toBe(
      'https://api.example.com/users/42',
    );
    expect(stringInterpolator.parse('http://{$env.MISSING:localhost}:4000', data)).toBe(
      'http://localhost:4000',
    );
    expect(stringInterpolator.parse('http://{env.MISSING:localhost}:4000', data)).toBe(
      'http://localhost:4000',
    );
    expect(stringInterpolator.parse('{$env.TOKEN|uppercase}', data)).toBe('SECRET');
    expect(stringInterpolator.parse('{$args.count}', data)).toBe(0);
    expect(stringInterpolator.parse('{$args.nested.key}', data)).toBe('val');
    expect(stringInterpolator.parse("{$args['a.b']}", data)).toBe('bracketed');
    expect(stringInterpolator.parse('{$args}', data)).toEqual(data.args);
    expect(stringInterpolator.parse('{$env.MISSING}', data)).toBeUndefined();
    expect(
      stringInterpolator.parse('{$env.X}', { $env: { X: 'explicit' }, env: { X: 'fallback' } }),
    ).toBe('explicit');
  });

  it('supports $config and $batch aliases alongside config and batch', () => {
    const data = {
      config: { tenant: 'acme', apiKey: 'secret', nested: { key: 'val' }, 'a.b': 'bracketed' },
      batch: { ids: ['1', '2'] },
    };
    expect(stringInterpolator.parse('/{$config.tenant}/items', data)).toBe('/acme/items');
    expect(stringInterpolator.parse('/{config.tenant}/items', data)).toBe('/acme/items');
    expect(stringInterpolator.parse('{$config.apiKey}', data)).toBe('secret');
    expect(stringInterpolator.parse('{$config.nested.key}', data)).toBe('val');
    expect(stringInterpolator.parse("{$config['a.b']}", data)).toBe('bracketed');
    expect(stringInterpolator.parse('{$config}', data)).toEqual(data.config);
    expect(stringInterpolator.parse('{$batch.ids->first}', data)).toBe('1');
    expect(stringInterpolator.parse('{batch.ids->size}', data)).toBe(2);
    expect(stringInterpolator.parse('{$config.MISSING}', data)).toBeUndefined();
    expect(
      stringInterpolator.parse('{$config.X}', {
        $config: { X: 'explicit' },
        config: { X: 'fallback' },
      }),
    ).toBe('explicit');
  });

  it('supports $context and $this aliases alongside context and root', () => {
    const data = {
      context: { locale: 'tr', headers: { 'x-tenant': 'acme' }, 'a.b': 'bracketed' },
      root: { id: '42', nested: { key: 'val' }, 'a.b': 'from-root' },
    };
    expect(stringInterpolator.parse('locale={$context.locale}', data)).toBe('locale=tr');
    expect(stringInterpolator.parse('locale={context.locale}', data)).toBe('locale=tr');
    expect(stringInterpolator.parse('id={$this.id}', data)).toBe('id=42');
    expect(stringInterpolator.parse('id={root.id}', data)).toBe('id=42');
    expect(stringInterpolator.parse('{$this.nested.key}', data)).toBe('val');
    expect(stringInterpolator.parse('{$context.headers.x-tenant}', data)).toBe('acme');
    expect(stringInterpolator.parse('{$context["a.b"]}', data)).toBe('bracketed');
    expect(stringInterpolator.parse('{$this["a.b"]}', data)).toBe('from-root');
    expect(stringInterpolator.parse('{$this}', data)).toEqual(data.root);
    expect(stringInterpolator.parse('{$context}', data)).toEqual(data.context);
    expect(stringInterpolator.parse('{$this.MISSING}', data)).toBeUndefined();
    expect(stringInterpolator.parse('{$context.MISSING}', data)).toBeUndefined();
    expect(
      stringInterpolator.parse('{$context.X}', {
        $context: { X: 'explicit' },
        context: { X: 'fallback' },
      }),
    ).toBe('explicit');
    expect(
      stringInterpolator.parse('{$this.X}', {
        $this: { X: 'explicit' },
        root: { X: 'fallback' },
      }),
    ).toBe('explicit');
  });

  it('supports {$request.headers.*} as value lists with ->first / ->last / ->size', () => {
    const fetchHeaders = new Headers();
    fetchHeaders.set('Authorization', 'Bearer tok');
    fetchHeaders.set('X-Tenant', 'acme');
    const data = {
      context: {
        request: { headers: fetchHeaders },
      },
    };
    // Bare placeholder returns the multi-value array; embedded joins with ", ".
    expect(stringInterpolator.parse('{$request.headers.authorization}', data)).toEqual([
      'Bearer tok',
    ]);
    expect(stringInterpolator.parse('auth={$request.headers.authorization}', data)).toBe(
      'auth=Bearer tok',
    );
    expect(stringInterpolator.parse('tenant={$request.headers.X-Tenant}', data)).toBe(
      'tenant=acme',
    );
    expect(stringInterpolator.parse("{$request.headers['x-tenant']->first}", data)).toBe('acme');
    expect(stringInterpolator.parse('{$request.headers.missing}', data)).toEqual([]);
    expect(stringInterpolator.parse('{$request.headers.missing->first}', data)).toBeUndefined();
    expect(stringInterpolator.parse('tenant={$request.headers.missing->first:anon}', data)).toBe(
      'tenant=anon',
    );
    expect(
      stringInterpolator.parse('{$request.headers.authorization->first|uppercase}', data),
    ).toBe('BEARER TOK');

    const legacy = {
      context: {
        headers: {
          Authorization: 'legacy-tok',
          'X-List': ['first', 'second'],
        },
      },
    };
    expect(stringInterpolator.parse('{$request.headers.authorization}', legacy)).toEqual([
      'legacy-tok',
    ]);
    // Empty Fetch Headers must not hide plain context.headers (gateway inject).
    expect(
      stringInterpolator.parse('{$request.headers.authorization->first}', {
        context: {
          request: { headers: new Headers() },
          headers: { authorization: 'from-plain' },
        },
      }),
    ).toBe('from-plain');
    expect(stringInterpolator.parse('{$request.headers.x-list}', legacy)).toEqual([
      'first',
      'second',
    ]);
    expect(stringInterpolator.parse('list={$request.headers.x-list}', legacy)).toBe(
      'list=first, second',
    );
    expect(stringInterpolator.parse('{$request.headers.x-list->first}', legacy)).toBe('first');
    expect(stringInterpolator.parse('{$request.headers.x-list->last}', legacy)).toBe('second');
    expect(stringInterpolator.parse('{$request.headers.x-list->size}', legacy)).toBe(2);
    expect(stringInterpolator.parse('{$request.headers.AUTHORIZATION->first}', legacy)).toBe(
      'legacy-tok',
    );

    expect(
      stringInterpolator.parse('{$request.headers.authorization}', {
        $request: { headers: { authorization: 'explicit' } },
        context: { request: { headers: fetchHeaders } },
      }),
    ).toEqual(['explicit']);

    // Unprefixed `request.headers` matches `$request.headers` (validation + execution).
    expect(stringInterpolator.parse('{request.headers.authorization->first}', data)).toBe(
      'Bearer tok',
    );
    // Whole-string `:default` after `->first` on a missing header.
    expect(stringInterpolator.parse('{$request.headers.missing->first:anon}', data)).toBe('anon');
    // Adjacent placeholders: missing list clears to empty, remaining list still joins.
    expect(
      stringInterpolator.parse('{$request.headers.missing}{$request.headers.x-list}', legacy),
    ).toBe('first, second');
    // Replacement values with `$&` stay literal (callback replace).
    expect(
      stringInterpolator.parse('token={$request.headers.x-token}', {
        context: { headers: { 'x-token': '$&' } },
      }),
    ).toBe('token=$&');
    // Inserted values that look like placeholders are not reprocessed.
    expect(
      stringInterpolator.parse('{$request.headers.x-first}|{$request.headers.x-second}', {
        context: {
          headers: {
            'x-first': '{$request.headers.x-second}',
            'x-second': 'B',
          },
        },
      }),
    ).toBe('{$request.headers.x-second}|B');
    // Missing `->first` + modifier must not leak the lookup key into the embed.
    expect(
      stringInterpolator.parse('tenant={$request.headers.x-missing->first|uppercase}', data),
    ).toBe('tenant=');
    // `#` inside a quoted header name is not a JSON Pointer split.
    expect(
      stringInterpolator.parse("{$request.headers['x#tenant']->first}", {
        context: { headers: { 'x#tenant': 'acme' } },
      }),
    ).toBe('acme');
    // Genuine JSON Pointer after a dotted header name still works.
    expect(stringInterpolator.parse('{$request.headers.x-list#/0}', legacy)).toBe('first');
    // Apostrophe in a dotted header name does not open quote state; `#/0` still splits.
    expect(
      stringInterpolator.parse("{$request.headers.x'tenant#/0}", {
        context: { headers: { "x'tenant": ['acme'] } },
      }),
    ).toBe('acme');
    // Apostrophe inside double-quoted brackets (name also has a dot).
    expect(
      stringInterpolator.parse('{$request.headers["x\'tenant.example"]->first}', {
        context: { headers: { "x'tenant.example": 'acme' } },
      }),
    ).toBe('acme');
  });

  it('keeps sole-placeholder null before :default', () => {
    expect(stringInterpolator.parse('{context.value:fallback}', { context: { value: null } })).toBe(
      null,
    );
    expect(
      stringInterpolator.parse('{context.value:fallback}', { context: { value: undefined } }),
    ).toBe('fallback');
  });

  it('supports ?? and ?! fallbacks in braced templates', () => {
    const data = {
      env: { API_HOST: 'api.example.com', EMPTY: '', ZERO: '0' },
      args: { count: 0, flag: false, nullable: null },
      context: {
        headers: {
          'x-tenant': 'acme',
          'x-list': ['first', 'second'],
        },
      },
    };

    expect(stringInterpolator.parse('{$env.API_HOST ?? "localhost"}', data)).toBe(
      'api.example.com',
    );
    expect(stringInterpolator.parse('{$env.MISSING ?? "localhost"}', data)).toBe('localhost');
    expect(stringInterpolator.parse('host={$env.MISSING ?? "localhost"}', data)).toBe(
      'host=localhost',
    );
    expect(stringInterpolator.parse('{$env.MISSING ?? "http://localhost:4000"}', data)).toBe(
      'http://localhost:4000',
    );
    expect(stringInterpolator.parse('{$env.EMPTY ?? "fallback"}', data)).toBe('');
    expect(stringInterpolator.parse('{$args.count ?? 7}', data)).toBe(0);
    expect(stringInterpolator.parse('{$args.flag ?? true}', data)).toBe(false);

    // `??` falls back on null; `?!` keeps explicit null.
    expect(stringInterpolator.parse('{$args.nullable ?? "default"}', data)).toBe('default');
    expect(stringInterpolator.parse('{$args.nullable ?! "default"}', data)).toBe(null);
    expect(stringInterpolator.parse('{$args.missing ?! "default"}', data)).toBe('default');

    expect(stringInterpolator.parse('{$request.headers.x-tenant->first ?? "default"}', data)).toBe(
      'acme',
    );
    expect(stringInterpolator.parse('{$request.headers.missing->first ?? "default"}', data)).toBe(
      'default',
    );
    expect(stringInterpolator.parse('{$request.headers.missing->first ?! "default"}', data)).toBe(
      'default',
    );

    // Nested fallbacks and path RHS.
    expect(stringInterpolator.parse('{$env.MISSING ?? $env.API_HOST ?? "localhost"}', data)).toBe(
      'api.example.com',
    );
    expect(stringInterpolator.parse('{$env.MISSING ?? $env.API_HOST}', data)).toBe(
      'api.example.com',
    );

    // Mesh `:default` / `|` keep working beside the new operators.
    expect(stringInterpolator.parse('{$env.MISSING:localhost}', data)).toBe('localhost');
    expect(stringInterpolator.parse('{$env.API_HOST|uppercase}', data)).toBe('API.EXAMPLE.COM');
    expect(stringInterpolator.parse('{$env.MISSING ?? "hi"|uppercase}', data)).toBe('HI');
    expect(stringInterpolator.parse('{$env.MISSING ?? "a|b"|uppercase}', data)).toBe('A|B');
    expect(stringInterpolator.parse("{$env.MISSING ?? 'a|b'|uppercase}", data)).toBe('A|B');
    // Nested coalesce before a single-quoted literal still hides `|` inside quotes.
    expect(stringInterpolator.parse("{$args.a ?? $args.b ?? 'a|b'|uppercase}", data)).toBe('A|B');

    // Apostrophe in a dotted header name does not open quote state before `??`.
    expect(
      stringInterpolator.parse('{$request.headers.x\'tenant->first ?? "default"}', {
        context: { headers: { "x'tenant": 'acme' } },
      }),
    ).toBe('acme');
    expect(
      stringInterpolator.parse('{$request.headers.x\'tenant->first ?? "default"}', {
        context: { headers: {} },
      }),
    ).toBe('default');

    // Braces inside quoted fallback literals stay intact.
    expect(stringInterpolator.parse('{$args.missing ?? "a{b"}', data)).toBe('a{b');
    expect(stringInterpolator.parse('{$args.missing ?? {"a":1}}', data)).toEqual({ a: 1 });

    // Connectors `$("…")` / `$(n)` literals in `??` RHS and Mesh `:default`.
    expect(stringInterpolator.parse('{$args.missing ?? $("unknown")}', data)).toBe('unknown');
    expect(stringInterpolator.parse('{$args.missing ?? $("a{b}")}', data)).toBe('a{b}');
    expect(stringInterpolator.parse('prefix-$("Charles")-suffix', data)).toBe(
      'prefix-Charles-suffix',
    );
    // Expanded `$()` contents are not re-parsed as placeholders.
    expect(stringInterpolator.parse('prefix-$("a{b}")', { b: 'replacement' })).toBe('prefix-a{b}');
    // A later real `{b}` must not replace `{b}` text inside an earlier `$("a{b}")`.
    expect(stringInterpolator.parse('prefix-$("a{b}")-{b}', { b: 'replacement' })).toBe(
      'prefix-a{b}-replacement',
    );
    // Inserted values that look like `$()` stay literal; only template-authored
    // spans outside braces expand.
    expect(stringInterpolator.parse('{$args.token}', { args: { token: '$("42")' } })).toBe(
      '$("42")',
    );
    expect(stringInterpolator.parse('Bearer {$args.token}', { args: { token: '$("42")' } })).toBe(
      'Bearer $("42")',
    );
    expect(stringInterpolator.parse('prefix-$("pet")', {})).toBe('prefix-pet');
    expect(stringInterpolator.parse('{$args.missing ?? $( null ) ?? $("default")}', data)).toBe(
      'default',
    );
    expect(stringInterpolator.parse('{$args.missing ?? $("9007199254740993")}', data)).toBe(
      '9007199254740993',
    );
    expect(stringInterpolator.parse('{$args.missing ?? $(42)}', data)).toBe(42);
    expect(stringInterpolator.parse('{$request.headers.missing:$(4001)}', data)).toBe(4001);
    expect(
      stringInterpolator.parse("{$request.headers['x-tenant']:public}", {
        context: { headers: {} },
      }),
    ).toBe('public');

    // Full method chains share JSONSelection `evalPath` (not only ->first/last/size).
    // Connect queryParams methods also live here via the same evalPath / shared package.
    expect(
      stringInterpolator.parse('{$args.ids->joinNotNull(",")}', {
        args: { ids: ['a', null, 'b'] },
      }),
    ).toBe('a,b');
    expect(
      stringInterpolator.parse('{$args.flag->jsonStringify()}', { args: { flag: true } }),
    ).toBe('true');
    expect(stringInterpolator.parse('{$args.n->toString()}', { args: { n: 7 } })).toBe('7');
    expect(
      stringInterpolator.parse('{$args.flag->match([true, "yes"], [@, "no"])}', {
        args: { flag: false },
      }),
    ).toBe('no');
    // `$this` method chains must use the same parent as unchained `$this` (Mesh `root`).
    expect(
      stringInterpolator.parse('{$this.reference}', {
        root: { reference: 'Patient/abc' },
        this: { reference: 'Device/xyz' },
      }),
    ).toBe('Patient/abc');
    expect(
      stringInterpolator.parse('{$this.reference->split("/")->get(0)}', {
        root: { reference: 'Patient/abc' },
        this: { reference: 'Device/xyz' },
      }),
    ).toBe('Patient');
    // Double-quoted Connectors literals decode JSON escapes (shared with JSONSelection).
    expect(stringInterpolator.parse('{$args.missing ?? $("a\\u0062")}', {})).toBe('ab');
    expect(
      stringInterpolator.parse('{$args.reference->split("/")->get(1)}', {
        args: { reference: 'Patient/abc' },
      }),
    ).toBe('abc');
    expect(
      stringInterpolator.parse('{$args.reference->split("/")->first}', {
        args: { reference: 'Patient/abc' },
      }),
    ).toBe('Patient');
    expect(
      stringInterpolator.parse(
        '/{$args.reference->split("/")->get(0)}/{$args.reference->split("/")->get(1)}',
        {
          args: { reference: 'Patient/abc' },
        },
      ),
    ).toBe('/Patient/abc');
    // Header lookup then full remaining chain (methods with args).
    expect(
      stringInterpolator.parse('{$request.headers.authorization->first->split(" ")->get(1)}', {
        context: { request: { headers: new Headers({ authorization: 'Bearer tok' }) } },
      }),
    ).toBe('tok');
    // Peeled trailing ->first after evalPath on the header chain.
    expect(
      stringInterpolator.parse('{$request.headers.authorization->first->split(" ")->first}', {
        context: { request: { headers: new Headers({ authorization: 'Bearer tok' }) } },
      }),
    ).toBe('Bearer');
    // Hyphenated header names resolve before the method chain.
    expect(
      stringInterpolator.parse('{$request.headers.x-token->first->split(" ")->get(1)}', {
        context: { request: { headers: new Headers({ 'x-token': 'Bearer tok' }) } },
      }),
    ).toBe('tok');
    // Dollar-prefixed chain roots prefer `data.$args` like plain lookups.
    expect(
      stringInterpolator.parse('{$args.reference->split("/")->get(0)}', {
        args: { reference: 'plain/x' },
        $args: { reference: 'dollar/x' },
      }),
    ).toBe('dollar');
    expect(
      stringInterpolator.parse('{args.reference->split("/")->get(0)}', {
        args: { reference: 'plain/x' },
        $args: { reference: 'dollar/x' },
      }),
    ).toBe('plain');
    // Empty preferred `$args` / `$this` still fall back per path for method chains
    // (same as unchained `applyData` leaf lookup).
    expect(
      stringInterpolator.parse('{$args.reference}', {
        $args: {},
        args: { reference: 'Patient/abc' },
      }),
    ).toBe('Patient/abc');
    expect(
      stringInterpolator.parse('{$args.reference->split("/")->get(0)}', {
        $args: {},
        args: { reference: 'Patient/abc' },
      }),
    ).toBe('Patient');
    expect(
      stringInterpolator.parse('{$this.reference->split("/")->get(0)}', {
        $this: {},
        root: { reference: 'Patient/abc' },
      }),
    ).toBe('Patient');
    // Defined preferred leaves still win over fallback roots.
    expect(
      stringInterpolator.parse('{$args.reference->split("/")->get(0)}', {
        $args: { reference: 'Device/xyz' },
        args: { reference: 'Patient/abc' },
      }),
    ).toBe('Device');

    // Legacy `:default` keeps `??` text when the colon appears first.
    expect(stringInterpolator.parse('{missing:what ?? now}', {})).toBe('what ?? now');

    // JSON exponent notation in numeric fallbacks.
    expect(stringInterpolator.parse('{$args.missing ?? 1e3}', data)).toBe(1000);
    expect(stringInterpolator.parse('{$args.missing ?? -2.5E+1}', data)).toBe(-25);
  });

  it('still surfaces unclosed-quote placeholders for validation', () => {
    // `{args['x}` never closes the quote; parseRules must still yield a rule so
    // compose/stitch validators can reject the malformed bracket expression.
    const rules = stringInterpolator.parseRules("{args['x}");
    expect(rules).toHaveLength(1);
    expect(rules[0].key).toBe("args['x");
    expect(rules[0].replace).toBe("{args['x}");
  });

  it('matches multi-character custom delimiters', () => {
    const interpolator = new Interpolator({ delimiter: ['<<', '>>'] });
    expect(interpolator.parse('hello <<name>>', { name: 'world' })).toBe('hello world');
  });

  it('keeps empty braces as literal text', () => {
    expect(stringInterpolator.parse('{}', {})).toBe('{}');
    expect(stringInterpolator.parse('payload={}', {})).toBe('payload={}');
    expect(stringInterpolator.parse('{missing}', {})).toBe(undefined);
  });

  it('keeps apostrophes in dotted header names outside quote state', () => {
    expect(
      stringInterpolator.parse("{$request.headers.x+'tenant->first|uppercase}", {
        context: { headers: { "x+'tenant": 'acme' } },
      }),
    ).toBe('ACME');
    // Apostrophe in the path must not pair with an apostrophe in `:default` text.
    expect(
      stringInterpolator.parse("{$request.headers.x'tenant:it's missing}", {
        context: { headers: { "x'tenant": 'acme' } },
      }),
    ).toEqual(['acme']);
    expect(
      stringInterpolator.parse("{$request.headers.x'tenant->first:it's missing}", {
        context: { headers: {} },
      }),
    ).toBe("it's missing");
  });

  it('applies modifiers after literal legacy defaults that contain apostrophes', () => {
    expect(stringInterpolator.parse("{missing:Tell 'em|uppercase}", {})).toBe("TELL 'EM");
  });

  it('keeps paired quotes in legacy defaults that contain pipes', () => {
    expect(stringInterpolator.parse('{missing:"a|b"}', {})).toBe('"a|b"');
    expect(stringInterpolator.parse("{missing:'a|b'}", {})).toBe("'a|b'");
  });

  it('preserves quoted pipes in request header names', () => {
    expect(
      stringInterpolator.parse("{$request.headers['x|tenant']->first}", {
        context: { headers: { 'x|tenant': 'acme' } },
      }),
    ).toBe('acme');
    expect(
      stringInterpolator.parse("{$request.headers['x|tenant']->first|uppercase}", {
        context: { headers: { 'x|tenant': 'acme' } },
      }),
    ).toBe('ACME');
  });

  it('joins header lists from the selected fallback branch', () => {
    expect(
      stringInterpolator.parse('list={$args.value ?? $request.headers.x-list}', {
        env: {},
        args: {},
        context: { headers: { 'x-list': ['a', 'b'] } },
      }),
    ).toBe('list=a, b');
    // Ordinary argument arrays stay JSON-serialized when embedded.
    expect(
      stringInterpolator.parse('list={$args.items}', {
        env: {},
        args: { items: ['a', 'b'] },
      }),
    ).toBe('list=["a","b"]');
  });

  it('exports shared header lookup and Connect path-template helpers', () => {
    expect(headerValuesFromPlainObject({ Authorization: 'Bearer x' }, 'authorization')).toEqual([
      'Bearer x',
    ]);
    expect(
      getRequestHeaderValues({ context: { headers: { 'x-tenant': ['a', 'b'] } } }, 'x-tenant'),
    ).toEqual(['a', 'b']);
    expect(
      resolveIncomingHeaderFromContext(
        {
          request: { headers: new Headers({ authorization: '' }) },
          headers: { authorization: 'from-plain' },
        },
        'authorization',
      ),
    ).toBe('from-plain');
    // Empty plain-request header strings also fall through to context.headers.
    expect(
      resolveIncomingHeaderFromContext(
        {
          request: { headers: { authorization: '' } },
          headers: { authorization: 'from-context' },
        },
        'authorization',
      ),
    ).toBe('from-context');
    expect(toConnectPathTemplate('{args.id}/{root.name}/{request.headers.x}')).toBe(
      '{$args.id}/{$this.name}/{$request.headers.x}',
    );
  });
});
