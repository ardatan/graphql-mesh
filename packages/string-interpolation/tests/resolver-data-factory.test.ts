import {
  getInterpolatedHeadersFactory,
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
});
