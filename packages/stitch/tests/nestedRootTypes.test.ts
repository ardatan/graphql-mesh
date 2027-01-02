import { graphql, parse, subscribe } from 'graphql';
import { createDefaultExecutor, type SubschemaConfig } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getBackboneExecutorBySchema, stitchSchemas } from '@graphql-tools/stitch';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';

describe('nested root types', () => {
  const schema1 = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        schema1Boolean: Boolean
        schema1Query: Query
      }
      type Mutation {
        schema1Boolean: Boolean
        schema1Mutation: Mutation
      }
    `,
    resolvers: {
      Query: {
        schema1Boolean: () => true,
        schema1Query: () => ({}),
      },
      Mutation: {
        schema1Boolean: () => true,
        schema1Mutation: () => ({}),
      },
    },
  });

  const schema2 = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        schema2Boolean: Boolean
        schema2Query: Query
      }
      type Mutation {
        schema2Boolean: Boolean
        schema2Mutation: Mutation
      }
    `,
    resolvers: {
      Query: {
        schema2Boolean: () => true,
        schema2Query: () => ({}),
      },
      Mutation: {
        schema2Boolean: () => true,
        schema2Mutation: () => ({}),
      },
    },
  });

  const stitchedSchema = stitchSchemas({
    subschemas: [schema1, schema2],
  });

  it('works to nest Query', async () => {
    const query = /* GraphQL */ `
      query {
        schema1Query {
          schema1Boolean
          schema2Query {
            schema1Boolean
          }
        }
        schema2Query {
          schema2Boolean
          schema1Query {
            schema2Boolean
          }
        }
      }
    `;

    const expectedResult = {
      data: {
        schema1Query: {
          schema1Boolean: true,
          schema2Query: {
            schema1Boolean: true,
          },
        },
        schema2Query: {
          schema2Boolean: true,
          schema1Query: {
            schema2Boolean: true,
          },
        },
      },
    };

    const result = await graphql({ schema: stitchedSchema, source: query });
    expect(result).toEqual(expectedResult);
  });

  it('works to nest Mutation', async () => {
    const mutation = `
      mutation {
        schema1Mutation {
          schema1Boolean
          schema2Mutation {
            schema1Boolean
          }
        }
        schema2Mutation {
          schema2Boolean
          schema1Mutation {
            schema2Boolean
          }
        }
      }
    `;

    const expectedResult = {
      data: {
        schema1Mutation: {
          schema1Boolean: true,
          schema2Mutation: {
            schema1Boolean: true,
          },
        },
        schema2Mutation: {
          schema2Boolean: true,
          schema1Mutation: {
            schema2Boolean: true,
          },
        },
      },
    };

    const result = await graphql({ schema: stitchedSchema, source: mutation });
    expect(result).toEqual(expectedResult);
  });
});

