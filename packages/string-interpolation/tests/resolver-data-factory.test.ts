import {
  getInterpolatedHeadersFactory,
  getInterpolatedOptionsFactory,
  parseInterpolationStrings,
} from '../src/resolver-data-factory.js';

describe('getInterpolatedHeadersFactory', () => {
  const headers = {
    'x-foo': 'foo',
    'x-bar': '{context.bar}',
    'x-baz': '{context.baz}',
    'x-env': 'Bearer {env.API_TOKEN}',
    'x-dollar-env': 'Bearer {$env.API_TOKEN}',
    'x-dollar-arg': '{$args.tenant}',
  };

  it('should interpolate headers', () => {
    const interpolatedHeaders = getInterpolatedHeadersFactory(headers)({
      env: { API_TOKEN: 'tok' },
      args: { tenant: 'acme' },
      context: {
        bar: 'bar',
      },
    });
    expect(interpolatedHeaders).toEqual({
      'x-foo': 'foo',
      'x-bar': 'bar',
      'x-env': 'Bearer tok',
      'x-dollar-env': 'Bearer tok',
      'x-dollar-arg': 'acme',
    });
  });

  it('extracts args from both {args.*} and {$args.*} in parseInterpolationStrings', () => {
    const parsed = parseInterpolationStrings(['/items/{args.id}', '/tenants/{$args.tenantId}']);
    expect(parsed.args).toEqual({
      id: { type: 'ID' },
      tenantId: { type: 'ID' },
    });
  });

  it('extracts bracket-form $args["x"] / args[\'a.b\'] argument names', () => {
    const parsed = parseInterpolationStrings([
      '/tenants/{$args["tenantId"]}',
      "/items/{args['a.b']}",
    ]);
    expect(parsed.args).toEqual({
      tenantId: { type: 'ID' },
      'a.b': { type: 'ID' },
    });
  });

  it('extracts context variables from both {context.*} and {$context.*}', () => {
    const parsed = parseInterpolationStrings([
      'Bearer {context.headers.authorization}',
      'tenant={$context.tenantId}',
      'dotted={$context["a.b"]}',
    ]);
    expect(parsed.contextVariables).toEqual({
      authorization: "Scalars['JSON']",
      tenantId: "Scalars['ID']",
      'a.b': "Scalars['ID']",
    });
  });

  it('treats $this like root (no args or contextVariables extraction)', () => {
    const parsed = parseInterpolationStrings([
      'id={$this.id}',
      'id={root.id}',
      'dotted={$this["a.b"]}',
    ]);
    expect(parsed.args).toEqual({});
    expect(parsed.contextVariables).toEqual({});
  });

  it('does not treat $request.headers as GraphQL args or context variables', () => {
    const parsed = parseInterpolationStrings([
      'auth={$request.headers.authorization}',
      "tenant={$request.headers['x-tenant']->first}",
      'id={$args.id}',
    ]);
    expect(parsed.args).toEqual({
      id: { type: 'ID' },
    });
    expect(parsed.contextVariables).toEqual({});
  });

  it('strips ->first / ->last / ->size from $request.headers keys during inspection', () => {
    const parsed = parseInterpolationStrings([
      'a={$request.headers.authorization->first}',
      'b={$request.headers.x-list->last}',
      'c={$request.headers.x-list->size}',
      'd={$request.headers.x-list->first->size}',
    ]);
    expect(parsed.args).toEqual({});
    expect(parsed.contextVariables).toEqual({});
  });

  it('strips ?? / ?! fallbacks when inspecting interpolation keys', () => {
    const parsed = parseInterpolationStrings([
      'host={$env.API_HOST ?? "localhost"}',
      'tenant={$request.headers.x-tenant->first ?? "default"}',
      'id={$args.id ?? $args.fallbackId}',
      'onlyRhs={$env.MISSING ?? $args.tenantId}',
      'nested={$args.a ?? $args.b ?? "x"}',
    ]);
    expect(parsed.args).toEqual({
      id: { type: 'ID' },
      fallbackId: { type: 'ID' },
      tenantId: { type: 'ID' },
      a: { type: 'ID' },
      b: { type: 'ID' },
    });
    expect(parsed.contextVariables).toEqual({});
  });

  it('joins $request.headers lists in header factories and omits empty lists', () => {
    const factory = getInterpolatedHeadersFactory({
      authorization: '{$request.headers.authorization}',
      'x-tenant': '{$request.headers.x-tenant}',
      'x-list': '{$request.headers.x-list}',
    });
    expect(
      factory({
        env: {},
        context: {
          headers: {
            authorization: 'Bearer tok',
            'x-list': ['a', 'b'],
          },
        },
      }),
    ).toEqual({
      authorization: 'Bearer tok',
      'x-list': 'a, b',
    });
  });

  it('preserves typed connectionParams values via getInterpolatedOptionsFactory', () => {
    const optionsFactory = getInterpolatedOptionsFactory({
      auth: '{context.auth}',
      tenant: '{$args.tenant}',
    });
    expect(
      optionsFactory({
        env: {},
        args: { tenant: 'acme' },
        context: { auth: { token: 'secret' } },
      }),
    ).toEqual({
      auth: { token: 'secret' },
      tenant: 'acme',
    });

    // HTTP headers still stringify objects.
    const headersFactory = getInterpolatedHeadersFactory({
      auth: '{context.auth}',
    });
    expect(
      headersFactory({
        env: {},
        context: { auth: { token: 'secret' } },
      }),
    ).toEqual({
      auth: '[object Object]',
    });
  });
});
