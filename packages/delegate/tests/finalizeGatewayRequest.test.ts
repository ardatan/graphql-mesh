import { buildSchema, Kind, parse, print, visit, type SelectionSetNode } from 'graphql';
import { type DelegationContext } from '@graphql-tools/delegate';
import { bookingSchema, propertySchema } from '@internal/testing/fixtures/schemas';
import { finalizeGatewayRequest } from '../src/finalizeGatewayRequest.js';

describe('finalizeGatewayRequest', () => {
  test('should remove empty selection sets on objects', () => {
    const query = parse(/* GraphQL */ `
      query customerQuery($id: ID!) {
        customerById(id: $id) {
          id
          name
          address {
            planet
          }
        }
      }
    `);
    const filteredQuery = finalizeGatewayRequest(
      {
        document: query,
        variables: {
          id: 'c1',
        },
      },
      {
        targetSchema: bookingSchema,
      } as DelegationContext,
      () => {},
    );

    const expected = parse(/* GraphQL */ `
      query customerQuery($id: ID!) {
        customerById(id: $id) {
          id
          name
        }
      }
    `);
    expect(print(filteredQuery.document)).toBe(print(expected));
  });

  test('should also remove variables when removing empty selection sets', () => {
    const query = parse(/* GraphQL */ `
      query customerQuery($id: ID!, $limit: Int) {
        customerById(id: $id) {
          id
          name
          bookings(limit: $limit) {
            paid
          }
        }
      }
    `);
    const filteredQuery = finalizeGatewayRequest(
      {
        document: query,
        variables: {
          id: 'c1',
          limit: 10,
        },
      },
      {
        targetSchema: bookingSchema,
      } as DelegationContext,
      () => {},
    );

    const expected = parse(/* GraphQL */ `
      query customerQuery($id: ID!) {
        customerById(id: $id) {
          id
          name
        }
      }
    `);
    expect(print(filteredQuery.document)).toBe(print(expected));
    expect(filteredQuery.variables).toEqual({ id: 'c1' });
  });

  test('should not remove used variables in nested inputs', () => {
    const query = parse(/* GraphQL */ `
      query jsonTestQuery($test: String!) {
        jsonTest(input: [{ test: $test }])
      }
    `);
    const filteredQuery = finalizeGatewayRequest(
      {
        document: query,
        variables: {
          test: 'test',
        },
      },
      {
        targetSchema: propertySchema,
      } as DelegationContext,
      () => {},
    );

    const expected = parse(/* GraphQL */ `
      query jsonTestQuery($test: String!) {
        jsonTest(input: [{ test: $test }])
      }
    `);
    expect(filteredQuery.variables).toEqual({ test: 'test' });
    expect(print(filteredQuery.document)).toBe(print(expected));
  });

  test('should remove empty selection sets on wrapped objects (non-nullable/lists)', () => {
    const query = parse(/* GraphQL */ `
      query bookingQuery($id: ID!) {
        bookingById(id: $id) {
          id
          propertyId
          customer {
            favoriteFood
          }
        }
      }
    `);
    const filteredQuery = finalizeGatewayRequest(
      {
        document: query,
        variables: {
          id: 'b1',
        },
      },
      {
        targetSchema: bookingSchema,
      } as DelegationContext,
      () => {},
    );

    const expected = parse(/* GraphQL */ `
      query bookingQuery($id: ID!) {
        bookingById(id: $id) {
          id
          propertyId
        }
      }
    `);
    expect(print(filteredQuery.document)).toBe(print(expected));
  });

  test.each([
    ['without a type', '... { __typename id } ... { name }'],
    ['on the parent type', '... on Customer { __typename id } ... on Customer { name }'],
    ['nested in each other', '... { ... { __typename id } name }'],
  ])('should move `__typename` out of fragments %s', (_, selections) => {
    const { document } = finalizeGatewayRequest(
      { document: parse(`{ customerById(id: "c1") { ${selections} } }`) },
      { targetSchema: bookingSchema } as DelegationContext,
      () => {},
    );
    const withoutTypename = selections.replace('__typename ', '');
    expect(print(document)).toBe(
      print(parse(`{ customerById(id: "c1") { __typename ${withoutTypename} } }`)),
    );
  });

  test('should not read nested fragments more often when they are deeper', () => {
    const readsAtDepth = (depth: number) => {
      const document = parse(
        `{ customerById(id: "c1") { ${'... { '.repeat(depth)}id${' }'.repeat(depth)} } }`,
      );
      let reads = 0;
      visit(document, {
        SelectionSet: {
          leave(node) {
            const { selections } = node;
            if (selections[0]!.kind === Kind.FIELD && selections[0]!.name.value === 'id') {
              Object.defineProperty(node, 'selections', {
                enumerable: true,
                get() {
                  reads++;
                  return selections;
                },
              });
            }
          },
        },
      });
      finalizeGatewayRequest(
        { document },
        { targetSchema: bookingSchema } as DelegationContext,
        () => {},
      );
      return reads;
    };
    const reads = readsAtDepth(5);
    expect(reads).toBeGreaterThan(0);
    expect(readsAtDepth(50)).toBe(reads);
  });

  test('should read a named fragment once when several paths reach it', () => {
    const chain = Array.from(
      { length: 40 },
      (_, i) => `fragment F${i + 2} on Customer { ...F${i + 1} ...F${i} }`,
    ).join('\n');
    const { document } = finalizeGatewayRequest(
      {
        document: parse(`{ customerById(id: "c1") { ...F41 } }
        fragment F0 on Customer { id }
        fragment F1 on Customer { name ...F0 }
        ${chain}`),
      },
      { targetSchema: bookingSchema } as DelegationContext,
      () => {},
    );
    expect(document.definitions).toHaveLength(43);
  });

  test('should accept fragments nested deeper than the call stack allows', () => {
    let selectionSet: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [{ kind: Kind.FIELD, name: { kind: Kind.NAME, value: 'id' } }],
    };
    for (let i = 0; i < 20_000; i++) {
      selectionSet = {
        kind: Kind.SELECTION_SET,
        selections: [{ kind: Kind.INLINE_FRAGMENT, selectionSet }],
      };
    }
    // The parser cannot read a query this deep, so the fragments are added after parsing.
    const document = visit(parse('{ customerById(id: "c1") { id } }'), {
      Field: {
        leave: node => (node.name.value === 'customerById' ? { ...node, selectionSet } : undefined),
      },
    });
    const request = finalizeGatewayRequest(
      { document },
      { targetSchema: bookingSchema } as DelegationContext,
      () => {},
    );
    expect(request.document.definitions).toHaveLength(1);
  });

  describe('Spreading on unions', () => {
    const targetSchema = buildSchema(/* GraphQL */ `
      type Query {
        foo: Foo
      }

      union Foo = Bar | Baz

      type Bar {
        id: ID!
        name: String
      }

      type Baz {
        id: ID!
        name: Name
      }

      type Name {
        first: String
        last: String
      }
    `);
    it('should remove fields with selection sets on leaf types', () => {
      const query = parse(/* GraphQL */ `
        query foo {
          foo {
            name {
              first
              last
            }
          }
        }
      `);
      const filteredQuery = finalizeGatewayRequest(
        {
          document: query,
        },
        {
          targetSchema,
        } as DelegationContext,
        () => {},
      );
      expect(print(filteredQuery.document)).toBe(`query foo {
  foo {
    __typename
    ... on Baz {
      name {
        first
        last
      }
    }
  }
}`);
    });
    it('should remove fields without selection sets on composite types', () => {
      const query = parse(/* GraphQL */ `
        query foo {
          foo {
            name
          }
        }
      `);
      const filteredQuery = finalizeGatewayRequest(
        {
          document: query,
        },
        {
          targetSchema,
        } as DelegationContext,
        () => {},
      );
      expect(print(filteredQuery.document)).toBe(`query foo {
  foo {
    __typename
    ... on Bar {
      name
    }
  }
}`);
    });
    it.each([
      {
        case: 'one member',
        overridden: ['A'],
        expected: '{ thing { __typename ... on B { name } ... on B { owner { id } } } }',
      },
      { case: 'every member', overridden: ['A', 'B'], expected: '{ thing { __typename } }' },
    ])('should not request a field that is overridden on $case', ({ overridden, expected }) => {
      const override = () => false;
      const fields = { name: { override }, owner: { override } };
      const filteredQuery = finalizeGatewayRequest(
        { document: parse('{ thing { name owner { id } } }') },
        {
          targetSchema: buildSchema(/* GraphQL */ `
            type Query {
              thing: Thing
            }
            union Thing = A | B
            type A {
              name: String
              owner: User
            }
            type B {
              name: String
              owner: User
            }
            type User {
              id: ID!
            }
          `),
          context: {},
          info: {},
          subschemaConfig: {
            merge: Object.fromEntries(overridden.map(name => [name, { fields }])),
          },
        } as unknown as DelegationContext,
        () => {},
      );
      expect(print(filteredQuery.document)).toBe(print(parse(expected)));
    });

    it('should remove fields that dont exist in schema', () => {
      const query = parse(/* GraphQL */ `
        query foo {
          foo {
            name
            nickname
          }
        }
      `);
      const filteredQuery = finalizeGatewayRequest(
        {
          document: query,
        },
        {
          targetSchema,
        } as DelegationContext,
        () => {},
      );
      expect(print(filteredQuery.document)).toMatchInlineSnapshot(`
        "query foo {
          foo {
            __typename
            ... on Bar {
              name
            }
          }
        }"
      `);
    });
    it('should remove nested fields that dont exist in schema', () => {
      const query = parse(/* GraphQL */ `
        query foo {
          foo {
            name {
              first
              nickname
            }
          }
        }
      `);
      const filteredQuery = finalizeGatewayRequest(
        {
          document: query,
        },
        {
          targetSchema,
        } as DelegationContext,
        () => {},
      );
      expect(print(filteredQuery.document)).toMatchInlineSnapshot(`
        "query foo {
          foo {
            __typename
            ... on Baz {
              name {
                first
              }
            }
          }
        }"
      `);
    });
    it('should remove fields whose nested fields dont exist in schema', () => {
      const query = parse(/* GraphQL */ `
        query foo {
          foo {
            name {
              nickname
            }
          }
        }
      `);
      const filteredQuery = finalizeGatewayRequest(
        {
          document: query,
        },
        {
          targetSchema,
        } as DelegationContext,
        () => {},
      );
      expect(print(filteredQuery.document)).toMatchInlineSnapshot(`
          "query foo {
            foo {
              __typename
            }
          }"
        `);
    });
  });

  describe('@provides conditional injection', () => {
    // Mirrors the @provides scenario in Federation: the gateway should
    // only forward the @provides fields the client actually requested, never
    // the full @provides selection set.
    function buildEntityScenario(provides = '{ name description }') {
      // The provided fields (`name`, `description`) are listed on `Entity`
      // here so that the finalized subgraph document remains valid against
      // `targetSchema`; in a real federation setup the providing subgraph
      // would declare them as `@external`. Because the schema-based filter
      // now keeps the user's selection of `name`/`description`, the
      // snapshots below show those fields **twice** - once from the user's
      // own selection set and once from the @provides injection. That is
      // valid GraphQL (the subgraph merges identical response keys) and
      // matches the behavior real federation subgraphs see today; further
      // dedup-on-injection would require recursive merging into nested
      // selections (e.g. preserving `subCategories { name }` injection
      // when only `subCategories { id }` is in the user's filtered set)
      // and is intentionally out of scope for this fix.
      const targetSchema = buildSchema(/* GraphQL */ `
        type Query {
          entity: Entity
        }

        type Entity {
          id: ID!
          name: String
          description: String
        }
      `);
      const subschema = {} as any;
      function makeContext(): DelegationContext {
        return {
          targetSchema,
          subschema,
          info: {
            schema: {
              extensions: {
                stitchingInfo: {
                  mergedTypes: {
                    Query: {
                      providedSelectionsByField: new Map([
                        [
                          subschema,
                          {
                            entity: (parse(provides).definitions[0] as any).selectionSet,
                          },
                        ],
                      ]),
                    },
                  },
                },
              },
            },
          },
        } as unknown as DelegationContext;
      }
      return { targetSchema, makeContext };
    }

    test('only injects the @provides fields that the client actually requested', () => {
      const { makeContext } = buildEntityScenario();
      const query = parse(/* GraphQL */ `
        query {
          entity {
            id
            name
          }
        }
      `);
      const filteredQuery = finalizeGatewayRequest({ document: query }, makeContext(), () => {});
      expect(print(filteredQuery.document)).toMatchInlineSnapshot(`
        "{
          entity {
            name
            id
            name
          }
        }"
      `);
    });

    test('does not inject any @provides field when none were requested', () => {
      const { makeContext } = buildEntityScenario();
      const query = parse(/* GraphQL */ `
        query {
          entity {
            id
          }
        }
      `);
      const filteredQuery = finalizeGatewayRequest({ document: query }, makeContext(), () => {});
      expect(print(filteredQuery.document)).toMatchInlineSnapshot(`
        "{
          entity {
            id
          }
        }"
      `);
    });

    test('preserves the alias of the originally requested field', () => {
      const { makeContext } = buildEntityScenario();
      const query = parse(/* GraphQL */ `
        query {
          entity {
            id
            displayName: name
          }
        }
      `);
      const filteredQuery = finalizeGatewayRequest({ document: query }, makeContext(), () => {});
      expect(print(filteredQuery.document)).toMatchInlineSnapshot(`
        "{
          entity {
            displayName: name
            id
            displayName: name
          }
        }"
      `);
    });

    test('injects every @provides field that was requested, regardless of how many', () => {
      const { makeContext } = buildEntityScenario();
      const query = parse(/* GraphQL */ `
        query {
          entity {
            id
            name
            description
          }
        }
      `);
      const filteredQuery = finalizeGatewayRequest({ document: query }, makeContext(), () => {});
      expect(print(filteredQuery.document)).toMatchInlineSnapshot(`
        "{
          entity {
            name
            description
            id
            name
            description
          }
        }"
      `);
    });

    // The schema of the subgraph below has no `name` or `description`, so only
    // the injected copies of them reach the request.
    function finalizeForEntitySubgraph(
      query: string,
      provides?: string,
      extraContext?: Partial<DelegationContext>,
    ) {
      const { makeContext } = buildEntityScenario(provides);
      const context = {
        ...makeContext(),
        targetSchema: buildSchema('type Query { entity: Entity } type Entity { id: ID! }'),
        ...extraContext,
      } as DelegationContext;
      return finalizeGatewayRequest({ document: parse(query) }, context, () => {}).document;
    }

    test.each([
      {
        case: 'keeps the later one when the earlier one can be skipped',
        query: '{ entity { id name @skip(if: true) } entity { id name } }',
        expected: '{ entity { name @skip(if: true) id } entity { name id } }',
      },
      {
        case: 'keeps the condition of the parent field',
        query: '{ entity @skip(if: true) { id name } entity { id description } }',
        expected: '{ entity @skip(if: true) { name id } entity { description id } }',
      },
      {
        case: 'keeps the condition of a fragment around the parent field',
        query: '{ ... @include(if: false) { entity { id name } } entity { id description } }',
        expected: '{ ... @include(if: false) { entity { name id } } entity { description id } }',
      },
      {
        case: 'keeps every condition of the parent field',
        query: '{ entity @skip(if: true) @include(if: true) { id name } entity { id name } }',
        expected: '{ entity @skip(if: true) @include(if: true) { name id } entity { name id } }',
      },
      {
        case: 'keeps a parent that has only provided fields',
        query: '{ entity @skip(if: true) @include(if: true) { name } entity { id description } }',
        expected:
          '{ entity @skip(if: true) @include(if: true) { name } entity { description id } }',
      },
      {
        case: 'keeps an unconditional parent beside a conditional one',
        query:
          '{ entity { name } entity @skip(if: true) { id description } entity @skip(if: true) @include(if: true) { id } }',
        expected:
          '{ entity { name } entity @skip(if: true) { description id } entity @skip(if: true) @include(if: true) { id } }',
      },
      {
        case: 'keeps both when only their sub-selections differ',
        query: '{ entity { id owner { name } } entity { owner { nick } } }',
        expected: '{ entity { owner { name } id } entity { owner { nick } } }',
        provides: '{ owner { name nick } }',
      },
      {
        case: 'keeps each field in its fragment when an earlier fragment is removed',
        query:
          '{ ... on Query { other } ... on Query { entity { id name } } ... on Query { entity { id description } } }',
        expected:
          '{ ... on Query { entity { name id } } ... on Query { entity { description id } } }',
      },
    ])('when the parent field is selected twice, $case', ({ query, expected, provides }) => {
      expect(print(finalizeForEntitySubgraph(query, provides))).toBe(print(parse(expected)));
    });

    test.each([
      { case: 'without conditions', entity: (i: number) => `entity { id n${i}: name }` },
      {
        case: 'under the same condition',
        entity: (i: number) => `entity @include(if: true) { id n${i}: name }`,
      },
      {
        case: 'under the same condition, and once without it',
        entity: (i: number) => `entity ${i ? '@include(if: true)' : ''} { id n${i}: name }`,
      },
      {
        case: 'under different conditions',
        entity: (i: number) => `entity @include(if: $v${i}) { id n${i}: name }`,
      },
      {
        case: 'under different conditions, and only one parent is left',
        entity: (i: number) => `entity ${i ? `@include(if: $v${i}) {` : '{ id'} n${i}: name }`,
      },
      {
        case: 'under different conditions, and every second parent has only provided fields',
        entity: (i: number) => `entity @include(if: $v${i}) { ${i % 2 ? 'id' : ''} n${i}: name }`,
      },
    ])('sends each provided field once when its parent is selected often, $case', ({ entity }) => {
      const indexes = Array.from({ length: 50 }, (_, i) => i);
      const variables = indexes.map(i => `$v${i}: Boolean = true`);
      const document = finalizeForEntitySubgraph(
        `query (${variables}) { ${indexes.map(entity).join(' ')} }`,
      );
      expect(print(document).match(/\bname\b/g)).toHaveLength(indexes.length);
    });

    test('does not send a provided field that an override routes to another subgraph', () => {
      const document = finalizeForEntitySubgraph(
        '{ entity { id name } entity { id description } }',
        undefined,
        {
          context: {},
          subschemaConfig: {
            merge: { Entity: { fields: { name: { override: () => false } } } },
          } as any,
        },
      );
      expect(print(document)).toBe(print(parse('{ entity { id } entity { description id } }')));
    });

    test.each([
      {
        case: 'on an earlier selection of the parent',
        query: '{ entity { id ... @defer { name } } entity { id } }',
        expected: '{ entity { ... { name } id } entity { id } }',
      },
      {
        case: 'on a named fragment',
        query: '{ entity { id ...Name @defer } } fragment Name on Entity { name }',
        expected: '{ entity { ... on Entity { name } id } }',
      },
      {
        case: 'that is turned off',
        query: '{ entity { id ... @defer(if: false) { name } } }',
        expected: '{ entity { ... { name } id } }',
      },
      {
        case: '(@stream) on a nested list',
        query: '{ entity { id subCategories @stream { name } } }',
        expected: '{ entity { subCategories { name } id } }',
        provides: '{ subCategories { name } }',
      },
    ])(
      'keeps @defer at the gateway for a provided field $case',
      ({ query, expected, provides }) => {
        expect(print(finalizeForEntitySubgraph(query, provides))).toBe(print(parse(expected)));
      },
    );

    test.each([
      {
        case: 'a named fragment',
        query: '{ entity { id ...Named } } fragment Named on Named { name }',
        expected: '{ entity { id } }',
      },
      {
        case: 'a named fragment on an earlier selection of the parent',
        query:
          '{ entity { id ...Named } entity { id description } } fragment Named on Named { name }',
        expected: '{ entity { id } entity { description id } }',
      },
      {
        case: 'a conditional named fragment',
        query: '{ entity { id ...Named @include(if: true) } } fragment Named on Named { name }',
        expected: '{ entity { id } }',
      },
      {
        case: 'an inline fragment',
        query: '{ entity { id description ... on Named { name } } }',
        expected: '{ entity { description id } }',
      },
      {
        case: 'a nested fragment',
        query: '{ entity { id owner { nick ... on Named { name } } } }',
        expected: '{ entity { owner { nick } id } }',
        provides: '{ owner { name nick } }',
      },
    ])(
      'drops provided fields in $case on a type the subgraph does not have',
      ({ query, expected, provides }) => {
        expect(print(finalizeForEntitySubgraph(query, provides))).toBe(print(parse(expected)));
      },
    );

    test.each(['...AFields ...BFields', '...BFields ...AFields'])(
      'keeps a provided field of a shared fragment on each type: %s',
      spreads => {
        const document = finalizeForEntitySubgraph(
          `{ entity { id ${spreads} } }
          fragment AFields on A { ...Common }
          fragment BFields on B { ...Common }
          fragment Common on Entity { name }`,
          '{ name }',
          {
            targetSchema: buildSchema(/* GraphQL */ `
              type Query {
                entity: Entity
              }
              interface Entity {
                id: ID!
              }
              type A implements Entity {
                id: ID!
              }
              type B implements Entity {
                id: ID!
              }
            `),
          },
        );
        const printed = print(document);
        expect(printed).toMatch(/on A \{\s+name/);
        expect(printed).toMatch(/on B \{\s+name/);
      },
    );

    test('keeps a diamond of fragments on two types small for provided fields', () => {
      const chain = Array.from(
        { length: 16 },
        (_, i) => `fragment F${i} on Entity { ...L${i} ...R${i} }
        fragment L${i} on A { ...F${i + 1} }
        fragment R${i} on A { ...F${i + 1} }`,
      ).join('\n');
      const document = finalizeForEntitySubgraph(
        `{ entity { id ...F0 } }\n${chain}\nfragment F16 on Entity { name }`,
        '{ name }',
        {
          targetSchema: buildSchema(/* GraphQL */ `
            type Query {
              entity: Entity
            }
            interface Entity {
              id: ID!
            }
            type A implements Entity {
              id: ID!
            }
            type B implements Entity {
              id: ID!
            }
          `),
        },
      );
      expect(print(document.definitions[0]!).match(/\bname\b/g)?.length).toBe(1);
    });

    test('reads a shared fragment chain once for provided fields', () => {
      const chain = Array.from(
        { length: 40 },
        (_, i) => `fragment F${i} on Entity { ...F${i + 1} ...F${i + 1} }`,
      ).join('\n');
      const document = finalizeForEntitySubgraph(
        `{ entity { id ...F0 } }\n${chain}\nfragment F40 on Entity { name }`,
      );
      expect(print(document.definitions[0]!)).toBe(
        print(parse('{ entity { ... on Entity { name } id ...F0 } }')),
      );
    });

    test('forwards @defer of a provided field to a subgraph that opted in', () => {
      const document = finalizeForEntitySubgraph(
        '{ entity { id ... @defer { name } } }',
        undefined,
        {
          subschemaConfig: { defer: true } as any,
        },
      );
      expect(print(document)).toBe(print(parse('{ entity { ... @defer { name } id } }')));
    });

    // When two concrete implementations of an interface declare the same
    // field with different nullabilities, the gateway rewrites one of the
    // two with a synthetic `_nullable_` / `_nonNullable_` alias so the
    // outgoing subgraph query stays valid under
    // OverlappingFieldsCanBeMerged. The `@provides` injection step must
    // still find the user's original selection set when looking up by the
    // post-rewrite path; otherwise the providing branch silently drops
    // requested fields. The fallback path lookup keyed by field name (not
    // alias) is what makes this work.
    test('still resolves @provides when the field is rewritten with a synthetic _nullable_ alias', () => {
      const targetSchema = buildSchema(/* GraphQL */ `
        type Query {
          thing: Thing
        }

        interface Thing {
          id: ID!
        }

        type ConcreteA implements Thing {
          id: ID!
          entity: Entity!
        }

        type ConcreteB implements Thing {
          id: ID!
          entity: Entity
        }

        type Entity {
          id: ID!
          name: String
          description: String
        }
      `);

      const subschema = {} as any;
      const providedSelectionSet = (
        parse(/* GraphQL */ `
          {
            name
            description
          }
        `).definitions[0] as any
      ).selectionSet;
      const providedSelectionsByField = new Map([
        [
          subschema,
          {
            entity: providedSelectionSet,
          },
        ],
      ]);
      const context = {
        targetSchema,
        subschema,
        info: {
          schema: {
            extensions: {
              stitchingInfo: {
                mergedTypes: {
                  ConcreteA: { providedSelectionsByField },
                  ConcreteB: { providedSelectionsByField },
                },
              },
            },
          },
        },
      } as unknown as DelegationContext;

      const query = parse(/* GraphQL */ `
        query {
          thing {
            ... on ConcreteA {
              entity {
                id
                description
              }
            }
            ... on ConcreteB {
              entity {
                id
                description
              }
            }
          }
        }
      `);

      let aliasRewriteCount = 0;
      const filteredQuery = finalizeGatewayRequest({ document: query }, context, () => {
        aliasRewriteCount++;
      });

      // Sanity check: the alias rewrite was actually triggered, otherwise
      // this test no longer covers the fallback path.
      expect(aliasRewriteCount).toBeGreaterThan(0);

      const printed = print(filteredQuery.document);
      // The alias appears on the nullable branch.
      expect(printed).toMatch(/_nullable_entity:\s*entity/);
      // The aliased branch still receives the requested @provides field
      // (`description`), proving the lookup found the original selection
      // set via the field-name fallback rather than the synthetic alias.
      const aliasMatch = printed.match(/_nullable_entity:\s*entity\s*\{([^}]*)\}/);
      // Require two `description` selections: the client field and the
      // @provides-injected copy (alias rewrite must not drop either).
      expect(aliasMatch?.[1]?.match(/\bdescription\b/g)?.length).toBe(2);
      // And the unrequested @provides field (`name`) must NOT have been
      // injected on either branch.
      expect(printed).not.toMatch(/(?<!__type)\bname\b/);
    });
  });
});