describe('Query below another field', () => {
  const parts = [{ num: 'p1' }, { num: 'p2' }];
  let touched = 0;
  const store = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        part: Part
        parts: [Part!]!
        partByNum(num: ID!): Part
        viewer: Viewer
        viewers: [Viewer!]!
        node(kind: String!): Node
        broken: String
        required: String!
        touched: Int
      }
      type Mutation {
        touch: TouchPayload
      }
      type TouchPayload {
        ok: Boolean
        query: Query
      }
      interface Node {
        id: ID
        query: Query
      }
      type Viewer implements Node {
        id: ID
        query: Query
      }
      type Guest implements Node {
        id: ID
        query: Query
      }
      type Part {
        num: ID!
        label: String
        size: Size
      }
      enum Size {
        SMALL
        LARGE
      }
    `,
    resolvers: {
      Query: {
        part: () => parts[0],
        parts: () => parts,
        partByNum: (_, { num }) => parts.find(part => part.num === num),
        viewer: () => ({ id: 'v1', query: {} }),
        viewers: () => [
          { id: 'v1', query: {} },
          { id: 'v2', query: {} },
        ],
        node: (_, { kind }) => ({ __typename: kind, id: kind, query: {} }),
        broken: () => {
          throw new Error('broken');
        },
        required: () => {
          throw new Error('required');
        },
        touched: () => touched,
      },
      Mutation: {
        touch: () => {
          touched++;
          return { ok: true, query: {} };
        },
      },
      Part: { label: part => `Label ${part.num}`, size: () => 'LARGE' },
    },
  });
  const catalog = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        partInfo(num: ID!): Part
        other: String
      }
      type Part {
        num: ID!
        name: String
        recalled: String
      }
    `,
    resolvers: {
      Query: { partInfo: (_, { num }) => ({ num }), other: () => 'other' },
      Part: {
        name: part => `Name ${part.num}`,
        recalled: part => {
          throw new Error(`No recall ${part.num}`);
        },
      },
    },
  });

  let requests: string[] = [];
  function subschema(name: string, schema: typeof store, fieldName: string): SubschemaConfig {
    const executor = createDefaultExecutor(schema);
    return {
      name,
      schema,
      executor(request) {
        requests.push(name);
        return executor(request);
      },
      merge: {
        Part: { selectionSet: '{ num }', fieldName, args: ({ num }) => ({ num }) },
      },
    };
  }

  const sharedWrap = { query: {} };
  const schema = stitchSchemas({
    subschemas: [subschema('store', store, 'partByNum'), subschema('catalog', catalog, 'partInfo')],
    typeDefs: /* GraphQL */ `
      extend type Query {
        wrap: Wrap
        wraps: [Wrap!]!
        shared: Wrap
        nothing: Wrap
        strict: StrictWrap
        local: String
        either: Either
      }
      union Either = Query | Wrap
      extend type Mutation {
        doIt: Wrap
      }
      type Subscription {
        ticked: Wrap
      }
      type Wrap {
        query: Query
        queries: [Query!]
        resolved: Query
        wrap: Wrap
      }
      type StrictWrap {
        query: Query!
      }
    `,
    resolvers: {
      Query: {
        wrap: () => ({
          query: { tenant: 'nested' },
          queries: [{}, {}],
          wrap: { query: {} },
        }),
        wraps: () => [{ query: {} }, { query: {} }],
        shared: () => sharedWrap,
        nothing: () => ({ query: null }),
        strict: () => ({ query: {} }),
        local: (parent: { tenant?: string } | undefined) => parent?.tenant ?? 'root',
        either: () => ({ __typename: 'Query' }),
      },
      Either: { __resolveType: (value: { __typename: string }) => value.__typename },
      Mutation: { doIt: () => ({ query: {} }) },
      Subscription: {
        ticked: {
          async *subscribe() {
            yield { ticked: { query: {} } };
            yield { ticked: { query: {} } };
          },
        },
      },
      Wrap: { resolved: () => ({}) },
    },
  });

  const forms: Record<string, (request: ExecutionRequest) => unknown> = {
    'graphql-js': ({ document, variables, context }) =>
      graphql({
        schema,
        source: document.loc!.source,
        variableValues: variables,
        contextValue: context,
      }),
    'normalized executor': ({ document, variables, context }) =>
      normalizedExecutor({ schema, document, variableValues: variables, contextValue: context }),
    'backbone executor': request => getBackboneExecutorBySchema(schema)(request),
  };

  beforeEach(() => {
    requests = [];
    touched = 0;
  });

  describe.each(Object.entries(forms))('with the %s', (form, run) => {
    async function execute(source: string, variables?: Record<string, unknown>) {
      const { data, errors } = (await run({
        document: parse(source),
        variables,
        context: {},
      })) as ExecutionResult;
      return JSON.parse(
        JSON.stringify({
          data,
          errors: errors?.map(({ message, path }) => ({ message, path })),
        }),
      );
    }

    const selections: Record<string, string> = {
      'fields of two subgraphs': 'part { num name label }',
      'an alias named like the key': 'part { num: label name }',
      'the key of another field': 'part { num: name label }',
      'an alias on the root field': 'p: part { name }',
      'a list': 'parts { num name }',
      'a list with an alias named like the key': 'parts { num: label name }',
      'an argument': 'partByNum(num: "p2") { num name }',
      'an enum': 'part { size }',
      'fields of different subgraphs': 'other part { label }',
      'the type name': '__typename other',
      introspection: '__type(name: "Part") { name } other',
      'a Query field of a subgraph': 'viewer { id query { part { num: label name } other } }',
      'a Query field of the gateway': 'wrap { query { part { num: label name } other } }',
      'repeated fields': 'part { label } part { name }',
      'an inline fragment': '... on Query { part { num: label } } ... { part { name } }',
    };
    const parents: Record<string, [before: string, after: string, at: (data: any) => unknown[]]> = {
      'a gateway field': ['wrap { query {', '} }', data => [data.wrap.query]],
      'a field with its own resolver': ['wrap { resolved {', '} }', data => [data.wrap.resolved]],
      'aliased gateway fields': ['w: wrap { q: query {', '} }', data => [data.w.q]],
      'a list of parents': ['wraps { query {', '} }', data => data.wraps.map((w: any) => w.query)],
      'a list of Query': ['wrap { queries {', '} }', data => data.wrap.queries],
      'several gateway fields': ['wrap { wrap { query {', '} } }', data => [data.wrap.wrap.query]],
      'another nested Query': [
        'wrap { query { wrap { query {',
        '} } } }',
        data => [data.wrap.query.wrap.query],
      ],
      'a subgraph field': ['viewer { query {', '} }', data => [data.viewer.query]],
      'a list of a subgraph': [
        'viewers { query {',
        '} }',
        data => data.viewers.map((viewer: any) => viewer.query),
      ],
      'an interface of a subgraph': [
        'node(kind: "Guest") { query {',
        '} }',
        data => [data.node.query],
      ],
    };
    describe.each(Object.entries(parents))('below %s', (_, [before, after, at]) => {
      it.each(Object.entries(selections))('returns %s as at the root', async (__, selection) => {
        const root = await execute(`{ ${selection} }`);
        expect(root.errors).toBeUndefined();
        const nested = await execute(`{ ${before} ${selection} ${after} }`);
        expect(nested.errors).toBeUndefined();
        const values = at(nested.data);
        expect(values.length).toBeGreaterThan(0);
        for (const value of values) {
          expect(value).toEqual(root.data);
        }
      });
    });

    it('returns the same data when a union holds the Query', async () => {
      await expect(
        execute('{ either { ... on Query { part { num: label name } other } } }'),
      ).resolves.toEqual({
        data: { either: { part: { num: 'Label p1', name: 'Name p1' }, other: 'other' } },
      });
    });

    it.each([
      ['the gateway', 'doIt'],
      ['a subgraph', 'touch'],
    ])('returns the same data in a mutation payload of %s', async (_, field) => {
      await expect(
        execute(`mutation { ${field} { query { part { num: label name } other } } }`),
      ).resolves.toEqual({
        data: {
          [field]: { query: { part: { num: 'Label p1', name: 'Name p1' }, other: 'other' } },
        },
      });
    });

    it('reads the nested Query before the next mutation runs', async () => {
      await expect(
        execute(/* GraphQL */ `
          mutation {
            first: touch {
              ok
            }
            gateway: doIt {
              query {
                touched
                other
              }
            }
            second: touch {
              ok
            }
          }
        `),
      ).resolves.toEqual({
        data: {
          first: { ok: true },
          gateway: { query: { touched: 1, other: 'other' } },
          second: { ok: true },
        },
      });
      expect(touched).toBe(2);
    });

    it('keeps the error paths', async () => {
      await expect(
        execute(/* GraphQL */ `
          {
            wraps {
              q: query {
                b: broken
                part {
                  num: recalled
                }
              }
            }
          }
        `),
      ).resolves.toEqual({
        data: {
          wraps: [{ q: { b: null, part: { num: null } } }, { q: { b: null, part: { num: null } } }],
        },
        errors: expect.arrayContaining(
          [0, 1].flatMap(index => [
            { message: 'broken', path: ['wraps', index, 'q', 'b'] },
            { message: 'No recall p1', path: ['wraps', index, 'q', 'part', 'num'] },
          ]),
        ),
      });
    });

    it('keeps the error paths below two nested Query fields', async () => {
      await expect(
        execute(
          '{ wrap { query { viewer { query { partInfo(num: "p1") { recalled } other } } } } }',
        ),
      ).resolves.toEqual({
        data: {
          wrap: {
            query: { viewer: { query: { partInfo: { recalled: null }, other: 'other' } } },
          },
        },
        errors: [
          {
            message: 'No recall p1',
            path: ['wrap', 'query', 'viewer', 'query', 'partInfo', 'recalled'],
          },
        ],
      });
    });

    it('sets the nearest nullable field to null when a non-null field fails', async () => {
      await expect(execute('{ wrap { query { required } } local }')).resolves.toEqual({
        data: { wrap: { query: null }, local: 'root' },
        errors: [{ message: 'required', path: ['wrap', 'query', 'required'] }],
      });
      await expect(execute('{ strict { query { required } } local }')).resolves.toEqual({
        data: { strict: null, local: 'root' },
        errors: [{ message: 'required', path: ['strict', 'query', 'required'] }],
      });
    });

    it('applies @skip and @include above and inside the nested Query', async () => {
      const source = /* GraphQL */ `
        query ($yes: Boolean!, $no: Boolean!) {
          wrap {
            query @include(if: $yes) {
              other
            }
            query @include(if: $no) {
              part {
                label
              }
            }
            ... @skip(if: $no) {
              query {
                partByNum(num: "p2") {
                  num @skip(if: $yes)
                  name
                }
              }
            }
          }
          skipped: wrap @include(if: $no) {
            query {
              other
            }
          }
        }
      `;
      await expect(execute(source, { yes: true, no: false })).resolves.toEqual({
        data: { wrap: { query: { other: 'other', partByNum: { name: 'Name p2' } } } },
      });
      await expect(execute(source, { yes: false, no: true })).resolves.toEqual({
        data: {
          wrap: { query: { part: { label: 'Label p1' } } },
          skipped: { query: { other: 'other' } },
        },
      });
    });

    it('applies type conditions above the nested Query', async () => {
      const source = /* GraphQL */ `
        query ($kind: String!) {
          node(kind: $kind) {
            ... on Viewer {
              query {
                other
              }
            }
            ... on Guest {
              query {
                other
                ...Parts
              }
            }
          }
        }
        fragment Parts on Query {
          part {
            num: label
            name
          }
        }
      `;
      await expect(execute(source, { kind: 'Viewer' })).resolves.toEqual({
        data: { node: { query: { other: 'other' } } },
      });
      await expect(execute(source, { kind: 'Guest' })).resolves.toEqual({
        data: { node: { query: { other: 'other', part: { num: 'Label p1', name: 'Name p1' } } } },
      });
    });

    it('sends variables to the nested fields', async () => {
      await expect(
        execute(
          'query ($num: ID!, $kind: String = "Viewer") { wrap { query { partByNum(num: $num) { name } } } node(kind: $kind) { id } }',
          { num: 'p2' },
        ),
      ).resolves.toEqual({
        data: { wrap: { query: { partByNum: { name: 'Name p2' } } }, node: { id: 'Viewer' } },
      });
    });

    it('checks the variables of a nested Query before a mutation runs', async () => {
      const result = await execute(
        'mutation ($num: ID!) { touch { ok } doIt { query { partByNum(num: $num) { num } } } }',
        { num: {} },
      );
      expect(result.data).toBeUndefined();
      expect(result.errors).toHaveLength(1);
      expect(touched).toBe(0);
    });

    it('keeps the order of the fields of the nested Query', async () => {
      const { data } = await execute('{ viewer { query { other part { label } } } }');
      expect(Object.keys(data.viewer.query)).toEqual(['other', 'part']);
    });

    it('does not change or reuse an object that a resolver shares', async () => {
      for (let i = 0; i < 2; i++) {
        await expect(
          execute(
            '{ a: shared { query { part { label } } } b: shared { query { part { name } } } }',
          ),
        ).resolves.toEqual({
          data: {
            a: { query: { part: { label: 'Label p1' } } },
            b: { query: { part: { name: 'Name p1' } } },
          },
        });
      }
      expect(JSON.stringify(sharedWrap)).toBe('{"query":{}}');
    });

    it('sends no request when the nested Query is null', async () => {
      await expect(execute('{ nothing { query { part { name } } } }')).resolves.toEqual({
        data: { nothing: { query: null } },
      });
      expect(requests).toEqual([]);
    });

    it('gives gateway resolvers the object that the parent field returned', async () => {
      await expect(execute('{ local wrap { query { local other } } }')).resolves.toEqual({
        data: { local: 'root', wrap: { query: { local: 'nested', other: 'other' } } },
      });
    });

    it('loads nested fields together with their parent when one subgraph has both', async () => {
      await expect(execute('{ viewer { query { part { num: label name } } } }')).resolves.toEqual({
        data: { viewer: { query: { part: { num: 'Label p1', name: 'Name p1' } } } },
      });
      expect(requests).toEqual(['store', 'catalog']);
    });

    it('resolves the nested Query for every subscription event', async () => {
      const document = parse('subscription { ticked { query { part { num: label name } } } }');
      const events = (await (form === 'graphql-js'
        ? subscribe({ schema, document, contextValue: {} })
        : run({ document, context: {} }))) as AsyncIterable<ExecutionResult>;
      const results: unknown[] = [];
      for await (const event of events) {
        results.push(JSON.parse(JSON.stringify(event)));
      }
      const event = { data: { ticked: { query: { part: { num: 'Label p1', name: 'Name p1' } } } } };
      expect(results).toEqual([event, event]);
    });
  });

  it('loads a nested field once for a list of parents', async () => {
    await getBackboneExecutorBySchema(schema)({
      document: parse('{ wraps { query { other } } }'),
      context: {},
    });
    expect(requests).toEqual(['catalog']);
  });
});
