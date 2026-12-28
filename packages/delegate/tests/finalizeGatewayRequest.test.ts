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
    function buildEntityScenario() {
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
                            entity: (
                              parse(/* GraphQL */ `
                                {
                                  name
                                  description
                                }
                              `).definitions[0] as any
                            ).selectionSet,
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
