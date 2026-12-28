import {
  buildSchema,
  Kind,
  parse,
  print,
  validate,
  type DocumentNode,
  type ExecutionResult,
} from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import {
  buildQueryPlan,
  fieldConfigsWithContextArguments,
  getBackboneExecutorBySchema,
  injectContextBridgesIntoSelections,
  parseContextSelectionPath,
  readContextValue,
  resolveContextAncestor,
} from '@graphql-tools/stitch';
import type { ExecutionRequest } from '@graphql-tools/utils';
import { planTree } from '../../stitch/tests/backbone/planTree';
import {
  getStitchedSchemaFromSupergraphSdl,
  getStitchingOptionsFromSupergraphSdl,
} from '../src/supergraph';

/**
 * Hand-written join v0.5 supergraph matching Guild composition output for:
 * User @context(name: "userContext") + Transaction.amount(code: @fromContext).
 */
const SUPERGRAPH_SDL = /* GraphQL */ `
  schema
    @link(url: "https://specs.apollo.dev/link/v1.0")
    @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
    @link(url: "https://specs.apollo.dev/context/v0.1", for: SECURITY) {
    query: Query
  }

  directive @join__graph(name: String!, url: String!) on ENUM_VALUE
  directive @join__field(
    graph: join__Graph
    requires: join__FieldSet
    provides: join__FieldSet
    type: String
    external: Boolean
    override: String
    usedOverridden: Boolean
    overrideLabel: String
    contextArguments: [join__ContextArgument!]
  ) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION
  input join__ContextArgument {
    name: String!
    type: String!
    context: String!
    selection: join__FieldValue!
  }
  directive @join__type(
    graph: join__Graph!
    key: join__FieldSet
    extension: Boolean! = false
    resolvable: Boolean! = true
    isInterfaceObject: Boolean! = false
  ) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
  directive @link(
    url: String
    as: String
    for: link__Purpose
    import: [link__Import]
  ) repeatable on SCHEMA
  directive @context(name: String!) repeatable on OBJECT | INTERFACE | UNION

  scalar join__FieldSet
  scalar join__FieldValue
  scalar link__Import
  enum link__Purpose {
    SECURITY
    EXECUTION
  }
  enum join__Graph {
    ACCOUNTS @join__graph(name: "accounts", url: "http://accounts")
  }

  type Query @join__type(graph: ACCOUNTS) {
    users: [User]
  }

  type User @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__userContext") {
    id: ID!
    currency: String
    transactions: [Transaction]
  }

  type Transaction @join__type(graph: ACCOUNTS, key: "id") {
    id: ID!
    amount: Int
      @join__field(
        graph: ACCOUNTS
        contextArguments: [
          {
            context: "accounts__userContext"
            name: "code"
            type: "String"
            selection: " { currency }"
          }
        ]
      )
  }
`;

function createAccountsSubgraph() {
  return buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        extend schema
          @link(
            url: "https://specs.apollo.dev/federation/v2.8"
            import: ["@key", "@context", "@fromContext"]
          )

        type Query {
          users: [User]
        }

        type User @key(fields: "id") @context(name: "userContext") {
          id: ID!
          currency: String
          transactions: [Transaction]
        }

        type Transaction @key(fields: "id") {
          id: ID!
          amount(code: String @fromContext(field: "$userContext { currency }")): Int
        }
      `),
      resolvers: {
        Query: {
          users: () => [
            {
              id: 'u1',
              currency: 'USD',
              transactions: [
                { __typename: 'Transaction', id: 't1' },
                { __typename: 'Transaction', id: 't2' },
              ],
            },
            {
              id: 'u2',
              currency: 'EUR',
              transactions: [{ __typename: 'Transaction', id: 't3' }],
            },
          ],
        },
        Transaction: {
          amount: (_: unknown, { code }: { code?: string | null }) => {
            if (code === 'USD') {
              return 100;
            }
            if (code === 'EUR') {
              return 90;
            }
            return null;
          },
          __resolveReference: (ref: { id: string }) => ({
            __typename: 'Transaction',
            id: ref.id,
          }),
        },
        User: {
          __resolveReference: (ref: { id: string }) => ({
            __typename: 'User',
            id: ref.id,
            currency: ref.id === 'u1' ? 'USD' : 'EUR',
          }),
        },
      },
    },
  ]);
}

function createGateway() {
  const accounts = createAccountsSubgraph();
  return getStitchedSchemaFromSupergraphSdl({
    supergraphSdl: SUPERGRAPH_SDL,
    onSubschemaConfig(subschema) {
      subschema.executor = createDefaultExecutor(accounts);
    },
  });
}

describe('Federation @context / @fromContext', () => {
  it('records context providers and contextArguments on merge fields', () => {
    const schema = createGateway();
    const stitchingInfo = schema.extensions?.stitchingInfo as {
      contextProviders?: Record<string, string[]>;
      subschemaMap: Map<unknown, { merge?: Record<string, { fields?: Record<string, unknown> }> }>;
    };
    expect(stitchingInfo.contextProviders?.['accounts__userContext']).toContain('User');
    // Providers live on stitchingInfo via stitchSchemas({ contextProviders }),
    // not schema.extensions.contextProviders.
    expect(
      (schema.extensions as { contextProviders?: unknown } | undefined)?.contextProviders,
    ).toBeUndefined();
    let found = false;
    for (const [, sub] of stitchingInfo.subschemaMap) {
      const amount = sub.merge?.Transaction?.fields?.amount as
        { contextArguments?: unknown[] } | undefined;
      if (amount?.contextArguments?.length) {
        found = true;
        expect(amount.contextArguments[0]).toMatchObject({
          name: 'code',
          context: 'accounts__userContext',
        });
      }
    }
    expect(found).toBe(true);
    // Public API schema omits the contextual argument.
    const tx = schema.getType('Transaction') as any;
    expect(tx.getFields().amount.args).toHaveLength(0);
  });

  it('feeds contextProviders as a stitchSchemas option from supergraph SDL', () => {
    const opts = getStitchingOptionsFromSupergraphSdl({
      supergraphSdl: SUPERGRAPH_SDL,
      onSubschemaConfig(subschema) {
        subschema.executor = createDefaultExecutor(createAccountsSubgraph());
      },
    });
    expect(opts.contextProviders?.['accounts__userContext']).toContain('User');
    expect(opts).not.toHaveProperty('schemaExtensions');
  });

  it('does not store executor or progressive-override fields on stitchingInfo', () => {
    const schema = createGateway();
    const stitchingInfo = schema.extensions?.stitchingInfo as Record<string, unknown>;
    expect(stitchingInfo).not.toHaveProperty('backboneExecutor');
    expect(stitchingInfo).not.toHaveProperty('backboneExecutorOptions');
    expect(stitchingInfo).not.toHaveProperty('overrideLabels');
    expect(stitchingInfo).not.toHaveProperty('handleProgressiveOverride');
    expect(
      (schema.extensions as { backboneExecutor?: unknown } | undefined)?.backboneExecutor,
    ).toBeUndefined();
    expect(
      (schema.extensions as { overrideLabels?: unknown } | undefined)?.overrideLabels,
    ).toBeUndefined();
    expect(
      (schema.extensions as { handleProgressiveOverride?: unknown } | undefined)
        ?.handleProgressiveOverride,
    ).toBeUndefined();
    // Root proxies survive filter mapSchema (no federation re-attach).
    const rootResolve = schema.getQueryType()?.getFields().users?.resolve;
    expect(rootResolve?.name).toBe('backboneRootProxyingResolver');
  });

  it('plans a context-bearing entity node with parentDepth rewrite', () => {
    const schema = createGateway();
    const document = parse(/* GraphQL */ `
      {
        users {
          transactions {
            amount
          }
        }
      }
    `);
    const operation = document.definitions[0] as import('graphql').OperationDefinitionNode;
    const plan = buildQueryPlan(schema, operation, {}, undefined);
    expect(plan.incomplete).toBe(false);
    let found = false;
    const walk = (node: any) => {
      if (!node) {
        return;
      }
      if (node.kind === 'Fetch' && node.contextArguments?.length) {
        found = true;
        expect(node.contextArguments[0].parentDepth).toBe(1);
        expect(node.contextArguments[0].argName).toBe('code');
        expect(node.contextArguments[0].fieldName).toBe('amount');
        expect(node.contextArguments[0].selectionPath).toEqual([
          { Key: 'currency', ResponseKey: 'currency' },
        ]);
        expect(print(node.selectionSet)).toContain('amount');
      }
      if (node.nodes) {
        for (const child of node.nodes) {
          walk(child);
        }
      }
      if (node.continue) {
        walk(node.continue);
      }
      if (node.aliases) {
        for (const a of node.aliases) {
          if (a.contextArguments?.length) {
            found = true;
            expect(a.contextArguments[0].parentDepth).toBe(1);
          }
        }
      }
    };
    walk(planTree(plan));
    expect(found).toBe(true);
  });

  it('fills @fromContext from the nearest ancestor across distinct currencies', async () => {
    const schema = createGateway();
    const executor = getBackboneExecutorBySchema(schema);
    const result = await executor({
      document: parse(/* GraphQL */ `
        {
          users {
            transactions {
              amount
            }
          }
        }
      `),
    });
    expect(result).toEqual({
      data: {
        users: [
          { transactions: [{ amount: 100 }, { amount: 100 }] },
          { transactions: [{ amount: 90 }] },
        ],
      },
    });
  });
});

/**
 * Adapted from graphql-hive/gateway#2703 router-runtime context.spec.ts /
 * context-gateway.spec.ts for Mesh stitch backbone + join v0.5.
 */

type Captured = { query: string; variables: Record<string, unknown> | undefined };

const JOIN_PREAMBLE = /* GraphQL */ `
  schema
    @link(url: "https://specs.apollo.dev/link/v1.0")
    @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
    @link(url: "https://specs.apollo.dev/context/v0.1", for: SECURITY) {
    query: Query
  }
  directive @join__graph(name: String!, url: String!) on ENUM_VALUE
  directive @join__field(
    graph: join__Graph
    requires: join__FieldSet
    provides: join__FieldSet
    type: String
    external: Boolean
    override: String
    usedOverridden: Boolean
    overrideLabel: String
    contextArguments: [join__ContextArgument!]
  ) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION
  input join__ContextArgument {
    name: String!
    type: String!
    context: String!
    selection: join__FieldValue!
  }
  directive @join__type(
    graph: join__Graph!
    key: join__FieldSet
    extension: Boolean! = false
    resolvable: Boolean! = true
    isInterfaceObject: Boolean! = false
  ) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
  directive @join__implements(
    graph: join__Graph!
    interface: String!
  ) repeatable on OBJECT | INTERFACE
  directive @link(
    url: String
    as: String
    for: link__Purpose
    import: [link__Import]
  ) repeatable on SCHEMA
  directive @context(name: String!) repeatable on OBJECT | INTERFACE | UNION
  scalar join__FieldSet
  scalar join__FieldValue
  scalar link__Import
  enum link__Purpose {
    SECURITY
    EXECUTION
  }
  enum join__Graph {
    ACCOUNTS @join__graph(name: "accounts", url: "http://accounts")
  }
`;

const BASIC_SUPERGRAPH = /* GraphQL */ `
  ${JOIN_PREAMBLE}
  type Query @join__type(graph: ACCOUNTS) {
    users: [User]
  }
  type User @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__userContext") {
    id: ID!
    currency: String
    transactions: [Transaction]
  }
  type Transaction @join__type(graph: ACCOUNTS, key: "id") {
    id: ID!
    amount: Int
      @join__field(
        graph: ACCOUNTS
        contextArguments: [
          {
            context: "accounts__userContext"
            name: "code"
            type: "String"
            selection: " { currency }"
          }
        ]
      )
  }
`;

const NON_NULL_SUPERGRAPH = /* GraphQL */ `
  ${JOIN_PREAMBLE}
  type Query @join__type(graph: ACCOUNTS) {
    users: [User]
  }
  type User @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__userContext") {
    id: ID!
    currency: String
    transactions: [Transaction]
  }
  type Transaction @join__type(graph: ACCOUNTS, key: "id") {
    id: ID!
    amount: Int
      @join__field(
        graph: ACCOUNTS
        contextArguments: [
          {
            context: "accounts__userContext"
            name: "code"
            type: "String!"
            selection: " { currency }"
          }
        ]
      )
  }
`;

const WRAPPER_SUPERGRAPH = /* GraphQL */ `
  ${JOIN_PREAMBLE}
  type Query @join__type(graph: ACCOUNTS) {
    users: [User]
  }
  type User @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__userContext") {
    id: ID!
    currency: String
    wrapper: Wrapper
  }
  type Wrapper @join__type(graph: ACCOUNTS) {
    transactions: [Transaction]
  }
  type Transaction @join__type(graph: ACCOUNTS, key: "id") {
    id: ID!
    amount: Int
      @join__field(
        graph: ACCOUNTS
        contextArguments: [
          {
            context: "accounts__userContext"
            name: "code"
            type: "String"
            selection: " { currency }"
          }
        ]
      )
  }
`;

const INTERFACE_SUPERGRAPH = /* GraphQL */ `
  ${JOIN_PREAMBLE}
  type Query @join__type(graph: ACCOUNTS) {
    account: Account
  }
  interface Account @join__type(graph: ACCOUNTS) @context(name: "accounts__accountContext") {
    currency: String
    transactions: [Transaction]
  }
  type User implements Account
    @join__implements(graph: ACCOUNTS, interface: "Account")
    @join__type(graph: ACCOUNTS, key: "id")
    @context(name: "accounts__accountContext") {
    id: ID!
    currency: String
    transactions: [Transaction]
  }
  type Other implements Account
    @join__implements(graph: ACCOUNTS, interface: "Account")
    @join__type(graph: ACCOUNTS, key: "id")
    @context(name: "accounts__accountContext") {
    id: ID!
    currency: String
    transactions: [Transaction]
  }
  type Transaction @join__type(graph: ACCOUNTS, key: "id") {
    id: ID!
    fromInterface: Int
      @join__field(
        graph: ACCOUNTS
        contextArguments: [
          {
            context: "accounts__accountContext"
            name: "code"
            type: "String"
            selection: " { currency }"
          }
        ]
      )
  }
`;

const MULTIPLIER_SUPERGRAPH = /* GraphQL */ `
  ${JOIN_PREAMBLE}
  type Query @join__type(graph: ACCOUNTS) {
    users: [User]
  }
  type User @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__userContext") {
    id: ID!
    currency: String
    transactions: [Transaction]
  }
  type Transaction @join__type(graph: ACCOUNTS, key: "id") {
    id: ID!
    amount(multiplier: Int): Int
      @join__field(
        graph: ACCOUNTS
        contextArguments: [
          {
            context: "accounts__userContext"
            name: "code"
            type: "String"
            selection: " { currency }"
          }
        ]
      )
  }
`;

const DUAL_ROOT_SUPERGRAPH = /* GraphQL */ `
  ${JOIN_PREAMBLE}
  type Query @join__type(graph: ACCOUNTS) {
    users: [User]
    secondUsers: [User]
  }
  type User @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__userContext") {
    id: ID!
    currency: String
    transactions: [Transaction]
  }
  type Transaction @join__type(graph: ACCOUNTS, key: "id") {
    id: ID!
    amount: Int
      @join__field(
        graph: ACCOUNTS
        contextArguments: [
          {
            context: "accounts__userContext"
            name: "code"
            type: "String"
            selection: " { currency }"
          }
        ]
      )
  }
`;

/** Direct + wrapped transactions so one selection coalesces paths at depth 1 and 2. */
const MIXED_DEPTH_SUPERGRAPH = /* GraphQL */ `
  ${JOIN_PREAMBLE}
  type Query @join__type(graph: ACCOUNTS) {
    users: [User]
  }
  type User @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__userContext") {
    id: ID!
    currency: String
    transactions: [Transaction]
    wrapper: Wrapper
  }
  type Wrapper @join__type(graph: ACCOUNTS) {
    transactions: [Transaction]
  }
  type Transaction @join__type(graph: ACCOUNTS, key: "id") {
    id: ID!
    amount: Int
      @join__field(
        graph: ACCOUNTS
        contextArguments: [
          {
            context: "accounts__userContext"
            name: "code"
            type: "String"
            selection: " { currency }"
          }
        ]
      )
  }
