import type { JSONSchemaObject } from 'json-machete';
import {
  applyStaticQueryParamArgDefaults,
  buildQueryParamsSelection,
  mergeUnmappedStaticQueryParams,
  queryParamsForSourceDirective,
} from '../src/connectAnnotations.js';

describe('buildQueryParamsSelection', () => {
  it('expands deepObject params with known properties', () => {
    const selection = buildQueryParamsSelection(
      { created: 'created' },
      { created: { deepObject: true, destructObject: true } },
      {
        created: {
          type: 'object',
          properties: {
            gt: { type: 'integer' },
            lt: { type: 'integer' },
          },
        },
      },
    );
    expect(selection).toContain('"created[gt]": $args.created.gt');
    expect(selection).toContain('"created[lt]": $args.created.lt');
  });

  it('recurses nested deepObject properties', () => {
    const selection = buildQueryParamsSelection(
      { russianDoll: 'russianDoll' },
      { russianDoll: { deepObject: true, destructObject: true } },
      {
        russianDoll: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            nestedDoll: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                nestedDoll: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
              },
            },
          },
        },
      },
    );
    expect(selection).toContain('"russianDoll[name]": $args.russianDoll.name');
    expect(selection).toContain(
      '"russianDoll[nestedDoll][name]": $args.russianDoll.nestedDoll.name',
    );
    expect(selection).toContain(
      '"russianDoll[nestedDoll][nestedDoll][name]": $args.russianDoll.nestedDoll.nestedDoll.name',
    );
    expect(selection).not.toContain('"russianDoll[nestedDoll]": $args.russianDoll.nestedDoll\n');
  });

  it('expands form explode objects to top-level keys', () => {
    const selection = buildQueryParamsSelection(
      { parameters: 'parameters' },
      { parameters: { destructObject: true, arrayFormat: 'repeat' } },
      {
        parameters: {
          type: 'object',
          properties: {
            limit: { type: 'integer' },
            offset: { type: 'integer' },
          },
        },
      },
    );
    expect(selection).toContain('limit: $args.parameters.limit');
    expect(selection).toContain('offset: $args.parameters.offset');
    expect(selection).not.toContain('parameters:');
  });

  it('bakes form explode oneOf props via $args.intent.Branch_Input.prop', () => {
    const selection = buildQueryParamsSelection(
      { intent: 'intent' },
      { intent: { destructObject: true, arrayFormat: 'repeat' } },
      {
        intent: {
          type: 'object',
          oneOf: [
            {
              title: 'User Intent',
              properties: {
                idtype: { type: 'string' },
                user_id: { type: 'string' },
              },
            },
            {
              title: 'Wallet Intent',
              properties: {
                idtype: { type: 'string' },
                wallet_id: { type: 'string' },
              },
            },
          ],
        },
      },
    );
    expect(selection).toContain('idtype: $args.intent.User_Intent_Input.idtype');
    expect(selection).toContain('user_id: $args.intent.User_Intent_Input.user_id');
    expect(selection).toContain('idtype: $args.intent.Wallet_Intent_Input.idtype');
    expect(selection).toContain('wallet_id: $args.intent.Wallet_Intent_Input.wallet_id');
    expect(selection).not.toContain('intent: $args.intent');
  });

  it('expands allowDots object params to dotted keys', () => {
    const selection = buildQueryParamsSelection(
      { searchParameters: 'searchParameters' },
      undefined,
      {
        searchParameters: {
          type: 'object',
          properties: {
            q: { type: 'string' },
            query_by: { type: 'string' },
          },
        },
      },
      { allowDots: true },
    );
    expect(selection).toContain('"searchParameters.q": $args.searchParameters.q');
    expect(selection).toContain('"searchParameters.query_by": $args.searchParameters.query_by');
    expect(selection).not.toContain('"searchParameters[q]"');
  });

  it('bakes plain object query params as deepObject brackets by default', () => {
    const selection = buildQueryParamsSelection({ russianDoll: 'russianDoll' }, undefined, {
      russianDoll: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          nestedDoll: {
            type: 'object',
            properties: { name: { type: 'string' } },
          },
        },
      },
    });
    expect(selection).toContain('"russianDoll[name]": $args.russianDoll.name');
    expect(selection).toContain(
      '"russianDoll[nestedDoll][name]": $args.russianDoll.nestedDoll.name',
    );
  });

  it('keeps joinNotNull for comma arrayFormat', () => {
    const selection = buildQueryParamsSelection(
      { ids: 'ids' },
      { ids: { arrayFormat: 'comma' } },
      { ids: { type: 'array' } },
    );
    expect(selection).toContain('ids: $args.ids->joinNotNull(",")');
  });

  it('bakes brackets arrayFormat into the query key', () => {
    const selection = buildQueryParamsSelection(
      { ids: 'ids' },
      { ids: { arrayFormat: 'brackets' } },
      { ids: { type: 'array' } },
    );
    expect(selection).toContain('"ids[]": $args.ids');
  });

  it('bakes loader-level arrayFormat brackets into the query key', () => {
    const selection = buildQueryParamsSelection(
      { foo: 'foo' },
      undefined,
      { foo: { type: 'array' } },
      { arrayFormat: 'brackets' },
    );
    expect(selection).toContain('"foo[]": $args.foo');
  });

  it('bakes loader-level jsonStringify onto object args', () => {
    const selection = buildQueryParamsSelection(
      { foo: 'foo' },
      undefined,
      {
        foo: {
          type: 'object',
          properties: { bar: { type: 'string' } },
        },
      },
      { jsonStringify: true },
    );
    expect(selection).toContain('foo: $args.foo->jsonStringify()');
  });

  it('bakes sanitized property remaps into jsonStringify selections', () => {
    const selection = buildQueryParamsSelection(
      { filter: 'filter' },
      undefined,
      {
        filter: {
          type: 'object',
          properties: {
            'min-price': { type: 'integer' },
            other: { type: 'integer' },
          },
        },
      },
      { jsonStringify: true },
    );
    expect(selection).toContain(
      'filter: $args.filter { "min-price": min_price other }->jsonStringify()',
    );
  });

  it('bakes renamed fields inside oneOf branches into jsonStringify selections', () => {
    const selection = buildQueryParamsSelection(
      { intent: 'intent' },
      undefined,
      {
        intent: {
          type: 'object',
          oneOf: [
            {
              title: 'User Intent',
              properties: {
                'min-price': { type: 'integer' },
              },
            },
            {
              title: 'Wallet Intent',
              properties: {
                wallet_id: { type: 'string' },
              },
            },
          ],
        },
      },
      { jsonStringify: true },
    );
    // Flattened remaps (no GraphQL oneOf wrapper keys); runtime unwraps first.
    expect(selection).toContain(
      'intent: $args.intent { "min-price": min_price wallet_id }->jsonStringify()',
    );
    expect(selection).not.toContain('User_Intent_Input');
  });

  it('merges nested remaps for shared object properties across oneOf branches', () => {
    const selection = buildQueryParamsSelection(
      { intent: 'intent' },
      undefined,
      {
        intent: {
          type: 'object',
          oneOf: [
            {
              title: 'Label Intent',
              properties: {
                details: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                  },
                },
              },
            },
            {
              title: 'Price Intent',
              properties: {
                details: {
                  type: 'object',
                  properties: {
                    'min-price': { type: 'integer' },
                  },
                },
              },
            },
          ],
        },
      },
      { jsonStringify: true },
    );
    expect(selection).toContain(
      'intent: $args.intent { details { label "min-price": min_price } }->jsonStringify()',
    );
  });

  it('sanitizes GraphQL field names in $args while keeping URL keys', () => {
    const selection = buildQueryParamsSelection(
      { filter: 'filter' },
      { filter: { deepObject: true, destructObject: true } },
      {
        filter: {
          type: 'object',
          properties: {
            'min-price': { type: 'integer' },
          },
        },
      },
    );
    expect(selection).toContain('"filter[min-price]": $args.filter.min_price');
  });

  it('gives deepObject precedence over allowDots', () => {
    const selection = buildQueryParamsSelection(
      { created: 'created' },
      { created: { deepObject: true, destructObject: true } },
      {
        created: {
          type: 'object',
          properties: {
            gt: { type: 'integer' },
          },
        },
      },
      { allowDots: true },
    );
    expect(selection).toContain('"created[gt]": $args.created.gt');
    expect(selection).not.toContain('"created.gt"');
  });

  it('emits branch-aware deepObject paths for oneOf args', () => {
    const selection = buildQueryParamsSelection(
      { intent: 'intent' },
      { intent: { deepObject: true, destructObject: true } },
      {
        intent: {
          type: 'object',
          oneOf: [
            {
              title: 'User Intent',
              properties: {
                idtype: { type: 'string' },
              },
            },
            {
              title: 'Wallet Intent',
              properties: {
                wallet_id: { type: 'string' },
              },
            },
          ],
        },
      },
    );
    expect(selection).toContain('"intent[idtype]": $args.intent.User_Intent_Input.idtype');
    expect(selection).toContain('"intent[wallet_id]": $args.intent.Wallet_Intent_Input.wallet_id');
  });

  it('expands nested properties inside oneOf deepObject branches', () => {
    const selection = buildQueryParamsSelection(
      { filter: 'filter' },
      { filter: { deepObject: true, destructObject: true } },
      {
        filter: {
          type: 'object',
          oneOf: [
            {
              title: 'Branch',
              properties: {
                nested: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                  },
                },
              },
            },
          ],
        },
      },
    );
    expect(selection).toContain('"filter[nested][name]": $args.filter.Branch_Input.nested.name');
    expect(selection).not.toContain('"filter[nested]": $args.filter.Branch_Input.nested\n');
  });

  it('unrolls cyclic deepObject $ref schemas to a fixed depth', () => {
    const doll: Record<string, unknown> = {
      type: 'object',
      properties: {
        name: { type: 'string' },
      },
    };
    (doll.properties as Record<string, unknown>).nestedDoll = doll;
    const selection = buildQueryParamsSelection(
      { russianDoll: 'russianDoll' },
      { russianDoll: { deepObject: true, destructObject: true } },
      { russianDoll: doll as any },
    );
    expect(selection).toContain('"russianDoll[name]": $args.russianDoll.name');
    expect(selection).toContain(
      '"russianDoll[nestedDoll][name]": $args.russianDoll.nestedDoll.name',
    );
    expect(selection).toContain(
      '"russianDoll[nestedDoll][nestedDoll][nestedDoll][nestedDoll][name]": $args.russianDoll.nestedDoll.nestedDoll.nestedDoll.nestedDoll.name',
    );
    // Past the unroll limit, emit the nested object path so over-limit values
    // throw at serialize time instead of dropping leaves silently.
    expect(selection).toContain(
      '"russianDoll[nestedDoll][nestedDoll][nestedDoll][nestedDoll][nestedDoll]": $args.russianDoll.nestedDoll.nestedDoll.nestedDoll.nestedDoll.nestedDoll',
    );
    expect(selection).not.toContain(
      '"russianDoll[nestedDoll][nestedDoll][nestedDoll][nestedDoll][nestedDoll][name]"',
    );
  });

  it('expands shared sibling schema refs without dropping the second branch', () => {
    const shared: Record<string, unknown> = {
      type: 'object',
      properties: { value: { type: 'string' } },
    };
    const selection = buildQueryParamsSelection(
      { filter: 'filter' },
      { filter: { deepObject: true, destructObject: true } },
      {
        filter: {
          type: 'object',
          properties: {
            left: shared,
            right: shared,
          },
        } as any,
      },
    );
    expect(selection).toContain('"filter[left][value]": $args.filter.left.value');
    expect(selection).toContain('"filter[right][value]": $args.filter.right.value');
  });

  it('still unrolls a cycle that starts below the root', () => {
    const doll: Record<string, unknown> = {
      type: 'object',
      properties: { name: { type: 'string' } },
    };
    (doll.properties as Record<string, unknown>).nestedDoll = doll;
    const selection = buildQueryParamsSelection(
      { filter: 'filter' },
      { filter: { deepObject: true, destructObject: true } },
      {
        filter: {
          type: 'object',
          properties: {
            wrap: {
              type: 'object',
              properties: {
                doll,
              },
            },
          },
        } as any,
      },
    );
    expect(selection).toContain('"filter[wrap][doll][name]": $args.filter.wrap.doll.name');
    expect(selection).toContain(
      '"filter[wrap][doll][nestedDoll][name]": $args.filter.wrap.doll.nestedDoll.name',
    );
  });

  it('keeps finite deepObject leaves beyond four nested object levels', () => {
    const selection = buildQueryParamsSelection(
      { filter: 'filter' },
      { filter: { deepObject: true, destructObject: true } },
      {
        filter: {
          type: 'object',
          properties: {
            root: { type: 'string' },
            l1: {
              type: 'object',
              properties: {
                l2: {
                  type: 'object',
                  properties: {
                    l3: {
                      type: 'object',
                      properties: {
                        l4: {
                          type: 'object',
                          properties: {
                            l5: { type: 'string' },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    );
    expect(selection).toContain('"filter[root]": $args.filter.root');
    expect(selection).toContain('"filter[l1][l2][l3][l4][l5]": $args.filter.l1.l2.l3.l4.l5');
  });
});

describe('queryParamsForSourceDirective', () => {
  it('omits static keys that operations already map to $args queryParams', () => {
    expect(
      queryParamsForSourceDirective({ limit: 1, api_key: 'secret', tenant: '{env.TENANT}' }, [
        { queryParamArgMap: { limit: 'limit' } },
      ]),
    ).toEqual({ api_key: 'secret', tenant: '{env.TENANT}' });
  });

  it('keeps interpolated overlapping keys on @source', () => {
    expect(
      queryParamsForSourceDirective({ limit: '{env.LIMIT}' }, [
        { queryParamArgMap: { limit: 'limit' } },
      ]),
    ).toEqual({ limit: '{env.LIMIT}' });
  });
});

describe('loader queryParams never leave bare object args', () => {
  it('expands object args with known properties instead of filter: $args.filter', () => {
    const selection = buildQueryParamsSelection({ filter: 'filter' }, undefined, {
      filter: {
        type: 'object',
        properties: {
          gt: { type: 'integer' },
          lt: { type: 'integer' },
        },
      },
    });
    expect(selection).toContain('"filter[gt]": $args.filter.gt');
    expect(selection).toContain('"filter[lt]": $args.filter.lt');
    expect(selection).not.toMatch(/(^|\n)\s*filter:\s*\$args\.filter\s*(\n|$)/);
  });

  it('jsonStringify wins over bare object expand', () => {
    const selection = buildQueryParamsSelection(
      { filter: 'filter' },
      undefined,
      {
        filter: {
          type: 'object',
          properties: { gt: { type: 'integer' } },
        },
      },
      { jsonStringify: true },
    );
    expect(selection).toContain('filter: $args.filter->jsonStringify()');
    expect(selection).not.toContain('"filter[gt]"');
  });

  it('brackets + jsonStringify keeps JSON under the baked [] key', () => {
    const selection = buildQueryParamsSelection(
      { ids: 'ids' },
      undefined,
      { ids: { type: 'array' } },
      { arrayFormat: 'brackets', jsonStringify: true },
    );
    expect(selection).toContain('"ids[]": $args.ids->jsonStringify()');
  });
});

describe('applyStaticQueryParamArgDefaults / mergeUnmappedStaticQueryParams', () => {
  it('sets GraphQL arg defaults for static loader overlaps', () => {
    const ops = [
      {
        queryParamArgMap: { limit: 'limit' },
        argTypeMap: { limit: { type: 'integer' } as JSONSchemaObject },
      },
    ];
    applyStaticQueryParamArgDefaults(ops, { limit: 10, tenant: '$env.TENANT' });
    expect(ops[0].argTypeMap.limit).toEqual({ type: 'integer', default: 10 });
  });

  it('preserves string argTypeMap $ref when adding a default', () => {
    const ops = [
      {
        queryParamArgMap: { limit: 'limit' },
        argTypeMap: { limit: '#/definitions/Limit' },
      },
    ];
    applyStaticQueryParamArgDefaults(ops, { limit: 10 });
    expect(ops[0].argTypeMap.limit).toEqual({ $ref: '#/definitions/Limit', default: 10 });
  });

  it('merges static unmapped keys onto connect queryParams', () => {
    expect(
      mergeUnmappedStaticQueryParams(
        '{\n  limit: $args.limit\n}',
        { api_key: 'secret', limit: 1 },
        { limit: 'limit' },
      ),
    ).toContain('api_key: $("secret")');
    expect(mergeUnmappedStaticQueryParams('$args', { api_key: 'secret' }, undefined)).toContain(
      '$args',
    );
  });
});
