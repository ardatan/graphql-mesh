import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, print } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { addMocksToSchema } from '@graphql-tools/mock';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import { extractPercentageFromLabel } from '../src/utils';
import { getStitchedSchemaFromLocalSchemas } from './getStitchedSchemaFromLocalSchemas';

/** Gateway sets which override labels are active for this request. */
const OVERRIDE_LABELS_CONTEXT_KEY = Symbol.for('hive.gateway.overrideLabels');

function contextWithLabels(...labels: string[]) {
  return {
    [OVERRIDE_LABELS_CONTEXT_KEY]: new Set(labels),
  };
}

describe('Progressive Override', () => {
  describe('Label processing', () => {
    it('from the root level', async () => {
      const schema = await getStitchedSchemaFromLocalSchemas({
        localSchemas: {
          a: buildSubgraphSchema([
            {
              typeDefs: parse(/* GraphQL */ `
                type Query {
                  foo: Foo
                }

                type Foo @key(fields: "id") {
                  id: ID!
                  value: String @override(from: "b", label: "take_a")
                }

                extend schema
                  @link(
                    url: "https://specs.apollo.dev/federation/v2.7"
                    import: ["@key", "@override"]
                  ) {
                  query: Query
                }
              `),
              resolvers: {
                Query: {
                  foo() {
                    return {
                      id: '1',
                      value: 'Value from A for id: 1',
                    };
                  },
                },
              },
            },
          ]),
          b: buildSubgraphSchema([
            {
              typeDefs: parse(/* GraphQL */ `
                type Foo @key(fields: "id") {
                  id: ID!
                  value: String
                }
              `),
              resolvers: {
                Foo: {
                  value(parent: any) {
                    return `Value from B for id: ${parent.id}`;
                  },
                },
              },
            },
          ]),
        },
      });

      const document = parse(/* GraphQL */ `
        {
          foo {
            id
            value
          }
        }
      `);

      // Gateway resolved header x-label=take_a → activeLabels { take_a }
      expect(
        await normalizedExecutor({
          schema,
          document,
          contextValue: contextWithLabels('take_a'),
        }),
      ).toEqual({
        data: {
          foo: {
            id: '1',
            value: 'Value from A for id: 1',
          },
        },
      });

      // No active labels → source (B) keeps value
      expect(
        await normalizedExecutor({
          schema,
          document,
          contextValue: contextWithLabels(),
        }),
      ).toEqual({
        data: {
          foo: {
            id: '1',
            value: 'Value from B for id: 1',
          },
        },
      });
    });

    it('standalone handleProgressiveOverride before plan cache (no gateway bag)', async () => {
      const localSchemas = {
        a: buildSubgraphSchema([
          {
            typeDefs: parse(/* GraphQL */ `
              type Query {
                foo: Foo
              }

              type Foo @key(fields: "id") {
                id: ID!
                value: String @override(from: "b", label: "canary")
              }

              extend schema
                @link(
                  url: "https://specs.apollo.dev/federation/v2.7"
                  import: ["@key", "@override"]
                ) {
                query: Query
              }
            `),
            resolvers: {
              Query: {
                foo() {
                  return {
                    id: '1',
                    value: 'Value from A for id: 1',
                  };
                },
              },
            },
          },
        ]),
        b: buildSubgraphSchema([
          {
            typeDefs: parse(/* GraphQL */ `
              type Foo @key(fields: "id") {
                id: ID!
                value: String
              }
            `),
            resolvers: {
              Foo: {
                value(parent: any) {
                  return `Value from B for id: ${parent.id}`;
                },
              },
            },
          },
        ]),
      };

      const document = parse(/* GraphQL */ `
        {
          foo {
            id
            value
          }
        }
      `);

      // No OVERRIDE_LABELS_CONTEXT_KEY: standalone callback must win at plan time.
      const schemaOn = await getStitchedSchemaFromLocalSchemas({
        localSchemas,
        handleProgressiveOverride: () => true,
      });
      expect(
        await normalizedExecutor({
          schema: schemaOn,
          document,
          contextValue: {},
        }),
      ).toEqual({
        data: {
          foo: {
            id: '1',
            value: 'Value from A for id: 1',
          },
        },
      });

      const schemaOff = await getStitchedSchemaFromLocalSchemas({
        localSchemas,
        handleProgressiveOverride: () => false,
      });
      expect(
        await normalizedExecutor({
          schema: schemaOff,
          document,
          contextValue: {},
        }),
      ).toEqual({
        data: {
          foo: {
            id: '1',
            value: 'Value from B for id: 1',
          },
        },
      });

      // Explicit empty gateway bag stays authoritative over a true standalone handler.
      const schemaGatewayWins = await getStitchedSchemaFromLocalSchemas({
        localSchemas,
        handleProgressiveOverride: () => true,
      });
      expect(
        await normalizedExecutor({
          schema: schemaGatewayWins,
          document,
          contextValue: contextWithLabels(),
        }),
      ).toEqual({
        data: {
          foo: {
            id: '1',
            value: 'Value from B for id: 1',
          },
        },
      });
    });

    it('standalone handleProgressiveOverride receives GraphQLResolveInfo', async () => {
      const localSchemas = {
        a: buildSubgraphSchema([
          {
            typeDefs: parse(/* GraphQL */ `
              type Query {
                foo: Foo
              }

              type Foo @key(fields: "id") {
                id: ID!
                value: String @override(from: "b", label: "canary")
              }

              extend schema
                @link(
                  url: "https://specs.apollo.dev/federation/v2.7"
                  import: ["@key", "@override"]
                ) {
                query: Query
              }
            `),
            resolvers: {
              Query: {
                foo() {
                  return {
                    id: '1',
                    value: 'Value from A for id: 1',
                  };
                },
              },
            },
          },
        ]),
        b: buildSubgraphSchema([
          {
            typeDefs: parse(/* GraphQL */ `
              type Foo @key(fields: "id") {
                id: ID!
                value: String
              }
            `),
            resolvers: {
              Foo: {
                value(parent: any) {
                  return `Value from B for id: ${parent.id}`;
                },
              },
            },
          },
        ]),
      };

      const schema = await getStitchedSchemaFromLocalSchemas({
        localSchemas,
        handleProgressiveOverride: (_label, _context, info) =>
          info?.operation?.name?.value === 'Canary',
      });

      expect(
        await normalizedExecutor({
          schema,
          document: parse(/* GraphQL */ `
            query Canary {
              foo {
                id
                value
              }
            }
          `),
          contextValue: {},
        }),
      ).toEqual({
        data: {
          foo: {
            id: '1',
            value: 'Value from A for id: 1',
          },
        },
      });

      expect(
        await normalizedExecutor({
          schema,
          document: parse(/* GraphQL */ `
            query Other {
              foo {
                id
                value
              }
            }
          `),
          contextValue: {},
        }),
      ).toEqual({
        data: {
          foo: {
            id: '1',
            value: 'Value from B for id: 1',
          },
        },
      });
    });

    describe('from a nested level', () => {
      async function buildGw() {
        return getStitchedSchemaFromLocalSchemas({
          localSchemas: {
            a: buildSubgraphSchema([
              {
                typeDefs: parse(/* GraphQL */ `
                  type Query {
                    foo: Foo
                  }

                  type Foo @key(fields: "id") {
                    id: ID!
                    bar: Bar
                  }
                  type Bar @key(fields: "id") {
                    id: ID!
                  }
                `),
                resolvers: {
                  Query: {
                    foo() {
                      return {
                        id: '1',
                        bar: { id: '2' },
                      };
                    },
                  },
                },
              },
            ]),
            b: buildSubgraphSchema([
              {
                typeDefs: parse(/* GraphQL */ `
                  type Foo @key(fields: "id") {
                    id: ID!
                    bar: Bar
                  }
                  type Bar @key(fields: "id") {
                    id: ID!
                    bValue: String
                    value: String
                  }
                `),
                resolvers: {
                  Foo: {
                    bar(parent: any) {
                      return {
                        id: parent.bar.id,
                      };
                    },
                  },
                  Bar: {
                    __resolveReference(parent: any) {
                      return {
                        id: parent.id,
                      };
                    },
                    bValue(parent: any) {
                      return `B Value from B for Bar id: ${parent.id}`;
                    },
                    value(parent: any) {
                      return `Value from B for Bar id: ${parent.id}`;
                    },
                  },
                },
              },
            ]),
            c: buildSubgraphSchema([
              {
                typeDefs: parse(/* GraphQL */ `
                  type Query {
                    _: Boolean
                  }
                  type Bar @key(fields: "id") {
                    id: ID!
                    cValue: String
                    value: String @override(from: "b", label: "take_c")
                  }
                  extend schema
                    @link(
                      url: "https://specs.apollo.dev/federation/v2.7"
                      import: ["@key", "@override"]
                    ) {
                    query: Query
                  }
                `),
                resolvers: {
                  Bar: {
                    __resolveReference(parent: any) {
                      return {
                        id: parent.id,
                      };
                    },
                    cValue(parent: any) {
                      return `C Value from C for Bar id: ${parent.id}`;
                    },
                    value(parent: any) {
                      return `Value from C for Bar id: ${parent.id}`;
                    },
                  },
                },
              },
            ]),
          },
        });
      }

      const nestedDocument = parse(/* GraphQL */ `
        query {
          foo {
            id
            bar {
              id
              bValue
              cValue
              value
            }
          }
        }
      `);

      it('overrides if the flag is true', async () => {
        const schema = await buildGw();

        expect(
          await normalizedExecutor({
            schema,
            document: nestedDocument,
            contextValue: contextWithLabels('take_c'),
          }),
        ).toEqual({
          data: {
            foo: {
              id: '1',
              bar: {
                id: '2',
                bValue: 'B Value from B for Bar id: 2',
                cValue: 'C Value from C for Bar id: 2',
                value: 'Value from C for Bar id: 2',
              },
            },
          },
        });
      });

      it('does not override if the flag is false', async () => {
        const schema = await buildGw();

        expect(
          await normalizedExecutor({
            schema,
            document: nestedDocument,
            contextValue: contextWithLabels(),
          }),
        ).toEqual({
          data: {
            foo: {
              id: '1',
              bar: {
                id: '2',
                bValue: 'B Value from B for Bar id: 2',
                cValue: 'C Value from C for Bar id: 2',
                value: 'Value from B for Bar id: 2',
              },
            },
          },
        });
      });
    });
  });

  describe('percent(x) parsing', () => {
    it('support integers', () => {
      expect(extractPercentageFromLabel('percent(10)')).toBe(10);
    });
    it('support floats', () => {
      expect(extractPercentageFromLabel('percent(12.5)')).toBe(12.5);
    });
    it('returns undefined for non-matching labels', () => {
      expect(extractPercentageFromLabel('custom_label')).toBeUndefined();
      expect(extractPercentageFromLabel('percentile(10)')).toBeUndefined();
    });
    it('throws for out-of-bound numbers', () => {
      expect(() => extractPercentageFromLabel('percent(150)')).toThrow(
        'Expected a percentage value between 0 and 100, got 150',
      );
    });
    it('throws for malformed percent labels', () => {
      expect(() => extractPercentageFromLabel('percent()')).toThrow(
        'Expected a number in percent(x), got: percent()',
      );
      expect(() => extractPercentageFromLabel('percent(foo)')).toThrow(
        'Expected a number in percent(x), got: percent(foo)',
      );
    });
  });

  it('standalone override closures use stitchingInfo handler after onStitchingOptions replace', async () => {
    // Closures must not capture the initial opts handler — onStitchingOptions
    // may replace handleProgressiveOverride on stitchingInfo.
    const localSchemas = {
      a: buildSubgraphSchema([
        {
          typeDefs: parse(/* GraphQL */ `
            type Query {
              foo: Foo
            }

            type Foo @key(fields: "id") {
              id: ID!
              value: String @override(from: "b", label: "canary")
            }

            extend schema
              @link(
                url: "https://specs.apollo.dev/federation/v2.7"
                import: ["@key", "@override"]
              ) {
              query: Query
            }
          `),
          resolvers: {
            Query: {
              foo() {
                return {
                  id: '1',
                  value: 'Value from A for id: 1',
                };
              },
            },
          },
        },
      ]),
      b: buildSubgraphSchema([
        {
          typeDefs: parse(/* GraphQL */ `
            type Foo @key(fields: "id") {
              id: ID!
              value: String
            }
          `),
          resolvers: {
            Foo: {
              value(parent: any) {
                return `Value from B for id: ${parent.id}`;
              },
            },
          },
        },
      ]),
    };

    // Initial handler always off; replacement turns canary on.
    const schema = await getStitchedSchemaFromLocalSchemas({
      localSchemas,
      handleProgressiveOverride: () => false,
      onStitchingOptions(opts) {
        opts.handleProgressiveOverride = () => true;
      },
    });

    const stitchingInfo = schema.extensions?.stitchingInfo as any;
    expect(stitchingInfo?.handleProgressiveOverride?.('canary', {}, {})).toBe(true);

    // Invoke destination/source field overrides with no labels bag — must
    // consult live stitchingInfo handler (not the captured initial false).
    // Select closures by subgraph identity (not by returned boolean) so a
    // swapped capture cannot pass the direct assertions.
    const fooMerged = stitchingInfo?.mergedTypes?.Foo;
    let destOverride: ((context: any, info: any) => boolean) | undefined;
    let sourceOverride: ((context: any, info: any) => boolean) | undefined;
    if (fooMerged?.targetSubschemas) {
      for (const sub of fooMerged.targetSubschemas.keys()) {
        const ov = sub.merge?.Foo?.fields?.value?.override;
        if (typeof ov !== 'function') continue;
        const name = String(sub.name ?? '');
        // `A` owns `@override(from: "b")` (destination); `B` is the source.
        if (name === 'A') destOverride = ov;
        if (name === 'B') sourceOverride = ov;
      }
    }
    expect(destOverride).toBeDefined();
    expect(sourceOverride).toBeDefined();
    expect(destOverride!({}, { schema })).toBe(true);
    expect(sourceOverride!({}, { schema })).toBe(false);

    expect(
      await normalizedExecutor({
        schema,
        document: parse(/* GraphQL */ `
          {
            foo {
              id
              value
            }
          }
        `),
        contextValue: {},
      }),
    ).toEqual({
      data: {
        foo: {
          id: '1',
          value: 'Value from A for id: 1',
        },
      },
    });
  });

  describe('simple-progressive-overrides', () => {
    it('progressive_override_percentage_test', async () => {
      const plan: {
        subgraph: string;
        query: string;
      }[] = [];
      const schema = getStitchedSchemaFromSupergraphSdl({
        supergraphSdl: readFileSync(
          join(__dirname, './fixtures/simple-progressive-overrides.supergraph.graphql'),
          'utf-8',
        ),
        onSubschemaConfig(subschemaConfig) {
          const mockedSchema = addMocksToSchema({
            schema: subschemaConfig.schema,
          });
          const executor = createDefaultExecutor(mockedSchema);
          subschemaConfig.executor = function executionRequest(executionRequest) {
            const query = print(executionRequest.document);
            if (
              !plan.some(item => item.query === query && item.subgraph === subschemaConfig.name)
            ) {
              plan.push({
                subgraph: subschemaConfig.name,
                query,
              });
            }
            return executor(executionRequest);
          };
        },
        batch: true,
      });
      const document = parse(/* GraphQL */ `
        query {
          aFeed {
            createdAt
          }
          bFeed {
            createdAt
          }
        }
      `);

      // Gateway: rng 0.5 < 0.75 → percent(75) active
      await normalizedExecutor({
        schema,
        document,
        contextValue: contextWithLabels('percent(75)'),
      });

      expect(JSON.stringify(plan)).toMatchSnapshot();

      plan.splice(0, plan.length);

      // Gateway: rng 0.9 >= 0.75 → percent(75) inactive
      await normalizedExecutor({
        schema,
        document,
        contextValue: contextWithLabels(),
      });

      expect(JSON.stringify(plan)).toMatchSnapshot();
    });

    it('progressive_override_label_test', async () => {
      const plan: {
        subgraph: string;
        query: string;
      }[] = [];
      const schema = getStitchedSchemaFromSupergraphSdl({
        supergraphSdl: readFileSync(
          join(__dirname, './fixtures/simple-progressive-overrides.supergraph.graphql'),
          'utf-8',
        ),
        onSubschemaConfig(subschemaConfig) {
          const mockedSchema = addMocksToSchema({
            schema: subschemaConfig.schema,
          });
          const executor = createDefaultExecutor(mockedSchema);
          subschemaConfig.executor = function executionRequest(executionRequest) {
            const query = print(executionRequest.document).trim();
            if (
              !plan.some(item => item.query === query && item.subgraph === subschemaConfig.name)
            ) {
              plan.push({
                subgraph: subschemaConfig.name,
                query,
              });
            }
            return executor(executionRequest);
          };
        },
        batch: true,
      });
      const document = parse(/* GraphQL */ `
        query {
          feed {
            id
          }
        }
      `);

      // Gateway resolved feed_in_b → active
      await normalizedExecutor({
        schema,
        document,
        contextValue: contextWithLabels('feed_in_b'),
      });

      expect(JSON.stringify(plan)).toMatchSnapshot();

      plan.splice(0, plan.length);

      // Different flag → feed_in_b inactive
      await normalizedExecutor({
        schema,
        document,
        contextValue: contextWithLabels(),
      });

      expect(JSON.stringify(plan)).toMatchSnapshot();
    });
  });
});