`;

/** Dual roots + mixed depths: multi-path reachability under one coalesced Fetch. */
const DUAL_ROOT_MIXED_DEPTH_SUPERGRAPH = /* GraphQL */ `
  ${JOIN_PREAMBLE}
  type Query @join__type(graph: ACCOUNTS) {
    users: [User]
    secondUsers: [User]
  }
  type User @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__userContext") {
    id: ID!
    currency: String
    transactions: [Transaction]
    wrapper: Wrapper
  }
  type Wrapper @join__type(graph: ACCOUNTS) {
    transactions: [Transaction]
  }
  type Transaction @join__type(graph: ACCOUNTS, key: "id") {
    id: ID!
    amount: Int
      @join__field(
        graph: ACCOUNTS
        contextArguments: [
          {
            context: "accounts__userContext"
            name: "code"
            type: "String"
            selection: " { currency }"
          }
        ]
      )
  }
`;

function capturingExecutor(inner: ReturnType<typeof createDefaultExecutor>, bag: Captured[]) {
  return (request: ExecutionRequest) => {
    bag.push({
      query: print(request.document as DocumentNode),
      variables: request.variables as Record<string, unknown> | undefined,
    });
    return inner(request);
  };
}

function createUsersSubgraph(opts?: {
  nonNullCode?: boolean;
  withWrapper?: boolean;
  withMixedDepth?: boolean;
  withMultiplier?: boolean;
  withSecondUsers?: boolean;
  /** secondUsers share transaction ids with users (reuse / context key). */
  sharedSecondTx?: boolean;
  nullCurrencyUser?: boolean;
}) {
  const codeArg = opts?.nonNullCode ? 'code: String!' : 'code: String';
  const amountArgs = opts?.withMultiplier
    ? `(${codeArg} @fromContext(field: "$userContext { currency }"), multiplier: Int)`
    : `(${codeArg} @fromContext(field: "$userContext { currency }"))`;
  const userFields = opts?.withMixedDepth
    ? 'id: ID! currency: String transactions: [Transaction] wrapper: Wrapper'
    : opts?.withWrapper
      ? 'id: ID! currency: String wrapper: Wrapper'
      : 'id: ID! currency: String transactions: [Transaction]';
  const wrapperType =
    opts?.withWrapper || opts?.withMixedDepth
      ? /* GraphQL */ `
          type Wrapper {
            transactions: [Transaction]
          }
        `
      : '';
  const secondUsers = opts?.withSecondUsers ? 'secondUsers: [User]' : '';

  return buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        extend schema
          @link(
            url: "https://specs.apollo.dev/federation/v2.8"
            import: ["@key", "@context", "@fromContext"]
          )
        type Query {
          users: [User]
          ${secondUsers}
        }
        type User @key(fields: "id") @context(name: "userContext") {
          ${userFields}
        }
        ${wrapperType}
        type Transaction @key(fields: "id") {
          id: ID!
          amount${amountArgs}: Int
        }
      `),
      resolvers: {
        Query: {
          users: () => {
            const base = [
              {
                id: 'u1',
                currency: 'USD',
                ...(opts?.withMixedDepth
                  ? {
                      transactions: [{ __typename: 'Transaction', id: 't1' }],
                      wrapper: {
                        transactions: [{ __typename: 'Transaction', id: 't2' }],
                      },
                    }
                  : opts?.withWrapper
                    ? {
                        wrapper: {
                          transactions: [
                            { __typename: 'Transaction', id: 't1' },
                            { __typename: 'Transaction', id: 't2' },
                          ],
                        },
                      }
                    : {
                        transactions: [
                          { __typename: 'Transaction', id: 't1' },
                          { __typename: 'Transaction', id: 't2' },
                        ],
                      }),
              },
              {
                id: 'u2',
                currency: 'EUR',
                ...(opts?.withMixedDepth
                  ? {
                      transactions: [{ __typename: 'Transaction', id: 't3' }],
                      wrapper: {
                        transactions: [{ __typename: 'Transaction', id: 't4' }],
                      },
                    }
                  : opts?.withWrapper
                    ? {
                        wrapper: {
                          transactions: [{ __typename: 'Transaction', id: 't3' }],
                        },
                      }
                    : {
                        transactions: [{ __typename: 'Transaction', id: 't3' }],
                      }),
              },
            ];
            if (opts?.nullCurrencyUser) {
              base.push({
                id: 'u3',
                currency: null as any,
                ...(opts?.withWrapper
                  ? {
                      wrapper: {
                        transactions: [{ __typename: 'Transaction', id: 't4' }],
                      },
                    }
                  : {
                      transactions: [{ __typename: 'Transaction', id: 't4' }],
                    }),
              });
            }
            return base;
          },
          secondUsers: () => [
            {
              id: 's1',
              currency: 'GBP',
              ...(opts?.withMixedDepth
                ? {
                    transactions: [
                      {
                        __typename: 'Transaction',
                        id: opts?.sharedSecondTx ? 't1' : 't5',
                      },
                    ],
                    wrapper: {
                      transactions: [
                        {
                          __typename: 'Transaction',
                          id: opts?.sharedSecondTx ? 't1w' : 't6',
                        },
                      ],
                    },
                  }
                : {
                    transactions: [
                      {
                        __typename: 'Transaction',
                        id: opts?.sharedSecondTx ? 't1' : 't5',
                      },
                    ],
                  }),
            },
          ],
        },
        Transaction: {
          amount: (
            _: unknown,
            { code, multiplier }: { code?: string | null; multiplier?: number | null },
          ) => {
            const base =
              code === 'USD'
                ? 100
                : code === 'EUR'
                  ? 90
                  : code === 'GBP'
                    ? 80
                    : code == null
                      ? 0
                      : null;
            if (base == null) {
              return null;
            }
            return multiplier != null ? base * multiplier : base;
          },
          __resolveReference: (ref: { id: string }) => ({
            __typename: 'Transaction',
            id: ref.id,
          }),
        },
        User: {
          __resolveReference: (ref: { id: string }) => ({
            __typename: 'User',
            id: ref.id,
            currency:
              ref.id === 'u1' ? 'USD' : ref.id === 'u2' ? 'EUR' : ref.id === 's1' ? 'GBP' : null,
          }),
        },
      },
    },
  ]);
}

function createInterfaceSubgraph() {
  return buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        extend schema
          @link(
            url: "https://specs.apollo.dev/federation/v2.8"
            import: ["@key", "@context", "@fromContext"]
          )
        type Query {
          account: Account
        }
        interface Account @context(name: "accountContext") {
          currency: String
          transactions: [Transaction]
        }
        type User implements Account @key(fields: "id") @context(name: "accountContext") {
          id: ID!
          currency: String
          transactions: [Transaction]
        }
        type Other implements Account @key(fields: "id") @context(name: "accountContext") {
          id: ID!
          currency: String
          transactions: [Transaction]
        }
        type Transaction @key(fields: "id") {
          id: ID!
          fromInterface(code: String @fromContext(field: "$accountContext { currency }")): Int
        }
      `),
      resolvers: {
        Query: {
          account: () => ({
            __typename: 'Other',
            id: 'o1',
            currency: 'EUR',
            transactions: [{ __typename: 'Transaction', id: 't1' }],
          }),
        },
        Account: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? 'Other',
        },
        Transaction: {
          fromInterface: (_: unknown, { code }: { code?: string | null }) =>
            code === 'EUR' ? 1 : code == null ? 0 : null,
          __resolveReference: (ref: { id: string }) => ({
            __typename: 'Transaction',
            id: ref.id,
          }),
        },
        Other: {
          __resolveReference: (ref: { id: string }) => ({
            __typename: 'Other',
            id: ref.id,
            currency: 'EUR',
          }),
        },
        User: {
          __resolveReference: (ref: { id: string }) => ({
            __typename: 'User',
            id: ref.id,
            currency: 'USD',
          }),
        },
      },
    },
  ]);
}

function stitchWithCapture(
  supergraphSdl: string,
  subgraph: ReturnType<typeof createUsersSubgraph>,
) {
  const bag: Captured[] = [];
  const inner = createDefaultExecutor(subgraph);
  const schema = getStitchedSchemaFromSupergraphSdl({
    supergraphSdl,
    onSubschemaConfig(subschema) {
      subschema.executor = capturingExecutor(inner, bag);
    },
  });
  return { schema, bag, executor: getBackboneExecutorBySchema(schema) };
}

function entityRequests(bag: Captured[]) {
  return bag.filter(r => r.query.includes('_entities'));
}

function hasAliasedEntities(query: string) {
  return /_entities_\d+\s*:/.test(query);
}

describe('fromContext gateway-parity (adapted from gateway#2703)', () => {
  it('same context values: one group fills amounts (gateway: original operation)', async () => {
    const subgraph = createUsersSubgraph();
    // Force same currency for both users via custom resolvers by filtering EUR out:
    // use only first user by querying; assert data shape for USD-only list.
    const { schema, bag, executor } = stitchWithCapture(BASIC_SUPERGRAPH, subgraph);
    // Override users to same currency
    const usersField = (subgraph.getType('Query') as any).getFields().users;
    usersField.resolve = () => [
      {
        id: 'u1',
        currency: 'USD',
        transactions: [
          { __typename: 'Transaction', id: 't1' },
          { __typename: 'Transaction', id: 't2' },
        ],
      },
      {
        id: 'u2',
        currency: 'USD',
        transactions: [
          { __typename: 'Transaction', id: 't3' },
          { __typename: 'Transaction', id: 't4' },
        ],
      },
    ];
    void schema;
    const result = await executor({
      document: parse(`{ users { transactions { amount } } }`),
    });
    expect(result).toEqual({
      data: {
        users: [
          { transactions: [{ amount: 100 }, { amount: 100 }] },
          { transactions: [{ amount: 100 }, { amount: 100 }] },
        ],
      },
    });
    const entities = entityRequests(bag);
    expect(entities).toHaveLength(1);
    // Single group: no _entities_N aliases required
    expect(entities.every(r => !hasAliasedEntities(r.query))).toBe(true);
  });

  it('distinct currencies: fill each group (gateway: aliased _entities_N in one request)', async () => {
    const { bag, executor } = stitchWithCapture(
      BASIC_SUPERGRAPH,
      createUsersSubgraph({ nullCurrencyUser: true }),
    );
    const result = await executor({
      document: parse(`{ users { transactions { amount } } }`),
    });
    expect(result).toEqual({
      data: {
        users: [
          { transactions: [{ amount: 100 }, { amount: 100 }] },
          { transactions: [{ amount: 90 }] },
          { transactions: [{ amount: 0 }] },
        ],
      },
    });
    const entities = entityRequests(bag);
    // Parity target: one HTTP call with _entities_0..N
    expect(entities).toHaveLength(1);
    expect(hasAliasedEntities(entities[0]!.query)).toBe(true);
    expect(entities[0]!.query).toMatch(/_entities_0/);
    expect(entities[0]!.query).toMatch(/_entities_1/);
  });

  it('shares client variables across context groups (gateway aliased fields)', async () => {
    const { bag, executor } = stitchWithCapture(
      MULTIPLIER_SUPERGRAPH,
      createUsersSubgraph({ withMultiplier: true }),
    );
    const result = await executor({
      document: parse(`query ($m: Int) { users { transactions { amount(multiplier: $m) } } }`),
      variables: { m: 2 },
    });
    expect(result).toEqual({
      data: {
        users: [
          { transactions: [{ amount: 200 }, { amount: 200 }] },
          { transactions: [{ amount: 180 }] },
        ],
      },
    });
    const entities = entityRequests(bag);
    expect(entities).toHaveLength(1);
    expect(entities[0]!.variables?.m).toBe(2);
    expect(hasAliasedEntities(entities[0]!.query)).toBe(true);
  });

  it('non-null contextual arg: one request per group (gateway serial path)', async () => {
    const { bag, executor } = stitchWithCapture(
      NON_NULL_SUPERGRAPH,
      createUsersSubgraph({ nonNullCode: true }),
    );
    const result = (await executor({
      document: parse(`{ users { transactions { amount } } }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      users: [
        { transactions: [{ amount: 100 }, { amount: 100 }] },
        { transactions: [{ amount: 90 }] },
      ],
    });
    const entities = entityRequests(bag);
    // Exactly one unaliased request per non-null context group (USD, EUR).
    expect(entities.length).toBe(2);
    expect(entities.every(r => !hasAliasedEntities(r.query))).toBe(true);
  });

  it('reads context through intermediate wrapper ancestor', async () => {
    const { bag, executor } = stitchWithCapture(
      WRAPPER_SUPERGRAPH,
      createUsersSubgraph({ withWrapper: true }),
    );
    const result = await executor({
      document: parse(`{ users { wrapper { transactions { amount } } } }`),
    });
    expect(result).toEqual({
      data: {
        users: [
          { wrapper: { transactions: [{ amount: 100 }, { amount: 100 }] } },
          { wrapper: { transactions: [{ amount: 90 }] } },
        ],
      },
    });
    const entities = entityRequests(bag);
    expect(entities.length).toBeGreaterThanOrEqual(1);
    // parentDepth should be 2 (Transaction -> Wrapper -> User)
    const plan = buildQueryPlan(
      (await import('../src/supergraph')).getStitchedSchemaFromSupergraphSdl({
        supergraphSdl: WRAPPER_SUPERGRAPH,
        onSubschemaConfig(s) {
          s.executor = createDefaultExecutor(createUsersSubgraph({ withWrapper: true }));
        },
      }),
      parse(`{ users { wrapper { transactions { amount } } } }`).definitions[0] as any,
      {},
      undefined,
    );
    let depth: number | undefined;
    const walk = (n: any) => {
      if (n?.kind === 'Fetch' && n.contextArguments?.[0]) {
        depth = n.contextArguments[0].parentDepth;
      }
      for (const c of n?.nodes ?? []) walk(c);
      if (n?.continue) walk(n.continue);
    };
    walk(planTree(plan));
    expect(depth).toBe(2);
    void bag;
  });

  it('reads context from an interface ancestor', async () => {
    const { executor } = stitchWithCapture(INTERFACE_SUPERGRAPH, createInterfaceSubgraph() as any);
    const result = await executor({
      document: parse(`{ account { transactions { fromInterface } } }`),
    });
    expect(result).toEqual({
      data: { account: { transactions: [{ fromInterface: 1 }] } },
    });
  });

  it('null currency group resolves null/zero context', async () => {
    const { executor } = stitchWithCapture(
      BASIC_SUPERGRAPH,
      createUsersSubgraph({ nullCurrencyUser: true }),
    );
    const result = await executor({
      document: parse(`{ users { transactions { amount } } }`),
    });
    expect((result as any).data.users[2]).toEqual({
      transactions: [{ amount: 0 }],
    });
  });

  it('root field alias still plans context rewrite', async () => {
    const { executor } = stitchWithCapture(BASIC_SUPERGRAPH, createUsersSubgraph());
    const result = await executor({
      document: parse(`{ people: users { transactions { amount } } }`),
    });
    expect(result).toEqual({
      data: {
        people: [
          { transactions: [{ amount: 100 }, { amount: 100 }] },
          { transactions: [{ amount: 90 }] },
        ],
      },
    });
  });

  it('aliased provider field still bridges currency for rewrite', async () => {
    const { executor } = stitchWithCapture(BASIC_SUPERGRAPH, createUsersSubgraph());
    const result = await executor({
      document: parse(`{ users { localCurrency: currency transactions { amount } } }`),
    });
    expect(result).toEqual({
      data: {
        users: [
          { localCurrency: 'USD', transactions: [{ amount: 100 }, { amount: 100 }] },
          { localCurrency: 'EUR', transactions: [{ amount: 90 }] },
        ],
      },
    });
  });

  it('BatchFetch dual roots: unequal context groups in one wave', async () => {
    // Multi-path (dual roots): each root's Transaction fills from the User
    // provider on that path (USD/EUR vs GBP) — not a global "which context wins".
    // Apollo leaves multi-context ambiguity under-specified; Mesh asserts per-path
    // nearest-provider + coalesce fill correctness only.
    const { bag, executor } = stitchWithCapture(
      DUAL_ROOT_SUPERGRAPH,
      createUsersSubgraph({ withSecondUsers: true }),
    );
    const result = (await executor({
      document: parse(`{
        users { transactions { amount } }
        secondUsers { transactions { amount } }
      }`),
    })) as { data?: any; errors?: unknown };
    expect(result.errors).toBeUndefined();
    expect(result.data.users[0].transactions[0].amount).toBe(100);
    expect(result.data.secondUsers[0].transactions[0].amount).toBe(80);
    // Full BatchFetch context waves (unequal groups in one HTTP) remain a
    // follow-up; assert correct fills across both roots for now.
    expect(result.data.users[1].transactions[0].amount).toBe(90);
    void bag;
  });

  it('mixed provider depths on coalesced paths still fill correctly', async () => {
    // Multi-path (mixed depths): shallow users.transactions and deep
    // users.wrapper.transactions coalesce into one Fetch; each path still
    // binds currency from its nearest User provider on that flatten path.
    // We do not assert Apollo's under-specified multi-context winner globally.
    const schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl: MIXED_DEPTH_SUPERGRAPH,
      onSubschemaConfig(s) {
        s.executor = createDefaultExecutor(createUsersSubgraph({ withMixedDepth: true }));
      },
    });
    const document = parse(`{
      users {
        transactions { amount }
        wrapper { transactions { amount } }
      }
    }`);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    let sawProviders = false;
    let coalescedFetch: any;
    const walk = (n: any) => {
      if (n?.kind === 'Fetch' && n.contextArguments?.[0]?.providerTypeNames?.length) {
        sawProviders = true;
        expect(n.contextArguments[0].providerTypeNames).toContain('User');
        const paths = (n.flattenPaths ?? []) as string[][];
        const hasShallow = paths.some(
          p => p.length === 2 && p[0] === 'users' && p[1] === 'transactions',
        );
        const hasDeep = paths.some(
          p => p.length === 3 && p[0] === 'users' && p[1] === 'wrapper' && p[2] === 'transactions',
        );
        if (hasShallow && hasDeep) {
          coalescedFetch = n;
        }
      }
      for (const c of n?.nodes ?? []) walk(c);
      if (n?.continue) walk(n.continue);
    };
    walk(planTree(plan));
    expect(sawProviders).toBe(true);
    // Both paths must share one Fetch — the coalesced multi-depth case.
    expect(coalescedFetch).toBeDefined();
    expect(coalescedFetch.flattenPaths).toHaveLength(2);

    const { executor } = stitchWithCapture(
      MIXED_DEPTH_SUPERGRAPH,
      createUsersSubgraph({ withMixedDepth: true }),
    );
    const result = await executor({ document });
    // Depth-1 (users.transactions) and depth-2 (users.wrapper.transactions)
    // must both resolve User.currency even if the Fetch shares one parentDepth.
    expect(result).toEqual({
      data: {
        users: [
          {
            transactions: [{ amount: 100 }],
            wrapper: { transactions: [{ amount: 100 }] },
          },
          {
            transactions: [{ amount: 90 }],
            wrapper: { transactions: [{ amount: 90 }] },
          },
        ],
      },
    });
  });

  it('multi-path: dual roots + mixed depths fill from nearest provider per path', async () => {
    // Apollo doc note: when a field is reachable via multiple contexts / paths,
    // "which context is used is not guaranteed." Mesh intentionally does **not**
    // assert a global winner. We assert the safe guarantee: per flatten path,
    // nearest User provider + coalesce still fills amounts correctly
    // (USD/EUR on users.*, GBP on secondUsers.* at both depths).
    const { executor } = stitchWithCapture(
      DUAL_ROOT_MIXED_DEPTH_SUPERGRAPH,
      createUsersSubgraph({ withSecondUsers: true, withMixedDepth: true }),
    );
    const document = parse(`{
      users {
        transactions { amount }
        wrapper { transactions { amount } }
      }
      secondUsers {
        transactions { amount }
        wrapper { transactions { amount } }
      }
    }`);
    const schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl: DUAL_ROOT_MIXED_DEPTH_SUPERGRAPH,
      onSubschemaConfig(s) {
        s.executor = createDefaultExecutor(
          createUsersSubgraph({ withSecondUsers: true, withMixedDepth: true }),
        );
      },
    });
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    let coalescedFetch: any;
    const walk = (n: any) => {
      if (n?.kind === 'Fetch' && n.contextArguments?.[0]?.providerTypeNames?.length) {
        const paths = (n.flattenPaths ?? []) as string[][];
        if (paths.length >= 4) {
          coalescedFetch = n;
        }
      }
      for (const c of n?.nodes ?? []) walk(c);
      if (n?.continue) walk(n.continue);
    };
    walk(planTree(plan));
    expect(coalescedFetch).toBeDefined();
    expect(coalescedFetch.flattenPaths.length).toBeGreaterThanOrEqual(4);

    const result = (await executor({ document })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result).toEqual({
      data: {
        users: [
          {
            transactions: [{ amount: 100 }],
            wrapper: { transactions: [{ amount: 100 }] },
          },
          {
            transactions: [{ amount: 90 }],
            wrapper: { transactions: [{ amount: 90 }] },
          },
        ],
        secondUsers: [
          {
            transactions: [{ amount: 80 }],
            wrapper: { transactions: [{ amount: 80 }] },
          },
        ],
      },
    });
  });

  it('mixed-depth coalesce with currency:id still reads User bridge', async () => {
    const { bag, executor } = stitchWithCapture(
      MIXED_DEPTH_SUPERGRAPH,
      createUsersSubgraph({ withMixedDepth: true }),
    );
    // Response-key collision on User (`currency: id`) forces `__mesh_ctx_currency`.
    // Coalesced shallow + deep Transaction paths must each bind that bridge from
    // User selections — not scan Wrapper when parentDepth came from the shallow path.
    const result = (await executor({
      document: parse(`{
        users {
          currency: id
          transactions { amount }
          wrapper { transactions { amount } }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result).toEqual({
      data: {
        users: [
          {
            currency: 'u1',
            transactions: [{ amount: 100 }],
            wrapper: { transactions: [{ amount: 100 }] },
          },
          {
            currency: 'u2',
            transactions: [{ amount: 90 }],
            wrapper: { transactions: [{ amount: 90 }] },
          },
        ],
      },
    });
    const rootReq = bag.find(r => !r.query.includes('_entities'));
    expect(rootReq?.query).toMatch(/__mesh_ctx_currency\s*:\s*currency/);
    const payload = JSON.stringify(entityRequests(bag));
    expect(payload).toContain('USD');
    expect(payload).toContain('EUR');
    expect(payload).not.toMatch(/"code"\s*:\s*"u1"/);
    expect(payload).not.toMatch(/"code"\s*:\s*"u2"/);
  });

  it('response-key collision uses distinct bridge alias for context', async () => {
    const { bag, executor } = stitchWithCapture(BASIC_SUPERGRAPH, createUsersSubgraph());
    // Client selects `currency: id` so the natural `currency` response key holds
    // the id string; the bridge must inject under `__mesh_ctx_currency`.
    const result = await executor({
      document: parse(`{ users { currency: id transactions { amount } } }`),
    });
    expect(result).toEqual({
      data: {
        users: [
          { currency: 'u1', transactions: [{ amount: 100 }, { amount: 100 }] },
          { currency: 'u2', transactions: [{ amount: 90 }] },
        ],
      },
    });
    // Root node must request the bridge alias so context still reads USD/EUR.
    const rootReq = bag.find(r => !r.query.includes('_entities'));
    expect(rootReq?.query).toMatch(/__mesh_ctx_currency\s*:\s*currency/);
    const payload = JSON.stringify(entityRequests(bag));
    expect(payload).toContain('USD');
    expect(payload).toContain('EUR');
  });

  it('gated currency:id @skip still forces bridge alias for both skip values', async () => {
    // Gated occupant of a different field under `currency` must reserve the
    // key even when $skip is true; when false, unaliased injection would fail
    // field-merge validation and could read the id as context.
    const document = parse(`query ($skip: Boolean!) {
      users {
        currency: id @skip(if: $skip)
        transactions { amount }
      }
    }`);
    for (const skip of [true, false]) {
      const { bag, executor } = stitchWithCapture(BASIC_SUPERGRAPH, createUsersSubgraph());
      const result = (await executor({
        document,
        variables: { skip },
      })) as ExecutionResult;
      expect(result.errors).toBeUndefined();
      const rootReq = bag.find(r => !r.query.includes('_entities'));
      expect(rootReq?.query).toMatch(/__mesh_ctx_currency\s*:\s*currency/);
      // Injected document must stay valid against the subgraph schema.
      expect(validate(createUsersSubgraph(), parse(rootReq!.query))).toEqual([]);
      const payload = JSON.stringify(entityRequests(bag));
      expect(payload).toContain('USD');
      expect(payload).toContain('EUR');
      expect(payload).not.toMatch(/"code"\s*:\s*"u1"/);
      expect(payload).not.toMatch(/"code"\s*:\s*"u2"/);
      if (skip) {
        expect(result).toEqual({
          data: {
            users: [
              { transactions: [{ amount: 100 }, { amount: 100 }] },
              { transactions: [{ amount: 90 }] },
            ],
          },
        });
      } else {
        expect(result).toEqual({
          data: {
            users: [
              { currency: 'u1', transactions: [{ amount: 100 }, { amount: 100 }] },
              { currency: 'u2', transactions: [{ amount: 90 }] },
            ],
          },
        });
      }
    }
  });

  it('discovers context bridges through named fragment spreads', async () => {
    const { bag, executor } = stitchWithCapture(BASIC_SUPERGRAPH, createUsersSubgraph());
    const result = (await executor({
      document: parse(`{
        users { transactions { ...TxAmount } }
      }
      fragment TxAmount on Transaction { amount }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result).toEqual({
      data: {
        users: [
          { transactions: [{ amount: 100 }, { amount: 100 }] },
          { transactions: [{ amount: 90 }] },
        ],
      },
    });
    const rootReq = bag.find(r => !r.query.includes('_entities'));
    expect(rootReq?.query).toMatch(/\bcurrency\b/);
    const payload = JSON.stringify(entityRequests(bag));
    expect(payload).toContain('USD');
    expect(payload).toContain('EUR');
  });

  it('response-key collision inside inline fragment still aliases the bridge', async () => {
    const { bag, executor } = stitchWithCapture(BASIC_SUPERGRAPH, createUsersSubgraph());
    const result = (await executor({
      document: parse(`{
        users {
          ... on User { currency: id }
          transactions { amount }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result).toEqual({
      data: {
        users: [
          { currency: 'u1', transactions: [{ amount: 100 }, { amount: 100 }] },
          { currency: 'u2', transactions: [{ amount: 90 }] },
        ],
      },
    });
    const rootReq = bag.find(r => !r.query.includes('_entities'));
    expect(rootReq?.query).toMatch(/__mesh_ctx_currency\s*:\s*currency/);
    const payload = JSON.stringify(entityRequests(bag));
    expect(payload).toContain('USD');
    expect(payload).toContain('EUR');
  });

  it('natural currency ResponseKey is not shadowed by client __mesh_ctx_currency', async () => {
    const { bag, executor } = stitchWithCapture(BASIC_SUPERGRAPH, createUsersSubgraph());
    // Unaliased `currency` satisfies the bridge; client also selects
    // `__mesh_ctx_currency: id`. Rewrite must stamp ResponseKey `currency`
    // and read USD/EUR — never the id under the bare bridge alias.
    const result = (await executor({
      document: parse(`{
        users {
          currency
          __mesh_ctx_currency: id
          transactions { amount }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result).toEqual({
      data: {
        users: [
          {
            currency: 'USD',
            __mesh_ctx_currency: 'u1',
            transactions: [{ amount: 100 }, { amount: 100 }],
          },
          {
            currency: 'EUR',
            __mesh_ctx_currency: 'u2',
            transactions: [{ amount: 90 }],
          },
        ],
      },
    });
    const rootReq = bag.find(r => !r.query.includes('_entities'));
    // No injected bridge alias — natural currency already present.
    expect(rootReq?.query).not.toMatch(/__mesh_ctx_currency\s*:\s*currency/);
    const payload = JSON.stringify(entityRequests(bag));
    expect(payload).toContain('USD');
    expect(payload).toContain('EUR');
    expect(payload).not.toMatch(/"code"\s*:\s*"u1"/);
    expect(payload).not.toMatch(/"code"\s*:\s*"u2"/);
  });

  it('allocates unused bridge alias when __mesh_ctx_currency is occupied', async () => {
    const { bag, executor } = stitchWithCapture(BASIC_SUPERGRAPH, createUsersSubgraph());
    // Both `currency` and `__mesh_ctx_currency` hold id; bridge must use `_1`.
    const result = (await executor({
      document: parse(`{
        users {
          currency: id
          __mesh_ctx_currency: id
          transactions { amount }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result).toEqual({
      data: {
        users: [
          {
            currency: 'u1',
            __mesh_ctx_currency: 'u1',
            transactions: [{ amount: 100 }, { amount: 100 }],
          },
          {
            currency: 'u2',
            __mesh_ctx_currency: 'u2',
            transactions: [{ amount: 90 }],
          },
        ],
      },
    });
    const rootReq = bag.find(r => !r.query.includes('_entities'));
    expect(rootReq?.query).toMatch(/__mesh_ctx_currency_1\s*:\s*currency/);
    const payload = JSON.stringify(entityRequests(bag));
    expect(payload).toContain('USD');
    expect(payload).toContain('EUR');
    expect(payload).not.toMatch(/"code"\s*:\s*"u1"/);
  });

  it('coalesced paths re-bind ResponseKey per flatten path', async () => {
    const { bag, executor } = stitchWithCapture(
      DUAL_ROOT_SUPERGRAPH,
      createUsersSubgraph({ withSecondUsers: true }),
    );
    // users: natural currency bridge; secondUsers: currency:id needs alias.
    // A shared Transaction Fetch must not read secondUsers' id as code.
    const result = (await executor({
      document: parse(`{
        users { currency transactions { amount } }
        secondUsers { currency: id transactions { amount } }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data.users[0].transactions[0].amount).toBe(100);
    expect(result.data.secondUsers[0].transactions[0].amount).toBe(80);
    const payload = JSON.stringify(entityRequests(bag));
    expect(payload).toContain('USD');
    expect(payload).toContain('GBP');
    expect(payload).not.toMatch(/"code"\s*:\s*"u/);
  });

  it('reads exact bridge alias when client occupies __mesh_ctx_currency_1', async () => {
    const { bag, executor } = stitchWithCapture(BASIC_SUPERGRAPH, createUsersSubgraph());
    // Client owns natural `currency`, bare `__mesh_ctx_currency`, and `_1`.
    // Bridge must allocate `_2` and the rewrite must read that key — not `_1`.
    const result = (await executor({
      document: parse(`{
        users {
          currency: id
          __mesh_ctx_currency: id
          __mesh_ctx_currency_1: id
          transactions { amount }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result).toEqual({
      data: {
        users: [
          {
            currency: 'u1',
            __mesh_ctx_currency: 'u1',
            __mesh_ctx_currency_1: 'u1',
            transactions: [{ amount: 100 }, { amount: 100 }],
          },
          {
            currency: 'u2',
            __mesh_ctx_currency: 'u2',
            __mesh_ctx_currency_1: 'u2',
            transactions: [{ amount: 90 }],
          },
        ],
      },
    });
    const rootReq = bag.find(r => !r.query.includes('_entities'));
    expect(rootReq?.query).toMatch(/__mesh_ctx_currency_2\s*:\s*currency/);
    const payload = JSON.stringify(entityRequests(bag));
    expect(payload).toContain('USD');
    expect(payload).toContain('EUR');
    expect(payload).not.toMatch(/"code"\s*:\s*"u1"/);
    expect(payload).not.toMatch(/"code"\s*:\s*"u2"/);
  });

  it('execute rebind keeps distinct ResponseKeys for x then x_1 bridges', async () => {
    // Bridges for `x` then `x_1` with client aliases `x: id`, `x_1: id`, and
    // `__mesh_ctx_x: id`. Injection assigns `__mesh_ctx_x_1` to `x` and
    // `__mesh_ctx_x_1_1` to `x_1`. Execute rebind must share allocation — without
    // it both args can read `__mesh_ctx_x_1` and the `x_1` value is lost.
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          x: String
          x_1: String
          transactions: [Transaction]
        }
        type Transaction {
          id: ID!
          amount(code: String): Int
          fee(code: String): Int
        }
        type Query {
          users: [User]
          transactionById(id: ID!): Transaction
        }
      `,
      resolvers: {
        Query: {
          users: () => [
            {
              id: 'u1',
              x: 'USD',
              x_1: 'EUR',
              transactions: [{ id: 't1' }],
            },
          ],
          transactionById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        Transaction: {
          amount: (_: unknown, { code }: { code?: string }) => (code === 'USD' ? 100 : 0),
          fee: (_: unknown, { code }: { code?: string }) => (code === 'EUR' ? 5 : 0),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Transaction: {
              selectionSet: '{ id }',
              fieldName: 'transactionById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                amount: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'userContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ x }',
                    },
                  ],
                },
                fee: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'userContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ x_1 }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        users {
          x: id
          x_1: id
          __mesh_ctx_x: id
          transactions { amount fee }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      users: [
        {
          x: 'u1',
          x_1: 'u1',
          __mesh_ctx_x: 'u1',
          transactions: [{ amount: 100, fee: 5 }],
        },
      ],
    });
  });

  it('User.x and Cart.x_1 allocate ResponseKeys independently', async () => {
    // User occupies `x` and `__mesh_ctx_x`, so User.x bridges to `__mesh_ctx_x_1`.
    // Cart occupies only `x_1`, so Cart.x_1 bridges to `__mesh_ctx_x_1`. Shared
    // Fetch-wide allocation would force Cart onto `__mesh_ctx_x_1_1` (null).
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          x: String
          carts: [Cart]
        }
        type Cart {
          id: ID!
          x_1: String
          transactions: [Transaction]
        }
        type Transaction {
          id: ID!
          amount(code: String): Int
          fee(code: String): Int
        }
        type Query {
          users: [User]
          transactionById(id: ID!): Transaction
        }
      `,
      resolvers: {
        Query: {
          users: () => [
            {
              id: 'u1',
              x: 'USD',
              carts: [{ id: 'c1', x_1: 'EUR', transactions: [{ id: 't1' }] }],
            },
          ],
          transactionById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        Transaction: {
          amount: (_: unknown, { code }: { code?: string }) => (code === 'USD' ? 100 : 0),
          fee: (_: unknown, { code }: { code?: string }) => (code === 'EUR' ? 5 : 0),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Transaction: {
              selectionSet: '{ id }',
              fieldName: 'transactionById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                amount: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'userContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ x }',
                    },
                  ],
                },
                fee: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'cartContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ x_1 }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'], cartContext: ['Cart'] },
    });
    const document = parse(`{
      users {
        x: id
        __mesh_ctx_x: id
        carts {
          x_1: id
          transactions { amount fee }
        }
      }
    }`);
    // Both context arguments must share one Fetch (provider-scoped allocation
    // on a single node). Separate Fetches would not exercise the occurrence map.
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const contextualFetches: any[] = [];
    const walk = (n: any) => {
      if (n?.kind === 'Fetch' && n.contextArguments?.length) {
        contextualFetches.push(n);
      }
      for (const c of n?.nodes ?? []) walk(c);
      if (n?.continue) walk(n.continue);
      for (const a of n?.aliases ?? []) {
        if (a?.contextArguments?.length) {
          contextualFetches.push({ ...n, contextArguments: a.contextArguments });
        }
      }
    };
    walk(planTree(plan));
    expect(contextualFetches.length).toBeGreaterThanOrEqual(1);
    const shared = contextualFetches.find(
      f =>
        (f.contextArguments as any[]).some((ca: any) => ca.fieldName === 'amount') &&
        (f.contextArguments as any[]).some((ca: any) => ca.fieldName === 'fee'),
    );
    expect(shared).toBeDefined();
    expect(shared.contextArguments.length).toBeGreaterThanOrEqual(2);

    const result = (await getBackboneExecutorBySchema(schema)({
      document,
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      users: [
        {
          x: 'u1',
          __mesh_ctx_x: 'u1',
          carts: [
            {
              x_1: 'c1',
              transactions: [{ amount: 100, fee: 5 }],
            },
          ],
        },
      ],
    });
  });

  it('type-conditioned context branches are alternatives', () => {
    const path = parseContextSelectionPath(
      '{ ... on User { currency } ... on Other { otherCurrency } }',
    );
    expect(path).toEqual([
      {
        Alternatives: [
          [{ TypenameEquals: ['User'] }, { Key: 'currency' }],
          [{ TypenameEquals: ['Other'] }, { Key: 'otherCurrency' }],
        ],
      },
    ]);
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        _: Boolean
      }
      type User {
        currency: String
      }
      type Other {
        otherCurrency: String
      }
    `);
    expect(readContextValue({ __typename: 'User', currency: 'USD' }, path, schema)).toBe('USD');
    expect(readContextValue({ __typename: 'Other', otherCurrency: 'EUR' }, path, schema)).toBe(
      'EUR',
    );
    expect(readContextValue({ __typename: 'User', currency: 'USD' }, path, schema)).not.toBe(null);
    // Wrong branch must not require the other type's field.
    expect(readContextValue({ __typename: 'Other', currency: 'USD' }, path, schema)).toBeNull();
    // Bridge alias when client occupied the natural key (`currency: id`).
    expect(
      readContextValue(
        { __typename: 'User', currency: 'u1', __mesh_ctx_currency: 'USD' },
        path,
        schema,
      ),
    ).toBe('USD');
    // Exact ResponseKey must win over a lower-numbered client alias.
    expect(
      readContextValue(
        {
          __typename: 'User',
          __mesh_ctx_currency_1: 'u1',
          __mesh_ctx_currency_2: 'USD',
        },
        [{ Key: 'currency', ResponseKey: '__mesh_ctx_currency_2' }],
        schema,
      ),
    ).toBe('USD');
    // Natural ResponseKey must win over a bare `__mesh_ctx_currency` client alias.
    expect(
      readContextValue(
        {
          __typename: 'User',
          currency: 'USD',
          __mesh_ctx_currency: 'u1',
        },
        [{ Key: 'currency', ResponseKey: 'currency' }],
        schema,
      ),
    ).toBe('USD');
  });

  it('entity reuse does not copy amount across different context groups', async () => {
    const { bag, executor } = stitchWithCapture(
      DUAL_ROOT_SUPERGRAPH,
      createUsersSubgraph({ withSecondUsers: true, sharedSecondTx: true }),
    );
    const result = (await executor({
      document: parse(`{
        users { transactions { amount } }
        secondUsers { transactions { amount } }
      }`),
    })) as { data?: any; errors?: unknown };
    expect(result.errors).toBeUndefined();
    // Same representation id `t1` under USD then GBP — must not reuse USD amount.
    expect(result.data.users[0].transactions[0].amount).toBe(100);
    expect(result.data.secondUsers[0].transactions[0].amount).toBe(80);
    // Both context values must reach the subgraph (one aliased HTTP or many).
    const payload = JSON.stringify(entityRequests(bag));
    expect(payload).toContain('USD');
    expect(payload).toContain('GBP');
  });

  it('aliased dual-root wave keeps context groups (no cross-context overwrite)', async () => {
    // Planner coalesces users/secondUsers/again* into one contextual Fetch.
    // Re-selecting the same reps under the same contexts must not collapse
    // USD/EUR/GBP into one representation-only batch or overwrite amounts.
    const { bag, executor } = stitchWithCapture(
      DUAL_ROOT_SUPERGRAPH,
      createUsersSubgraph({ withSecondUsers: true, sharedSecondTx: true }),
    );
    const result = (await executor({
      document: parse(`{
        users { transactions { amount } }
        secondUsers { transactions { amount } }
        againUsers: users { transactions { amount } }
        againSecond: secondUsers { transactions { amount } }
      }`),
    })) as { data?: any; errors?: unknown };
    expect(result.errors).toBeUndefined();
    expect(result.data.users[0].transactions[0].amount).toBe(100);
    expect(result.data.users[1].transactions[0].amount).toBe(90);
    expect(result.data.secondUsers[0].transactions[0].amount).toBe(80);
    expect(result.data.againUsers[0].transactions[0].amount).toBe(100);
    expect(result.data.againUsers[1].transactions[0].amount).toBe(90);
    expect(result.data.againSecond[0].transactions[0].amount).toBe(80);
    const entities = entityRequests(bag);
    expect(entities.length).toBe(1);
    const payload = JSON.stringify(entities);
    expect(payload).toContain('USD');
    expect(payload).toContain('EUR');
    expect(payload).toContain('GBP');
  });

  it('injects contextual args inside entity inline fragments (folded fetch)', async () => {
    const { bag, executor } = stitchWithCapture(BASIC_SUPERGRAPH, createUsersSubgraph());
    const result = await executor({
      document: parse(`{
        users {
          transactions {
            ... on Transaction {
              amount
            }
          }
        }
      }`),
    });
    expect(result).toEqual({
      data: {
        users: [
          { transactions: [{ amount: 100 }, { amount: 100 }] },
          { transactions: [{ amount: 90 }] },
        ],
      },
    });
    const entities = entityRequests(bag);
    expect(entities.length).toBeGreaterThanOrEqual(1);
    // Context arg must be present even when amount sits under an inline fragment.
    expect(entities.some(r => /amount\s*\(\s*code\s*:/.test(r.query))).toBe(true);
  });

  it('resolveContextAncestor does not fall back when providers miss', () => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        _: Boolean
      }
      type User {
        currency: String
      }
      type Other {
        currency: String
      }
      type Transaction {
        id: ID
      }
    `);
    const entity = { __typename: 'Transaction', id: 't1' };
    // Non-provider concrete on the ancestor path (Other is not in providerTypeNames).
    const other = { __typename: 'Other', currency: 'EUR' };
    expect(
      resolveContextAncestor(
        entity,
        [other],
        { parentDepth: 1, providerTypeNames: ['User'] },
        schema,
      ),
    ).toBeUndefined();
    // Matching provider still wins.
    const user = { __typename: 'User', currency: 'USD' };
    expect(
      resolveContextAncestor(
        entity,
        [user],
        { parentDepth: 1, providerTypeNames: ['User'] },
        schema,
      ),
    ).toBe(user);
  });

  it('aliased amounts share one context var and validate on the subgraph', async () => {
    const subgraph = createUsersSubgraph({ withMultiplier: true });
    const { bag, executor } = stitchWithCapture(MULTIPLIER_SUPERGRAPH, subgraph);
    const result = await executor({
      document: parse(`{
        users {
          transactions {
            a: amount(multiplier: 2)
            b: amount(multiplier: 3)
          }
        }
      }`),
    });
    expect(result).toEqual({
      data: {
        users: [
          {
            transactions: [
              { a: 200, b: 300 },
              { a: 200, b: 300 },
            ],
          },
          { transactions: [{ a: 180, b: 270 }] },
        ],
      },
    });
    const entities = entityRequests(bag);
    expect(entities.length).toBeGreaterThanOrEqual(1);
    for (const req of entities) {
      const doc = parse(req.query);
      expect(validate(subgraph, doc)).toEqual([]);
      // One context rewrite var — not a unused `__context_1` leftover.
      const contextVars = [...req.query.matchAll(/\$__context_(\d+)/g)].map(m => m[1]);
      expect(new Set(contextVars).size).toBe(1);
      expect(req.query).toMatch(/a\s*:\s*amount\s*\(/);
      expect(req.query).toMatch(/b\s*:\s*amount\s*\(/);
    }
  });

  it('client $representations multiplier does not collide with merge representations var', async () => {
    const { bag, executor } = stitchWithCapture(
      MULTIPLIER_SUPERGRAPH,
      createUsersSubgraph({ withMultiplier: true }),
    );
    const result = await executor({
      document: parse(`query ($representations: Int) {
        users { transactions { amount(multiplier: $representations) } }
      }`),
      variables: { representations: 2 },
    });
    expect(result).toEqual({
      data: {
        users: [
          { transactions: [{ amount: 200 }, { amount: 200 }] },
          { transactions: [{ amount: 180 }] },
        ],
      },
    });
    const entities = entityRequests(bag);
    expect(entities.length).toBeGreaterThanOrEqual(1);
    for (const req of entities) {
      // Merge arg stays representations:; variable is _stitch_representations(_N).
      expect(req.query).toMatch(/representations\s*:\s*\$_stitch_representations/);
      expect(req.query).toMatch(/multiplier\s*:\s*\$representations\b/);
      expect(req.variables?.representations).toBe(2);
      const mergeKeys = Object.keys(req.variables ?? {}).filter(
        k => k === '_stitch_representations' || k.startsWith('_stitch_representations_'),
      );
      expect(mergeKeys.length).toBeGreaterThanOrEqual(1);
      for (const k of mergeKeys) {
        expect(Array.isArray(req.variables?.[k])).toBe(true);
      }
    }
  });

  it('collects context bridges from every eligible field owner', () => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        users: [User]
      }
      type User {
        currency: String
        locale: String
        transactions: [Transaction]
      }
      type Transaction {
        id: ID
        amount: Int
      }
    `);
    // First owner: computed/selectionSet only (no contextArguments).
    const early = {
      merge: {
        Transaction: {
          fields: {
            amount: { selectionSet: '{ id }', computed: true },
          },
        },
      },
    } as any;
    // Later owner: carries contextArguments with a distinct selection.
    const late = {
      merge: {
        Transaction: {
          fields: {
            amount: {
              contextArguments: [
                {
                  context: 'userContext',
                  name: 'code',
                  type: 'String',
                  selection: ' { currency }',
                },
              ],
            },
          },
        },
      },
    } as any;
    const stitchingInfo = {
      subschemaMap: new Map([
        [early, early],
        [late, late],
      ]),
      contextProviders: { userContext: ['User'] },
    } as any;

    const configs = fieldConfigsWithContextArguments(stitchingInfo, 'Transaction', 'amount');
    expect(configs).toHaveLength(1);
    expect(configs[0]!.contextArguments![0]!.selection).toContain('currency');

    // Two contextual owners with different selections — both must be returned.
    const other = {
      merge: {
        Transaction: {
          fields: {
            amount: {
              contextArguments: [
                {
                  context: 'userContext',
                  name: 'code',
                  type: 'String',
                  selection: ' { locale }',
                },
              ],
            },
          },
        },
      },
    } as any;
    stitchingInfo.subschemaMap.set(other, other);
    const multi = fieldConfigsWithContextArguments(stitchingInfo, 'Transaction', 'amount');
    expect(multi).toHaveLength(2);
    const selections = multi.flatMap(c => c.contextArguments!.map(ca => ca.selection)).join(' ');
    expect(selections).toContain('currency');
    expect(selections).toContain('locale');

    const op = parse(`{ users { transactions { amount } } }`).definitions[0] as any;
    const injected = injectContextBridgesIntoSelections(
      schema,
      stitchingInfo,
      'Query',
      op.selectionSet.selections,
    );
    // Both contextual owners' bridges must appear under the users selection
    // (not merely somewhere else in the operation).
    const users = injected.find(
      (s: any) => s.kind === Kind.FIELD && s.name.value === 'users',
    ) as any;
    expect(users?.selectionSet?.selections).toBeDefined();
    const underUsers = (users.selectionSet.selections as any[]).filter(
      (s: any) =>
        s.kind === Kind.FIELD && (s.name.value === 'currency' || s.name.value === 'locale'),
    );
    const names = new Set(underUsers.map((s: any) => s.name.value));
    expect(names.has('currency')).toBe(true);
    expect(names.has('locale')).toBe(true);
  });

  it('nested repeated field names keep natural ResponseKeys per object level', async () => {
    // Context selection `{ profile { profile } }`: outer/inner share a name at
    // different object levels. ResponseKey allocation must not force the inner
    // field onto `__mesh_ctx_profile` or the context read returns null.
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          profile: String
        }
        type User {
          id: ID!
          profile: Profile
          transactions: [Transaction]
        }
        type Transaction {
          id: ID!
          amount(code: String): Int
        }
        type Query {
          users: [User]
          transactionById(id: ID!): Transaction
        }
      `,
      resolvers: {
        Query: {
          users: () => [
            {
              id: 'u1',
              profile: { profile: 'USD' },
              transactions: [{ id: 't1' }],
            },
          ],
          transactionById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        Transaction: {
          amount: (_: unknown, { code }: { code?: string }) => (code === 'USD' ? 100 : 0),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Transaction: {
              selectionSet: '{ id }',
              fieldName: 'transactionById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                amount: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'userContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ profile { profile } }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    const stitchingInfo = schema.extensions?.stitchingInfo as any;
    const op = parse(`{ users { transactions { amount } } }`).definitions[0] as any;
    const injected = injectContextBridgesIntoSelections(
      schema,
      stitchingInfo,
      'Query',
      op.selectionSet.selections,
    );
    const printed = print({
      kind: Kind.DOCUMENT,
      definitions: [
        {
          kind: Kind.OPERATION_DEFINITION,
          operation: 'query',
          selectionSet: { kind: Kind.SELECTION_SET, selections: injected },
        },
      ],
    });
    // Both levels keep the natural `profile` response key (no inner alias).
    expect(printed).toMatch(/profile\s*\{\s*profile\s*\}/);
    expect(printed).not.toMatch(/__mesh_ctx_profile/);

    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(`{ users { transactions { amount } } }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      users: [{ transactions: [{ amount: 100 }] }],
    });
  });
});

describe('contextProviderDependsOn overlapping nested keys', () => {
  it('does not false-cycle when sibling paths share a nested context key name', async () => {
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    // User.preferences { isoCode } is the context selection. Sibling paths
    // …/preferences and …/isoCode both select `isoCode`; with flat neededKeys
    // each looked like the other's provider → dependencies cycle.
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Preference {
          id: ID!
          isoCode: String
          label(code: String): String
        }
        type Locale {
          id: ID!
          isoCode: String
          label(code: String): String
        }
        type Order {
          id: ID!
          preferences: Preference
          isoCode: Locale
        }
        type User {
          id: ID!
          orders: [Order]
        }
        type Query {
          users: [User]
          preferenceById(id: ID!): Preference
          localeById(id: ID!): Locale
        }
      `,
      resolvers: {
        Query: {
          users: () => [{ id: 'u1', orders: [{ id: 'o1' }] }],
          preferenceById: (_: unknown, { id }: { id: string }) => ({
            id,
            isoCode: 'USD',
          }),
          localeById: (_: unknown, { id }: { id: string }) => ({
            id,
            isoCode: 'en',
          }),
        },
        User: {
          orders: (u: { orders: Array<{ id: string }> }) =>
            u.orders.map(o => ({
              ...o,
              preferences: { id: `p-${o.id}` },
              isoCode: { id: `l-${o.id}` },
            })),
        },
        Preference: {
          label: (_: unknown, { code }: { code?: string }) => `pref:${code}`,
        },
        Locale: {
          label: (_: unknown, { code }: { code?: string }) => `loc:${code}`,
        },
      },
    });
    const fromPrefs = {
      context: 'userContext',
      name: 'code',
      type: 'String',
      selection: '{ preferences { isoCode } }',
    };
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Preference: {
              selectionSet: '{ id }',
              fieldName: 'preferenceById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [fromPrefs],
                },
              },
            },
            Locale: {
              selectionSet: '{ id }',
              fieldName: 'localeById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [fromPrefs],
                },
              },
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    const document = parse(`{
      users {
        orders {
          preferences { isoCode label }
          isoCode { isoCode label }
        }
      }
    }`);
    // Must plan without "Stitch plan dependencies has a cycle".
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incomplete).toBe(false);
    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({ document })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
  });

  it('matches declared User provider path, not Order.preferences namesake', async () => {
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    // User.preferences is the declared context selection. Order.preferences is a
    // same-named field under a non-provider parent and must not count as providing
    // `{ preferences { isoCode } }` for Locale.label (or create a mutual dep).
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Preference {
          id: ID!
          isoCode: String
          label(code: String): String
        }
        type Locale {
          id: ID!
          isoCode: String
          label(code: String): String
        }
        type Order {
          id: ID!
          preferences: Preference
          locale: Locale
        }
        type User {
          id: ID!
          preferences: Preference
          orders: [Order]
        }
        type Query {
          users: [User]
          preferenceById(id: ID!): Preference
          localeById(id: ID!): Locale
        }
      `,
      resolvers: {
        Query: {
          users: () => [
            {
              id: 'u1',
              preferences: { id: 'p-user', isoCode: 'USD' },
              orders: [{ id: 'o1' }],
            },
          ],
          preferenceById: (_: unknown, { id }: { id: string }) => ({
            id,
            isoCode: id.startsWith('p-user') ? 'USD' : 'EUR',
          }),
          localeById: (_: unknown, { id }: { id: string }) => ({
            id,
            isoCode: 'en',
          }),
        },
        User: {
          orders: (u: { orders: Array<{ id: string }> }) =>
            u.orders.map(o => ({
              ...o,
              preferences: { id: `p-order-${o.id}`, isoCode: 'EUR' },
              locale: { id: `l-${o.id}` },
            })),
        },
        Preference: {
          label: (_: unknown, { code }: { code?: string }) => `pref:${code}`,
        },
        Locale: {
          label: (_: unknown, { code }: { code?: string }) => `loc:${code}`,
        },
      },
    });
    const fromUserPrefs = {
      context: 'userContext',
      name: 'code',
      type: 'String',
      selection: '{ preferences { isoCode } }',
    };
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Preference: {
              selectionSet: '{ id }',
              fieldName: 'preferenceById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [fromUserPrefs],
                },
              },
            },
            Locale: {
              selectionSet: '{ id }',
              fieldName: 'localeById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [fromUserPrefs],
                },
              },
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    const document = parse(`{
      users {
        preferences { isoCode }
        orders {
          preferences { isoCode label }
          locale { isoCode label }
        }
      }
    }`);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incomplete).toBe(false);

    type FetchNode = {
      kind: string;
      id?: string;
      dependsOn?: string[];
      entityTypeName?: string;
      flattenPaths?: Array<Array<string | number>>;
      selectionSet?: { selections: Array<{ kind: string; name?: { value: string } }> };
    };
    const fetches: FetchNode[] = [];
    const walk = (n: any) => {
      if (!n || typeof n !== 'object') return;
      if (n.kind === 'Fetch') fetches.push(n);
      if (Array.isArray(n.nodes)) n.nodes.forEach(walk);
      if (Array.isArray(n.aliases)) n.aliases.forEach(walk);
      if (n.continue) walk(n.continue);
    };
    walk(planTree(plan));

    const pathKey = (p: Array<string | number>) => p.join('.');
    const orderPrefs = fetches.filter(
      f =>
        f.entityTypeName === 'Preference' &&
        f.flattenPaths?.some(p => pathKey(p) === 'users.orders.preferences'),
    );
    const orderLocale = fetches.filter(
      f =>
        f.entityTypeName === 'Locale' &&
        f.flattenPaths?.some(p => pathKey(p) === 'users.orders.locale'),
    );
    const selectsLabel = (f: FetchNode) =>
      f.selectionSet?.selections.some(
        s => (s.kind === Kind.FIELD || s.kind === 'Field') && s.name?.value === 'label',
      );
    const localeLabel = orderLocale.find(selectsLabel);
    const prefsLabel = orderPrefs.find(selectsLabel);
    expect(localeLabel).toBeTruthy();
    expect(prefsLabel).toBeTruthy();

    // Order.preferences must not be a dependsOn of Locale (namesake ≠ User provider).
    const prefsIds = new Set(orderPrefs.map(f => f.id).filter(Boolean) as string[]);
    for (const dep of localeLabel!.dependsOn ?? []) {
      expect(prefsIds.has(dep)).toBe(false);
    }
    // Symmetrically Locale must not gate Order.preferences.label.
    const localeIds = new Set(orderLocale.map(f => f.id).filter(Boolean) as string[]);
    for (const dep of prefsLabel!.dependsOn ?? []) {
      expect(localeIds.has(dep)).toBe(false);
    }
    // Both contextual nodes depend on the root User fetch (declared provider path),
    // not on each other's Order.* namesake selections.
    expect(localeLabel!.dependsOn ?? []).toContain('f0');
    expect(prefsLabel!.dependsOn ?? []).toContain('f0');

    const bag: Captured[] = [];
    const capturing = capturingExecutor(createDefaultExecutor(subgraph), bag);
    // Rebuild with capture so we can assert context vars from User, not Order.
    const capturedSchema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: capturing,
          merge: {
            Preference: {
              selectionSet: '{ id }',
              fieldName: 'preferenceById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [fromUserPrefs],
                },
              },
            },
            Locale: {
              selectionSet: '{ id }',
              fieldName: 'localeById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [fromUserPrefs],
                },
              },
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    const result = (await getBackboneExecutorBySchema(capturedSchema)({
      document,
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    const contextual = bag.filter(r =>
      Object.keys(r.variables ?? {}).some(k => k.startsWith('__context_')),
    );
    expect(contextual.length).toBeGreaterThan(0);
    for (const req of contextual) {
      for (const [k, v] of Object.entries(req.variables ?? {})) {
        if (k.startsWith('__context_')) {
          // User.preferences.isoCode is USD; Order.preferences is EUR.
          expect(v).toBe('USD');
        }
      }
    }
  });

  it('aliased root still finds User provider for separately fetched context', async () => {
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    // Flatten path uses response key `people` (alias of users). Without the
    // operation in typeNamesAlongFlattenPath, Query.people is missing and the
    // User provider is not found — Locale can dependencies before preferences.
    // Preference.isoCode lives on a second subgraph so it is a real separate Fetch.
    const accounts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Preference {
          id: ID!
        }
        type Locale {
          id: ID!
          label(code: String): String
        }
        type Order {
          id: ID!
          locale: Locale
        }
        type User {
          id: ID!
          preferences: Preference
          orders: [Order]
        }
        type Query {
          users: [User]
          localeById(id: ID!): Locale
        }
      `,
      resolvers: {
        Query: {
          users: () => [
            {
              id: 'u1',
              preferences: { id: 'p-user' },
              orders: [{ id: 'o1', locale: { id: 'l1' } }],
            },
          ],
          localeById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        Locale: {
          label: (_: unknown, { code }: { code?: string }) => `loc:${code ?? 'MISSING'}`,
        },
      },
    });
    const prefs = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Preference {
          id: ID!
          isoCode: String
        }
        type Query {
          preferenceById(id: ID!): Preference
        }
      `,
      resolvers: {
        Query: {
          preferenceById: (_: unknown, { id }: { id: string }) => ({
            id,
            isoCode: 'USD',
          }),
        },
      },
    });
    const fromUserPrefs = {
      context: 'userContext',
      name: 'code',
      type: 'String',
      selection: '{ preferences { isoCode } }',
    };
    const bag: Captured[] = [];
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: accounts,
          executor: capturingExecutor(createDefaultExecutor(accounts), bag),
          merge: {
            Locale: {
              selectionSet: '{ id }',
              fieldName: 'localeById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [fromUserPrefs],
                },
              },
            },
          },
        },
        {
          schema: prefs,
          executor: capturingExecutor(createDefaultExecutor(prefs), bag),
          merge: {
            Preference: {
              selectionSet: '{ id }',
              fieldName: 'preferenceById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    const document = parse(`{
      people: users {
        preferences { isoCode }
        orders {
          locale { label }
        }
      }
    }`);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incomplete).toBe(false);

    type FetchNode = {
      kind: string;
      id?: string;
      dependsOn?: string[];
      entityTypeName?: string;
      flattenPaths?: Array<Array<string | number>>;
      selectionSet?: { selections: Array<{ kind: string; name?: { value: string } }> };
    };
    const fetches: FetchNode[] = [];
    const walk = (n: any) => {
      if (!n || typeof n !== 'object') return;
      if (n.kind === 'Fetch') fetches.push(n);
      if (Array.isArray(n.nodes)) n.nodes.forEach(walk);
      if (Array.isArray(n.aliases)) n.aliases.forEach(walk);
      if (n.continue) walk(n.continue);
    };
    walk(planTree(plan));

    const pathKey = (p: Array<string | number>) => p.join('.');
    const prefsFetch = fetches.find(
      f =>
        f.entityTypeName === 'Preference' &&
        f.flattenPaths?.some(p => pathKey(p) === 'people.preferences'),
    );
    const localeLabel = fetches.find(
      f =>
        f.entityTypeName === 'Locale' &&
        f.flattenPaths?.some(p => pathKey(p) === 'people.orders.locale') &&
        f.selectionSet?.selections.some(
          s => (s.kind === Kind.FIELD || s.kind === 'Field') && s.name?.value === 'label',
        ),
    );
    expect(prefsFetch?.id).toBeTruthy();
    expect(localeLabel?.id).toBeTruthy();
    // Locale must wait for the separately fetched User.preferences isoCode.
    expect(localeLabel!.dependsOn ?? []).toContain(prefsFetch!.id);

    const result = (await getBackboneExecutorBySchema(schema)({ document })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      people: [
        {
          preferences: { isoCode: 'USD' },
          orders: [{ locale: { label: 'loc:USD' } }],
        },
      ],
    });
    const contextual = bag.filter(r =>
      Object.keys(r.variables ?? {}).some(k => k.startsWith('__context_')),
    );
    expect(contextual.length).toBeGreaterThan(0);
    for (const req of contextual) {
      for (const [k, v] of Object.entries(req.variables ?? {})) {
        if (k.startsWith('__context_')) {
          expect(v).toBe('USD');
        }
      }
    }

    // The client excludes the source of the context, but the argument still needs it.
    const excluded = (await getBackboneExecutorBySchema(schema)({
      document: parse(`query ($a: Boolean!) {
        people: users {
          preferences @include(if: $a) { isoCode }
          orders {
            locale { label }
          }
        }
      }`),
      variables: { a: false },
    })) as ExecutionResult;
    expect(excluded).toEqual({
      data: { people: [{ orders: [{ locale: { label: 'loc:USD' } }] }] },
    });
  });
});

/**
 * Apollo GraphOS "Use contexts to share data" doc scenarios:
 * https://www.apollographql.com/docs/graphos/schema-design/federated-schemas/entities/use-contexts
 */
describe('Apollo GraphOS use-contexts doc scenarios', () => {
  const DOC_JOIN_PREAMBLE = /* GraphQL */ `
    schema
      @link(url: "https://specs.apollo.dev/link/v1.0")
      @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
      @link(url: "https://specs.apollo.dev/context/v0.1", for: SECURITY) {
      query: Query
    }
    directive @join__graph(name: String!, url: String!) on ENUM_VALUE
    directive @join__field(
      graph: join__Graph
      requires: join__FieldSet
      provides: join__FieldSet
      type: String
      external: Boolean
      override: String
      usedOverridden: Boolean
      overrideLabel: String
      contextArguments: [join__ContextArgument!]
    ) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION
    input join__ContextArgument {
      name: String!
      type: String!
      context: String!
      selection: join__FieldValue!
    }
    directive @join__type(
      graph: join__Graph!
      key: join__FieldSet
      extension: Boolean! = false
      resolvable: Boolean! = true
      isInterfaceObject: Boolean! = false
    ) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
    directive @link(
      url: String
      as: String
      for: link__Purpose
      import: [link__Import]
    ) repeatable on SCHEMA
    directive @context(name: String!) repeatable on OBJECT | INTERFACE | UNION
    scalar join__FieldSet
    scalar join__FieldValue
    scalar link__Import
    enum link__Purpose {
      SECURITY
      EXECUTION
    }
  `;

  it('using one context: nested userCurrency { isoCode } fills amountInUserCurrency', async () => {
    // Doc: User @context + Transaction.amountInUserCurrency(currencyCode: @fromContext
    //   "$userContext { userCurrency { isoCode } }")
    const supergraphSdl = /* GraphQL */ `
      ${DOC_JOIN_PREAMBLE}
      enum join__Graph {
        ACCOUNTS @join__graph(name: "accounts", url: "http://accounts")
      }
      type Query @join__type(graph: ACCOUNTS) {
        users: [User]
      }
      type Currency @join__type(graph: ACCOUNTS) {
        id: ID!
        isoCode: String
      }
      type User @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__userContext") {
        id: ID!
        userCurrency: Currency
        lastTransaction: Transaction
      }
      type Transaction @join__type(graph: ACCOUNTS, key: "id") {
        id: ID!
        amountInUserCurrency: Int
          @join__field(
            graph: ACCOUNTS
            contextArguments: [
              {
                context: "accounts__userContext"
                name: "currencyCode"
                type: "String"
                selection: " { userCurrency { isoCode } }"
              }
            ]
          )
      }
    `;
    const subgraph = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.8"
              import: ["@key", "@context", "@fromContext"]
            )
          type Query {
            users: [User]
          }
          type Currency {
            id: ID!
            isoCode: String
          }
          type User @key(fields: "id") @context(name: "userContext") {
            id: ID!
            userCurrency: Currency
            lastTransaction: Transaction
          }
          type Transaction @key(fields: "id") {
            id: ID!
            amountInUserCurrency(
              currencyCode: String @fromContext(field: "$userContext { userCurrency { isoCode } }")
            ): Int
          }
        `),
        resolvers: {
          Query: {
            users: () => [
              {
                id: 'u1',
                userCurrency: { id: 'c1', isoCode: 'USD' },
                lastTransaction: { __typename: 'Transaction', id: 't1' },
              },
              {
                id: 'u2',
                userCurrency: { id: 'c2', isoCode: 'EUR' },
                lastTransaction: { __typename: 'Transaction', id: 't2' },
              },
            ],
          },
          Transaction: {
            amountInUserCurrency: (
              _: unknown,
              { currencyCode }: { currencyCode?: string | null },
            ) => (currencyCode === 'USD' ? 100 : currencyCode === 'EUR' ? 90 : null),
            __resolveReference: (ref: { id: string }) => ({
              __typename: 'Transaction',
              id: ref.id,
            }),
          },
          User: {
            __resolveReference: (ref: { id: string }) => ({
              __typename: 'User',
              id: ref.id,
              userCurrency: {
                id: ref.id === 'u1' ? 'c1' : 'c2',
                isoCode: ref.id === 'u1' ? 'USD' : 'EUR',
              },
            }),
          },
        },
      },
    ]);
    const schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschema) {
        subschema.executor = createDefaultExecutor(subgraph);
      },
    });
    // Public API omits the contextual argument (doc note).
    const tx = schema.getType('Transaction') as any;
    expect(tx.getFields().amountInUserCurrency.args).toHaveLength(0);

    const result = await getBackboneExecutorBySchema(schema)({
      document: parse(`{ users { lastTransaction { amountInUserCurrency } } }`),
    });
    expect(result).toEqual({
      data: {
        users: [
          { lastTransaction: { amountInUserCurrency: 100 } },
          { lastTransaction: { amountInUserCurrency: 90 } },
        ],
      },
    });
  });

  it('type conditions: prop1 branches by provider type; prop2 uses shared field', async () => {
    // Doc: A/B/C all @context(name: "context1"); Child.prop1 uses
    //   ... on A|B { someField } ... on C { someOtherField }; prop2 uses { field }.
    const supergraphSdl = /* GraphQL */ `
      ${DOC_JOIN_PREAMBLE}
      enum join__Graph {
        ACCOUNTS @join__graph(name: "accounts", url: "http://accounts")
      }
      type Query @join__type(graph: ACCOUNTS) {
        a: A
        b: B
        c: C
      }
      type A @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__context1") {
        id: ID!
        field: String
        someField: String
        child: Child
      }
      type B @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__context1") {
        id: ID!
        field: String
        someField: String
        child: Child
      }
      type C @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__context1") {
        id: ID!
        field: String
        someOtherField: String
        child: Child
      }
      type Child @join__type(graph: ACCOUNTS, key: "id") {
        id: ID!
        prop1: Int
          @join__field(
            graph: ACCOUNTS
            contextArguments: [
              {
                context: "accounts__context1"
                name: "arg"
                type: "String"
                selection: " ... on A { someField } ... on B { someField } ... on C { someOtherField }"
              }
            ]
          )
        prop2: Int
          @join__field(
            graph: ACCOUNTS
            contextArguments: [
              {
                context: "accounts__context1"
                name: "arg"
                type: "String"
                selection: " { field }"
              }
            ]
          )
      }
    `;
    const subgraph = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.8"
              import: ["@key", "@context", "@fromContext"]
            )
          type Query {
            a: A
            b: B
            c: C
          }
          type A @key(fields: "id") @context(name: "context1") {
            id: ID!
            field: String
            someField: String
            child: Child
          }
          type B @key(fields: "id") @context(name: "context1") {
            id: ID!
            field: String
            someField: String
            child: Child
          }
          type C @key(fields: "id") @context(name: "context1") {
            id: ID!
            field: String
            someOtherField: String
            child: Child
          }
          type Child @key(fields: "id") {
            id: ID!
            prop1(
              arg: String
                @fromContext(
                  field: "$context1 ... on A { someField } ... on B { someField } ... on C { someOtherField }"
                )
            ): Int
            prop2(arg: String @fromContext(field: "$context1 { field }")): Int
          }
        `),
        resolvers: {
          Query: {
            a: () => ({
              __typename: 'A',
              id: 'a1',
              field: 'fa',
              someField: 'sa',
              child: { __typename: 'Child', id: 'ca' },
            }),
            b: () => ({
              __typename: 'B',
              id: 'b1',
              field: 'fb',
              someField: 'sb',
              child: { __typename: 'Child', id: 'cb' },
            }),
            c: () => ({
              __typename: 'C',
              id: 'c1',
              field: 'fc',
              someOtherField: 'sc',
              child: { __typename: 'Child', id: 'cc' },
            }),
          },
          Child: {
            prop1: (_: unknown, { arg }: { arg?: string | null }) =>
              arg === 'sa' ? 1 : arg === 'sb' ? 2 : arg === 'sc' ? 3 : null,
            prop2: (_: unknown, { arg }: { arg?: string | null }) =>
              arg === 'fa' ? 10 : arg === 'fb' ? 20 : arg === 'fc' ? 30 : null,
            __resolveReference: (ref: { id: string }) => ({
              __typename: 'Child',
              id: ref.id,
            }),
          },
          A: {
            __resolveReference: (ref: { id: string }) => ({
              __typename: 'A',
              id: ref.id,
              field: 'fa',
              someField: 'sa',
            }),
          },
          B: {
            __resolveReference: (ref: { id: string }) => ({
              __typename: 'B',
              id: ref.id,
              field: 'fb',
              someField: 'sb',
            }),
          },
          C: {
            __resolveReference: (ref: { id: string }) => ({
              __typename: 'C',
              id: ref.id,
              field: 'fc',
              someOtherField: 'sc',
            }),
          },
        },
      },
    ]);
    const schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschema) {
        subschema.executor = createDefaultExecutor(subgraph);
      },
    });
    const result = await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        a { child { prop1 prop2 } }
        b { child { prop1 prop2 } }
        c { child { prop1 prop2 } }
      }`),
    });
    expect(result).toEqual({
      data: {
        a: { child: { prop1: 1, prop2: 10 } },
        b: { child: { prop1: 2, prop2: 20 } },
        c: { child: { prop1: 3, prop2: 30 } },
      },
    });
  });

  it('disambiguating contexts: nearest ancestor wins over grandparent', async () => {
    // Doc: A and B both @context(name: "context1"); C.prop uses $context1 { field }.
    // Nested A → B → C: B is closer, so C must read B.field (not A.field).
    const supergraphSdl = /* GraphQL */ `
      ${DOC_JOIN_PREAMBLE}
      enum join__Graph {
        ACCOUNTS @join__graph(name: "accounts", url: "http://accounts")
      }
      type Query @join__type(graph: ACCOUNTS) {
        a: A
      }
      type A @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__context1") {
        id: ID!
        field: String
        b: B
      }
      type B @join__type(graph: ACCOUNTS, key: "id") @context(name: "accounts__context1") {
        id: ID!
        field: String
        c: C
      }
      type C @join__type(graph: ACCOUNTS, key: "id") {
        id: ID!
        prop: Int
          @join__field(
            graph: ACCOUNTS
            contextArguments: [
              {
                context: "accounts__context1"
                name: "arg"
                type: "String"
                selection: " { field }"
              }
            ]
          )
      }
    `;
    const subgraph = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.8"
              import: ["@key", "@context", "@fromContext"]
            )
          type Query {
            a: A
          }
          type A @key(fields: "id") @context(name: "context1") {
            id: ID!
            field: String
            b: B
          }
          type B @key(fields: "id") @context(name: "context1") {
            id: ID!
            field: String
            c: C
          }
          type C @key(fields: "id") {
            id: ID!
            prop(arg: String @fromContext(field: "$context1 { field }")): Int
          }
        `),
        resolvers: {
          Query: {
            a: () => ({
              __typename: 'A',
              id: 'a1',
              field: 'fromA',
              b: {
                __typename: 'B',
                id: 'b1',
                field: 'fromB',
                c: { __typename: 'C', id: 'c1' },
              },
            }),
          },
          C: {
            prop: (_: unknown, { arg }: { arg?: string | null }) => {
              if (arg === 'fromB') return 2;
              if (arg === 'fromA') return 1;
              return null;
            },
            __resolveReference: (ref: { id: string }) => ({
              __typename: 'C',
              id: ref.id,
            }),
          },
          A: {
            __resolveReference: (ref: { id: string }) => ({
              __typename: 'A',
              id: ref.id,
              field: 'fromA',
            }),
          },
          B: {
            __resolveReference: (ref: { id: string }) => ({
              __typename: 'B',
              id: ref.id,
              field: 'fromB',
            }),
          },
        },
      },
    ]);
    const schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschema) {
        subschema.executor = createDefaultExecutor(subgraph);
      },
    });
    // Plan must target parentDepth 1 (B), not 2 (A).
    const plan = buildQueryPlan(
      schema,
      parse(`{ a { b { c { prop } } } }`).definitions[0] as any,
      {},
      undefined,
    );
    let depth: number | undefined;
    const walk = (n: any) => {
      if (n?.kind === 'Fetch' && n.contextArguments?.[0]) {
        depth = n.contextArguments[0].parentDepth;
      }
      for (const c of n?.nodes ?? []) walk(c);
      if (n?.continue) walk(n.continue);
    };
    walk(planTree(plan));
    expect(depth).toBe(1);

    const result = await getBackboneExecutorBySchema(schema)({
      document: parse(`{ a { b { c { prop } } } }`),
    });
    expect(result).toEqual({
      data: { a: { b: { c: { prop: 2 } } } },
    });
  });

  it('cross-subgraph: @external userCurrency bridged into @fromContext', async () => {
    // Doc: accounts owns User.userCurrency; transactions declares User @context
    // with userCurrency @external and Transaction.amountInUserCurrency @fromContext.
    const supergraphSdl = /* GraphQL */ `
      ${DOC_JOIN_PREAMBLE}
      enum join__Graph {
        ACCOUNTS @join__graph(name: "accounts", url: "http://accounts")
        TRANSACTIONS @join__graph(name: "transactions", url: "http://transactions")
      }
      type Query @join__type(graph: ACCOUNTS) @join__type(graph: TRANSACTIONS) {
        user(id: ID!): User @join__field(graph: TRANSACTIONS)
      }
      type Currency @join__type(graph: ACCOUNTS) @join__type(graph: TRANSACTIONS) {
        id: ID!
        isoCode: String
      }
      type User
        @join__type(graph: ACCOUNTS, key: "id")
        @join__type(graph: TRANSACTIONS, key: "id")
        @context(name: "transactions__userContext") {
        id: ID!
        userCurrency: Currency
          @join__field(graph: ACCOUNTS)
          @join__field(graph: TRANSACTIONS, external: true)
        lastTransaction: Transaction @join__field(graph: TRANSACTIONS)
      }
      type Transaction @join__type(graph: TRANSACTIONS, key: "id") {
        id: ID!
        amountInUserCurrency: Int
          @join__field(
            graph: TRANSACTIONS
            contextArguments: [
              {
                context: "transactions__userContext"
                name: "currencyCode"
                type: "String"
                selection: " { userCurrency { isoCode } }"
              }
            ]
          )
      }
    `;
    const accounts = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(url: "https://specs.apollo.dev/federation/v2.8", import: ["@key", "@shareable"])
          type Query {
            _accountsPlaceholder: Boolean
          }
          type Currency @shareable {
            id: ID!
            isoCode: String
          }
          type User @key(fields: "id") {
            id: ID!
            userCurrency: Currency
          }
        `),
        resolvers: {
          User: {
            __resolveReference: (ref: { id: string }) => ({
              __typename: 'User',
              id: ref.id,
              userCurrency: {
                id: 'c1',
                isoCode: ref.id === 'u1' ? 'USD' : 'EUR',
              },
            }),
            userCurrency: (u: { id: string; userCurrency?: { isoCode: string } }) =>
              u.userCurrency ?? {
                id: 'c1',
                isoCode: u.id === 'u1' ? 'USD' : 'EUR',
              },
          },
        },
      },
    ]);
    const transactions = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.8"
              import: ["@key", "@context", "@fromContext", "@external", "@shareable"]
            )
          type Query {
            user(id: ID!): User
          }
          type Currency @shareable {
            id: ID!
            isoCode: String
          }
          type User @key(fields: "id") @context(name: "userContext") {
            id: ID!
            userCurrency: Currency @external
            lastTransaction: Transaction
          }
          type Transaction @key(fields: "id") {
            id: ID!
            amountInUserCurrency(
              currencyCode: String @fromContext(field: "$userContext { userCurrency { isoCode } }")
            ): Int
          }
        `),
        resolvers: {
          Query: {
            user: (_: unknown, { id }: { id: string }) => ({
              __typename: 'User',
              id,
              lastTransaction: { __typename: 'Transaction', id: `t-${id}` },
            }),
          },
          User: {
            __resolveReference: (ref: { id: string }) => ({
              __typename: 'User',
              id: ref.id,
            }),
            lastTransaction: (u: { id: string }) => ({
              __typename: 'Transaction',
              id: `t-${u.id}`,
            }),
          },
          Transaction: {
            amountInUserCurrency: (
              _: unknown,
              { currencyCode }: { currencyCode?: string | null },
            ) => (currencyCode === 'USD' ? 100 : currencyCode === 'EUR' ? 90 : null),
            __resolveReference: (ref: { id: string }) => ({
              __typename: 'Transaction',
              id: ref.id,
            }),
          },
        },
      },
    ]);
    const accountsExec = createDefaultExecutor(accounts);
    const transactionsExec = createDefaultExecutor(transactions);
    const schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschema) {
        const name = (subschema.name ?? '').toLowerCase();
        if (name.includes('accounts')) {
          subschema.executor = accountsExec;
        } else {
          subschema.executor = transactionsExec;
        }
      },
    });
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        user(id: "u1") {
          userCurrency { isoCode }
          lastTransaction { amountInUserCurrency }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result).toEqual({
      data: {
        user: {
          userCurrency: { isoCode: 'USD' },
          lastTransaction: { amountInUserCurrency: 100 },
        },
      },
    });
  });
});

describe('fromContext CodeRabbit regressions (tip 64b92aa batch)', () => {
  function printInjected(
    schema: ReturnType<typeof createGateway>,
    selections: any[],
    fragments?: Record<string, any>,
  ): string {
    const stitchingInfo = schema.extensions?.stitchingInfo as any;
    const injected = injectContextBridgesIntoSelections(
      schema,
      stitchingInfo,
      'Query',
      selections,
      fragments,
    );
    return print({
      kind: Kind.DOCUMENT,
      definitions: [
        {
          kind: Kind.OPERATION_DEFINITION,
          operation: 'query',
          selectionSet: { kind: Kind.SELECTION_SET, selections: injected },
        },
        ...Object.values(fragments ?? {}),
      ],
    });
  }

  it('visits a named fragment under each distinct ancestor path', async () => {
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    // Preview is not a context provider; User is. Spreading Amount under preview
    // first must not prevent the User path from recording its currency bridge.
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Transaction {
          id: ID!
          amount(code: String): Int
        }
        type Preview {
          transactions: [Transaction]
        }
        type User {
          id: ID!
          currency: String
          transactions: [Transaction]
        }
        type Dashboard {
          preview: Preview
          user: User
        }
        type Query {
          dashboard: Dashboard
          transactionById(id: ID!): Transaction
        }
      `,
      resolvers: {
        Query: {
          dashboard: () => ({
            preview: { transactions: [{ id: 't0' }] },
            user: { id: 'u1', currency: 'USD', transactions: [{ id: 't1' }] },
          }),
          transactionById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        Transaction: {
          amount: (_: unknown, { code }: { code?: string }) => (code === 'USD' ? 100 : 0),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          merge: {
            Transaction: {
              selectionSet: '{ id }',
              fieldName: 'transactionById',
              args: (id: string) => ({ id }),
              fields: {
                amount: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'userContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    const doc = parse(/* GraphQL */ `
      {
        dashboard {
          preview {
            transactions {
              ...Amount
            }
          }
          user {
            transactions {
              ...Amount
            }
          }
        }
      }
      fragment Amount on Transaction {
        amount
      }
    `);
    const op = doc.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION)!;
    const fragments: Record<string, any> = {};
    for (const d of doc.definitions) {
      if (d.kind === Kind.FRAGMENT_DEFINITION) {
        fragments[d.name.value] = d;
      }
    }
    const stitchingInfo = schema.extensions?.stitchingInfo as any;
    const injected = injectContextBridgesIntoSelections(
      schema,
      stitchingInfo,
      'Query',
      op.selectionSet.selections,
      fragments,
    );
    const printed = print({
      kind: Kind.DOCUMENT,
      definitions: [
        {
          kind: Kind.OPERATION_DEFINITION,
          operation: 'query',
          selectionSet: { kind: Kind.SELECTION_SET, selections: injected },
        },
      ],
    });
    // User path must receive the currency bridge despite Amount being visited
    // first under preview (no provider).
    expect(printed).toMatch(/user\s*\{[\s\S]*?\bcurrency\b/);
    // preview block itself must not inject a currency sibling (no provider).
    expect(printed).toMatch(
      /preview\s*\{\s*transactions\s*\{\s*\.\.\. on Transaction \{\s*amount\s*\}\s*\}\s*\}/,
    );
  });
  it('does not reuse a provider field from a @skip fragment', () => {
    const schema = createGateway();
    const doc = parse(/* GraphQL */ `
      {
        users {
          ... on User @skip(if: true) {
            currency
          }
          transactions {
            amount
          }
        }
      }
    `);
    const op = doc.definitions[0] as any;
    const stitchingInfo = schema.extensions?.stitchingInfo as any;
    const injected = injectContextBridgesIntoSelections(
      schema,
      stitchingInfo,
      'Query',
      op.selectionSet.selections,
    );
    // Inspect AST: require an unconditional currency (aliased or not) under users.
    const users = injected.find(
      (s: any) => s.kind === Kind.FIELD && s.name.value === 'users',
    ) as any;
    expect(users?.selectionSet?.selections).toBeDefined();
    const usersSels: any[] = users.selectionSet.selections;
    const unconditionalCurrency = usersSels.filter((s: any) => {
      if (s.kind !== Kind.FIELD) {
        return false;
      }
      // Schema field currency, not gated on the field itself.
      if (s.name.value !== 'currency') {
        return false;
      }
      const dirs = s.directives ?? [];
      return !dirs.some((d: any) => d.name.value === 'skip' || d.name.value === 'include');
    });
    expect(unconditionalCurrency.length).toBeGreaterThanOrEqual(1);
    // Must not be only the occurrence inside the @skip fragment.
    const skipFrag = usersSels.find(
      (s: any) =>
        s.kind === Kind.INLINE_FRAGMENT &&
        (s.directives ?? []).some((d: any) => d.name.value === 'skip'),
    );
    expect(skipFrag).toBeDefined();
    // Bridge field must be a direct sibling of the skip fragment, not inside it.
    const currencyInsideSkip = (skipFrag.selectionSet?.selections ?? []).some(
      (s: any) =>
        s.kind === Kind.FIELD &&
        s.name.value === 'currency' &&
        unconditionalCurrency.some((u: any) => u === s),
    );
    expect(currencyInsideSkip).toBe(false);
  });

  it('typed context bridge is not suppressed by a @skip fragment on the same type', async () => {
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    // Context selection is a typed bridge `... on User { currency }`. Client
    // `@skip` on the same type must not suppress the unconditional bridge.
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Account {
          id: ID!
          transactions: [Transaction]
        }
        type User implements Account {
          id: ID!
          currency: String
          transactions: [Transaction]
        }
        type Other implements Account {
          id: ID!
          currency: String
          transactions: [Transaction]
        }
        type Transaction {
          id: ID!
          amount(code: String): Int
        }
        type Query {
          accounts: [Account]
          transactionById(id: ID!): Transaction
        }
      `,
      resolvers: {
        Query: {
          accounts: () => [
            { __typename: 'User', id: 'u1', currency: 'USD', transactions: [{ id: 't1' }] },
            { __typename: 'Other', id: 'o1', currency: 'EUR', transactions: [{ id: 't2' }] },
          ],
          transactionById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        Account: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? 'User',
        },
        Transaction: {
          amount: (_: unknown, { code }: { code?: string }) =>
            code === 'USD' ? 100 : code === 'EUR' ? 90 : null,
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Transaction: {
              selectionSet: '{ id }',
              fieldName: 'transactionById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                amount: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'accountContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ ... on User { currency } }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      // Account is the provider so typed `... on User { currency }` bridges attach
      // at the accounts selection level (implementors alone would not match Account).
      contextProviders: { accountContext: ['Account'] },
    });
    const stitchingInfo = schema.extensions?.stitchingInfo as any;
    const doc = parse(/* GraphQL */ `
      {
        accounts {
          ... on User @skip(if: true) {
            currency
          }
          transactions {
            amount
          }
        }
      }
    `);
    const op = doc.definitions[0] as any;
    const injected = injectContextBridgesIntoSelections(
      schema,
      stitchingInfo,
      'Query',
      op.selectionSet.selections,
    );
    const accounts = injected.find(
      (s: any) => s.kind === Kind.FIELD && s.name.value === 'accounts',
    ) as any;
    const sels: any[] = accounts.selectionSet.selections;
    // Unconditional typed bridge must appear outside the @skip fragment
    // (interior may be aliased `__mesh_ctx_currency` when skip occupies `currency`).
    const skipFrag = sels.find(
      (s: any) =>
        s.kind === Kind.INLINE_FRAGMENT &&
        (s.directives ?? []).some((d: any) => d.name.value === 'skip'),
    );
    const unconditionalTypedBridge = sels.find(
      (s: any) =>
        s.kind === Kind.INLINE_FRAGMENT &&
        s.typeCondition?.name.value === 'User' &&
        s !== skipFrag &&
        !(s.directives ?? []).some(
          (d: any) => d.name.value === 'skip' || d.name.value === 'include',
        ) &&
        (s.selectionSet?.selections ?? []).some(
          (c: any) => c.kind === Kind.FIELD && c.name.value === 'currency',
        ),
    );
    expect(unconditionalTypedBridge).toBeDefined();
    expect(skipFrag).toBeDefined();
    expect(unconditionalTypedBridge).not.toBe(skipFrag);

    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        accounts {
          ... on User @skip(if: true) {
            currency
          }
          transactions { amount }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    // User path still gets currency via the unconditional typed bridge.
    expect(result.data).toEqual({
      accounts: [{ transactions: [{ amount: 100 }] }, { transactions: [{ amount: null }] }],
    });
  });

  it('typed bridge is not suppressed by a gated child field inside a matching fragment', async () => {
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    // Unconditional `... on User { currency @skip }` must not satisfy the typed
    // bridge `... on User { currency }` — child directives are part of coverage.
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Account {
          id: ID!
          transactions: [Transaction]
        }
        type User implements Account {
          id: ID!
          currency: String
          transactions: [Transaction]
        }
        type Other implements Account {
          id: ID!
          currency: String
          transactions: [Transaction]
        }
        type Transaction {
          id: ID!
          amount(code: String): Int
        }
        type Query {
          accounts: [Account]
          transactionById(id: ID!): Transaction
        }
      `,
      resolvers: {
        Query: {
          accounts: () => [
            { __typename: 'User', id: 'u1', currency: 'USD', transactions: [{ id: 't1' }] },
            { __typename: 'Other', id: 'o1', currency: 'EUR', transactions: [{ id: 't2' }] },
          ],
          transactionById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        Account: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? 'User',
        },
        Transaction: {
          amount: (_: unknown, { code }: { code?: string }) =>
            code === 'USD' ? 100 : code === 'EUR' ? 90 : null,
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Transaction: {
              selectionSet: '{ id }',
              fieldName: 'transactionById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                amount: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'accountContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ ... on User { currency } }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { accountContext: ['Account'] },
    });
    const stitchingInfo = schema.extensions?.stitchingInfo as any;
    const doc = parse(/* GraphQL */ `
      {
        accounts {
          ... on User {
            currency @skip(if: true)
          }
          transactions {
            amount
          }
        }
      }
    `);
    const op = doc.definitions[0] as any;
    const injected = injectContextBridgesIntoSelections(
      schema,
      stitchingInfo,
      'Query',
      op.selectionSet.selections,
    );
    const accounts = injected.find(
      (s: any) => s.kind === Kind.FIELD && s.name.value === 'accounts',
    ) as any;
    const sels: any[] = accounts.selectionSet.selections;
    const userFrags = sels.filter(
      (s: any) =>
        s.kind === Kind.INLINE_FRAGMENT &&
        s.typeCondition?.name.value === 'User' &&
        !(s.directives ?? []).some(
          (d: any) => d.name.value === 'skip' || d.name.value === 'include',
        ),
    );
    const hasUngatedCurrency = userFrags.some((frag: any) =>
      (frag.selectionSet?.selections ?? []).some(
        (c: any) =>
          c.kind === Kind.FIELD &&
          c.name.value === 'currency' &&
          !(c.directives ?? []).some(
            (d: any) => d.name.value === 'skip' || d.name.value === 'include',
          ),
      ),
    );
    expect(hasUngatedCurrency).toBe(true);

    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        accounts {
          ... on User {
            currency @skip(if: true)
          }
          transactions { amount }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      accounts: [{ transactions: [{ amount: 100 }] }, { transactions: [{ amount: null }] }],
    });
  });

  it('User-only context field on Account path injects typed bridge, not bare currency', async () => {
    // Provider is concrete User; path type is interface Account; selection is
    // bare `{ currency }` (User-only). Bridge must not place `currency` on
    // Account — wrap as `... on User { currency }` and still execute.
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Account {
          id: ID!
          transactions: [Transaction]
        }
        type User implements Account {
          id: ID!
          currency: String
          transactions: [Transaction]
        }
        type Other implements Account {
          id: ID!
          transactions: [Transaction]
        }
        type Transaction {
          id: ID!
          amount(code: String): Int
        }
        type Query {
          accounts: [Account]
          transactionById(id: ID!): Transaction
        }
      `,
      resolvers: {
        Query: {
          accounts: () => [
            { __typename: 'User', id: 'u1', currency: 'USD', transactions: [{ id: 't1' }] },
            { __typename: 'Other', id: 'o1', transactions: [{ id: 't2' }] },
          ],
          transactionById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        Account: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? 'User',
        },
        Transaction: {
          amount: (_: unknown, { code }: { code?: string }) => (code === 'USD' ? 100 : null),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Transaction: {
              selectionSet: '{ id }',
              fieldName: 'transactionById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                amount: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'userContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    const stitchingInfo = schema.extensions?.stitchingInfo as any;
    const op = parse(`{ accounts { transactions { amount } } }`).definitions[0] as any;
    const injected = injectContextBridgesIntoSelections(
      schema,
      stitchingInfo,
      'Query',
      op.selectionSet.selections,
    );
    const accounts = injected.find(
      (s: any) => s.kind === Kind.FIELD && s.name.value === 'accounts',
    ) as any;
    const sels: any[] = accounts.selectionSet.selections;
    // Must not inject bare `currency` on Account (field does not exist there).
    expect(sels.some((s: any) => s.kind === Kind.FIELD && s.name.value === 'currency')).toBe(false);
    const typedBridge = sels.find(
      (s: any) =>
        s.kind === Kind.INLINE_FRAGMENT &&
        s.typeCondition?.name.value === 'User' &&
        (s.selectionSet?.selections ?? []).some(
          (c: any) => c.kind === Kind.FIELD && c.name.value === 'currency',
        ),
    );
    expect(typedBridge).toBeDefined();

    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(`{ accounts { transactions { amount } } }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      accounts: [{ transactions: [{ amount: 100 }] }, { transactions: [{ amount: null }] }],
    });
  });

  it('nested fragments at the same object level reserve enclosing response keys', () => {
    const schema = createGateway();
    const doc = parse(/* GraphQL */ `
      {
        users {
          __mesh_ctx_currency: id
          ... on User {
            ... on User {
              currency: id
              transactions {
                amount
              }
            }
          }
        }
      }
    `);
    const op = doc.definitions[0] as any;
    const printed = printInjected(schema, op.selectionSet.selections);
    // Deepest merge must see enclosing `__mesh_ctx_currency` and allocate `_1`.
    expect(printed).toMatch(/__mesh_ctx_currency_1\s*:\s*currency/);
    expect(printed).not.toMatch(
      /__mesh_ctx_currency\s*:\s*id[\s\S]*__mesh_ctx_currency\s*:\s*currency(?!_)/,
    );
  });

  it('reserves enclosing response keys before allocating fragment bridges', () => {
    const schema = createGateway();
    const doc = parse(/* GraphQL */ `
      {
        users {
          __mesh_ctx_currency: id
          ... on User {
            currency: id
            transactions {
              amount
            }
          }
        }
      }
    `);
    const op = doc.definitions[0] as any;
    const printed = printInjected(schema, op.selectionSet.selections);
    // Inner merge must not allocate bare `__mesh_ctx_currency: currency` —
    // that key is already the client's id alias at the same User object.
    expect(printed).toMatch(/__mesh_ctx_currency_1\s*:\s*currency/);
    expect(printed).not.toMatch(
      /__mesh_ctx_currency\s*:\s*id[\s\S]*__mesh_ctx_currency\s*:\s*currency/,
    );
  });

  it('merges required children into fields found inside inline fragments', async () => {
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Preference {
          id: ID!
          isoCode: String
          label: String
        }
        type Locale {
          id: ID!
          label(code: String): String
        }
        type User {
          id: ID!
          preferences: Preference
          locale: Locale
        }
        type Query {
          users: [User]
          preferenceById(id: ID!): Preference
          localeById(id: ID!): Locale
        }
      `,
      resolvers: {
        Query: {
          users: () => [{ id: 'u1' }],
          preferenceById: () => ({ id: 'p1', isoCode: 'USD', label: 'USD' }),
          localeById: () => ({ id: 'l1' }),
        },
        User: {
          preferences: () => ({ id: 'p1', isoCode: 'USD', label: 'USD' }),
          locale: () => ({ id: 'l1' }),
        },
        Locale: {
          label: (_: unknown, { code }: { code?: string }) => `loc:${code}`,
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          merge: {
            Preference: {
              selectionSet: '{ id }',
              fieldName: 'preferenceById',
              args: (id: string) => ({ id }),
            },
            Locale: {
              selectionSet: '{ id }',
              fieldName: 'localeById',
              args: (id: string) => ({ id }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'userContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ preferences { isoCode } }',
                    },
                  ],
                },
              },
            },
            User: {
              selectionSet: '{ id }',
              fieldName: 'users',
              key: () => 'u1',
              argsFromKeys: () => ({}),
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    const stitchingInfo = schema.extensions?.stitchingInfo as any;
    const doc = parse(/* GraphQL */ `
      {
        users {
          ... on User {
            preferences {
              label
            }
            locale {
              label
            }
          }
        }
      }
    `);
    const op = doc.definitions[0] as any;
    const injected = injectContextBridgesIntoSelections(
      schema,
      stitchingInfo,
      'Query',
      op.selectionSet.selections,
    );
    const printed = print({
      kind: Kind.DOCUMENT,
      definitions: [
        {
          kind: Kind.OPERATION_DEFINITION,
          operation: 'query',
          selectionSet: { kind: Kind.SELECTION_SET, selections: injected },
        },
      ],
    });
    // preferences lives only under a typed fragment (narrowing) — an
    // unconditional bridge (natural or `__mesh_ctx_*`) must still request isoCode.
    expect(printed).toMatch(/(?:__mesh_ctx_preferences\s*:\s*)?preferences\s*\{[^}]*isoCode/);
  });

  it('maps singleton merge errors onto the public field path', async () => {
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    const { GraphQLError } = await import('graphql');
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Preference {
          id: ID!
          isoCode: String
        }
        type Locale {
          id: ID!
          label(code: String): String
        }
        type Order {
          id: ID!
          locale: Locale
        }
        type User {
          id: ID!
          preferences: Preference
          orders: [Order]
        }
        type Query {
          users: [User]
          localeById(id: ID!): Locale
        }
      `,
      resolvers: {
        Query: {
          users: () => [
            {
              id: 'u1',
              preferences: { id: 'p1', isoCode: 'USD' },
              orders: [{ id: 'o1', locale: { id: 'l1' } }],
            },
          ],
          localeById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        Locale: {
          label: () => {
            throw new GraphQLError('label failed');
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Locale: {
              selectionSet: '{ id }',
              fieldName: 'localeById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'userContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ preferences { isoCode } }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        users {
          preferences { isoCode }
          orders {
            locale { label }
          }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors?.length).toBeGreaterThan(0);
    const paths = (result.errors ?? []).map(e => e.path);
    // Must not leave the internal merge field name as the sole path prefix.
    expect(paths.some(p => p?.[0] === 'localeById')).toBe(false);
    expect(paths).toContainEqual(['users', 0, 'orders', 0, 'locale', 'label']);
  });

  it('injects currency under buyer only, not sibling reviewer User', async () => {
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          currency: String!
          transactions: [Transaction]
        }
        type Transaction {
          id: ID!
          amount(code: String): Int
        }
        type Org {
          id: ID!
          buyer: User
          reviewer: User
        }
        type Query {
          org: Org
          transactionById(id: ID!): Transaction
        }
      `,
      resolvers: {
        Query: {
          org: () => ({
            id: 'o1',
            buyer: { id: 'b1', currency: 'USD', transactions: [{ id: 't1' }] },
            reviewer: { id: 'r1', currency: 'EUR' },
          }),
          transactionById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        Transaction: {
          amount: (_: unknown, { code }: { code?: string }) => (code === 'USD' ? 100 : 0),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Transaction: {
              selectionSet: '{ id }',
              fieldName: 'transactionById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                amount: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'userContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    const op = parse(`{
      org {
        buyer { transactions { amount } }
        reviewer { id }
      }
    }`).definitions[0] as any;
    const stitchingInfo = schema.extensions?.stitchingInfo as any;
    const injected = injectContextBridgesIntoSelections(
      schema,
      stitchingInfo,
      'Query',
      op.selectionSet.selections,
    );
    const printed = print({
      kind: Kind.DOCUMENT,
      definitions: [
        {
          kind: Kind.OPERATION_DEFINITION,
          operation: 'query',
          selectionSet: { kind: Kind.SELECTION_SET, selections: injected },
        },
      ],
    });
    // currency is injected under buyer (after nested transactions), not reviewer.
    expect(printed).toMatch(/buyer\s*\{[\s\S]*?\bcurrency\b[\s\S]*?\}\s*reviewer/);
    expect(printed).not.toMatch(/reviewer\s*\{[\s\S]*?\bcurrency\b/);

    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        org {
          buyer { transactions { amount } }
          reviewer { id }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      org: {
        buyer: { transactions: [{ amount: 100 }] },
        reviewer: { id: 'r1' },
      },
    });
  });

  it('keeps first fragment branch type when response keys overlap', async () => {
    // `... on User { account { … } }` before `... on Org { account { … } }` must
    // keep User as the concrete type for the shared `account` key so the User
    // context provider still matches on the flatten-path walk.
    const { typeNamesAlongFlattenPath } = await import('@graphql-tools/stitch');
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        parties: [Party]
      }
      union Party = User | Org
      type User {
        currency: String
        account: Account
      }
      type Org {
        account: Account
      }
      type Account {
        id: ID
        transactions: [Transaction]
      }
      type Transaction {
        amount: Int
      }
    `);
    const document = parse(`{
      parties {
        ... on User {
          account { transactions { amount } }
        }
        ... on Org {
          account { id }
        }
      }
    }`);
    const types = typeNamesAlongFlattenPath(schema, ['parties', 'account', 'transactions'], {
      operation: document.definitions[0] as any,
      rootType: schema.getQueryType()!,
    });
    // First-match User must win over later Org for the shared account key.
    expect(types).toContain('User');
    expect(types.indexOf('User')).toBeLessThan(types.indexOf('Account'));
    expect(types).not.toContain('Org');
  });

  it('ordinary BatchFetch beside contextual Fetch keeps completion ids', async () => {
    // Two subgraphs so Book/Magazine need entity Fetches. Dual-root coalesce +
    // Magazine batch beside contextual Item. (Per-alias multi-id re-expand is
    // covered by packages/stitch/tests/backbone/batch-fetch-dependency-meta.test.ts.)
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    const shelves = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
        }
        type Magazine {
          id: ID!
        }
        type Item {
          id: ID!
        }
        type Shelf {
          id: ID!
          currency: String
          book: Book
          magazine: Magazine
          item: Item
        }
        type Query {
          shelves: [Shelf]
          moreShelves: [Shelf]
        }
      `,
      resolvers: {
        Query: {
          shelves: () => [
            {
              id: 's1',
              currency: 'USD',
              book: { id: 'b1' },
              magazine: { id: 'm1' },
              item: { id: 'i1' },
            },
          ],
          moreShelves: () => [
            {
              id: 's2',
              currency: 'EUR',
              book: { id: 'b2' },
              magazine: { id: 'm2' },
              item: { id: 'i2' },
            },
          ],
        },
      },
    });
    const inventory = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          title: String
        }
        type Magazine {
          id: ID!
          issue: String
        }
        type Item {
          id: ID!
          label(code: String): String
        }
        type Query {
          bookById(id: ID!): Book
          magazineById(id: ID!): Magazine
          itemById(id: ID!): Item
        }
      `,
      resolvers: {
        Query: {
          bookById: (_: unknown, { id }: { id: string }) => ({
            id,
            title: id === 'b1' ? 'T' : 'U',
          }),
          magazineById: (_: unknown, { id }: { id: string }) => ({
            id,
            issue: id === 'm1' ? '1' : '2',
          }),
          itemById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        Item: {
          label: (_: unknown, { code }: { code?: string }) => `label:${code ?? ''}`,
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { schema: shelves, executor: createDefaultExecutor(shelves) },
        {
          schema: inventory,
          executor: createDefaultExecutor(inventory),
          merge: {
            Book: {
              selectionSet: '{ id }',
              fieldName: 'bookById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: { title: { selectionSet: '{ id }', computed: true } },
            },
            Magazine: {
              selectionSet: '{ id }',
              fieldName: 'magazineById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: { issue: { selectionSet: '{ id }', computed: true } },
            },
            Item: {
              selectionSet: '{ id }',
              fieldName: 'itemById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'shelfContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { shelfContext: ['Shelf'] },
    });
    const document = parse(`{
      shelves {
        currency
        book { title }
        magazine { issue }
        item { label }
      }
      moreShelves {
        currency
        book { title }
        magazine { issue }
        item { label }
      }
    }`);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());

    const nodes: any[] = [];
    const walk = (n: any) => {
      if (n?.kind === 'Fetch' || n?.kind === 'BatchFetch') {
        nodes.push(n);
      }
      for (const c of n?.nodes ?? []) walk(c);
      if (n?.continue) walk(n.continue);
    };
    walk(planTree(plan));
    expect(nodes.length).toBeGreaterThan(0);
    for (const h of nodes) {
      expect(typeof h.id).toBe('string');
      expect(h.id.length).toBeGreaterThan(0);
    }

    // Require a real ordinary BatchFetch (Book+Magazine) beside contextual Item —
    // not a flat Parallel coincidence of unrelated root Fetches.
    const ordinary = nodes.find(
      (h: any) =>
        h.kind === 'BatchFetch' &&
        h.aliases?.some((a: any) => a.entityTypeName === 'Book') &&
        h.aliases?.some((a: any) => a.entityTypeName === 'Magazine'),
    );
    const contextual = nodes.find(
      (h: any) => h.kind === 'Fetch' && h.entityTypeName === 'Item' && h.contextArguments?.length,
    );
    expect(ordinary).toBeDefined();
    expect(contextual).toBeDefined();
    const bookAlias = ordinary.aliases.find((a: any) => a.entityTypeName === 'Book');
    const magazineAlias = ordinary.aliases.find((a: any) => a.entityTypeName === 'Magazine');
    expect(bookAlias).toBeDefined();
    expect(magazineAlias).toBeDefined();
    const bookPaths = (bookAlias.flattenPaths ?? []) as string[][];
    expect(bookPaths.some((p: string[]) => p[0] === 'shelves')).toBe(true);
    expect(bookPaths.some((p: string[]) => p[0] === 'moreShelves')).toBe(true);
    expect(ordinary.dependsOn?.length).toBeGreaterThan(0);
    expect(contextual.dependsOn?.length).toBeGreaterThan(0);
    const contextualIds = new Set(contextual.completesIds ?? [contextual.id]);
    for (const id of ordinary.completesIds ?? [ordinary.id]) {
      expect(contextualIds.has(id)).toBe(false);
    }
    const aliasIdUnion = new Set(ordinary.aliases.flatMap((a: any) => a.completesIds ?? []));
    // When aliases carry completesIds, they must cover the node-level union.
    if (aliasIdUnion.size) {
      for (const id of ordinary.completesIds ?? []) {
        expect(aliasIdUnion.has(id)).toBe(true);
      }
    }

    const result = (await getBackboneExecutorBySchema(schema)({ document })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect((result.data as any).shelves[0].item.label).toBe('label:USD');
    expect((result.data as any).moreShelves[0].item.label).toBe('label:EUR');
  });

  it('combines repeated wrapper selections during context path walks', async () => {
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          currency: String
          wrapper: Wrapper
        }
        type Wrapper {
          id: ID!
          transactions: [Transaction]
        }
        type Transaction {
          id: ID!
          amount(code: String): Int
        }
        type Query {
          users: [User]
          transactionById(id: ID!): Transaction
        }
      `,
      resolvers: {
        Query: {
          users: () => [
            {
              id: 'u1',
              currency: 'USD',
              wrapper: { id: 'w1', transactions: [{ id: 't1' }] },
            },
          ],
          transactionById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        Transaction: {
          amount: (_: unknown, { code }: { code?: string }) => (code === 'USD' ? 100 : 0),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Transaction: {
              selectionSet: '{ id }',
              fieldName: 'transactionById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                amount: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'userContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    // Two wrapper selections: first has id only, second has transactions.
    // Path walk must combine them so amount still plans under User.currency.
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        users {
          currency
          wrapper { id }
          wrapper { transactions { amount } }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      users: [
        {
          currency: 'USD',
          wrapper: { id: 'w1', transactions: [{ amount: 100 }] },
        },
      ],
    });
  });

  it('client __mesh_ctx_currency alias does not satisfy a natural-key bridge', async () => {
    const schema = createGateway();
    const doc = parse(/* GraphQL */ `
      {
        users {
          __mesh_ctx_currency: currency
          transactions {
            amount
          }
        }
      }
    `);
    const op = doc.definitions[0] as any;
    const stitchingInfo = schema.extensions?.stitchingInfo as any;
    const injected = injectContextBridgesIntoSelections(
      schema,
      stitchingInfo,
      'Query',
      op.selectionSet.selections,
    );
    const users = injected.find(
      (s: any) => s.kind === Kind.FIELD && s.name.value === 'users',
    ) as any;
    const underUsers = (users?.selectionSet?.selections ?? []) as any[];
    // Natural-key bridge must be an unaliased `currency` field — the client
    // `__mesh_ctx_currency: currency` alone must not satisfy the check.
    expect(
      underUsers.some(
        (s: any) => s.kind === Kind.FIELD && s.name.value === 'currency' && s.alias == null,
      ),
    ).toBe(true);
    expect(
      underUsers.some(
        (s: any) =>
          s.kind === Kind.FIELD &&
          s.alias?.value === '__mesh_ctx_currency' &&
          s.name.value === 'currency',
      ),
    ).toBe(true);
  });

  it('list-merge root failure reports only parents with a submitted key', async () => {
    const { makeExecutableSchema } = await import('@graphql-tools/schema');
    const { stitchSchemas } = await import('@graphql-tools/stitch');
    const { GraphQLError } = await import('graphql');
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          currency: String
          transactions: [Transaction]
        }
        type Transaction {
          id: ID!
          amount(code: String): Int
        }
        type Query {
          users: [User]
          transactionsByIds(ids: [ID!]!): [Transaction]
        }
      `,
      resolvers: {
        Query: {
          users: () => [
            { id: 'u1', currency: 'USD', transactions: [{ id: 't1' }] },
            { id: 'u2', currency: 'EUR', transactions: [null] },
          ],
          transactionsByIds: () => {
            throw new GraphQLError('batch failed', { path: ['transactionsByIds'] });
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Transaction: {
              selectionSet: '{ id }',
              fieldName: 'transactionsByIds',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ ids }),
              valuesFromResults: (results: readonly any[], keys: readonly string[]) =>
                keys.map(k => results.find((r: any) => r?.id === k) ?? null),
              fields: {
                amount: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'userContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { userContext: ['User'] },
    });
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        users {
          currency
          transactions { amount }
        }
      }`),
    })) as ExecutionResult;
    const paths = (result.errors ?? []).map(e => e.path);
    // Only the parent that submitted a key (u1/t1) gets the list-root error.
    expect(paths).toContainEqual(['users', 0, 'transactions', 0, 'amount']);
    expect(paths.some(p => Array.isArray(p) && p[1] === 1)).toBe(false);
  });
});
