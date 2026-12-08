import { parse, print, type DocumentNode, type GraphQLNamedOutputType } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '@graphql-tools/stitch';
import { prepareGatewayDocument } from '../src/prepareGatewayDocument';
import '@internal/testing/to-be-similar-gql-doc';
import { type DelegationContext } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { type Executor } from '@graphql-tools/utils';
import { createDefaultExecutor } from '../src/delegateToSchema';

describe('prepareGatewayDocument', () => {
  const posts = [
    { id: '1', title: 'The Post1', user: { id: '1' } },
    { id: '2', title: 'The Post2', user: { id: '2' } },
  ];
  const users = [
    { id: '1', name: 'The User1', posts: [posts[0]] },
    { id: '2', name: 'The User2', posts: [posts[1]] },
  ];
  const userSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type User {
        id: ID!
        name: String!
      }
      type Query {
        userById(id: ID!): User
      }
    `,
    resolvers: {
      Query: {
        userById: (_root, { id }) => {
          const foundUser = users.find(user => user.id === id);
          if (!foundUser) {
            return null;
          }
          return {
            id: foundUser.id,
            name: foundUser.name,
          };
        },
      },
    },
  });
  const postSchema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Post {
        id: ID!
        title: String!
        user: User
      }
      type User {
        id: ID!
        posts: [Post]
      }
      type Query {
        postById(id: ID!): Post
        userByIdWithPosts(id: ID!): User
      }
    `,
    resolvers: {
      Query: {
        postById: (_root, { id }) => posts.find(post => post.id === id),
        userByIdWithPosts: (_root, { id }) => {
          const foundUser = users.find(user => user.id === id);
          if (!foundUser) {
            return null;
          }
          return {
            id: foundUser.id,
            posts: foundUser.posts,
          };
        },
      },
    },
  });
  const gatewaySchema = stitchSchemas({
    subschemas: [
      {
        schema: userSchema,
        merge: {
          User: {
            selectionSet: '{ id }',
            fieldName: 'userById',
            args: ({ id }: (typeof users)[0]) => ({ id }),
          },
        },
      },
      {
        schema: postSchema,
        merge: {
          User: {
            selectionSet: '{ id }',
            fieldName: 'userByIdWithPosts',
            args: ({ id }: (typeof users)[0]) => ({ id }),
          },
        },
      },
    ],
  });
  it('adds required selection sets if it is a merged field', () => {
    const posts = [
      { id: '1', title: 'The Post1', user: { id: '1' } },
      { id: '2', title: 'The Post2', user: { id: '2' } },
    ];
    const users = [
      { id: '1', name: 'The User1', posts: [posts[0]] },
      { id: '2', name: 'The User2', posts: [posts[1]] },
    ];
    const userSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          name: String!
        }
        type Query {
          userById(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          userById: (_root, { id }) => {
            const foundUser = users.find(user => user.id === id);
            if (!foundUser) {
              return null;
            }
            return {
              id: foundUser.id,
              name: foundUser.name,
            };
          },
        },
      },
    });
    const postSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Post {
          id: ID!
          title: String!
          user: User
        }
        type User {
          id: ID!
          posts: [Post]
        }
        type Query {
          postById(id: ID!): Post
          userByIdWithPosts(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          postById: (_root, { id }) => posts.find(post => post.id === id),
          userByIdWithPosts: (_root, { id }) => {
            const foundUser = users.find(user => user.id === id);
            if (!foundUser) {
              return null;
            }
            return {
              id: foundUser.id,
              posts: foundUser.posts,
            };
          },
        },
      },
    });
    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema: userSchema,
          merge: {
            User: {
              selectionSet: '{ id }',
              fieldName: 'userById',
              args: ({ id }: (typeof users)[0]) => ({ id }),
            },
          },
        },
        {
          schema: postSchema,
          merge: {
            User: {
              selectionSet: '{ id }',
              fieldName: 'userByIdWithPosts',
              args: ({ id }: (typeof users)[0]) => ({ id }),
            },
          },
        },
      ],
    });
    const originalDocument = parse(/* GraphQL */ `
      query {
        userByIdWithPosts(id: "1") {
          name
          posts {
            id
            title
          }
        }
      }
    `);
    const delegationContext = {
      subschema: postSchema,
      targetSchema: gatewaySchema,
      operation: 'query' as any,
      transformedSchema: postSchema,
      info: {
        fieldName: 'userByIdWithPosts',
        fieldNodes: [],
        returnType: gatewaySchema.getType('User')! as GraphQLNamedOutputType,
        parentType: gatewaySchema.getQueryType()!,
        schema: gatewaySchema,
        fragments: {},
        variableValues: {},
      } as any,
    } as DelegationContext;
    const preparedDocument = prepareGatewayDocument(originalDocument, delegationContext);
    expect(print(preparedDocument)).toBeSimilarGqlDoc(/* GraphQL */ `
      query {
        userByIdWithPosts(id: "1") {
          name
          __typename
          id
          posts {
            id
            title
          }
        }
      }
    `);
  });
  it('does not add required selection sets if it is not a merged field', () => {
    const originalDocument = parse(/* GraphQL */ `
      query {
        userByIdWithPosts(id: "1") {
          posts {
            id
            title
          }
        }
      }
    `);
    const delegationContext = {
      subschema: postSchema,
      targetSchema: gatewaySchema,
      operation: 'query' as any,
      transformedSchema: postSchema,
      info: {
        fieldName: 'userByIdWithPosts',
        fieldNodes: [],
        returnType: gatewaySchema.getType('User')! as GraphQLNamedOutputType,
        parentType: gatewaySchema.getQueryType()!,
        schema: gatewaySchema,
        fragments: {},
        variableValues: {},
      } as any,
    } as DelegationContext;
    const preparedDocument = prepareGatewayDocument(originalDocument, delegationContext);
    expect(print(preparedDocument)).toBeSimilarGqlDoc(/* GraphQL */ `
      query {
        userByIdWithPosts(id: "1") {
          posts {
            id
            title
          }
        }
      }
    `);
  });
  it('handles distributed abstract types', async () => {
    const ovens = [
      {
        __typename: 'Oven',
        id: 'oven1',
        warranty: 1,
      },
      {
        __typename: 'Oven',
        id: 'oven2',
        warranty: 2,
      },
    ];
    const toasters = [
      {
        __typename: 'Toaster',
        id: 'toaster1',
        warranty: 3,
      },
      {
        __typename: 'Toaster',
        id: 'toaster2',
        warranty: 4,
      },
    ];

    const products = [...ovens, ...toasters];

    const schemaA = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar KeyA

        type Query {
          products: [Product]
          node(id: ID!): Node
          nodes: [Node]
          toasters: [Toaster]
          entitiesA(keys: [KeyA]): [EntityA]
        }

        union EntityA = Oven | Toaster

        union Product = Oven | Toaster

        interface Node {
          id: ID!
        }

        type Oven {
          id: ID!
        }

        type Toaster implements Node {
          id: ID!
          warranty: Int
        }
      `,
      resolvers: {
        Query: {
          products() {
            return products.map(product => {
              if (product.__typename === 'Oven') {
                return {
                  __typename: 'Oven',
                  id: product.id,
                };
              } else {
                return {
                  __typename: 'Toaster',
                  id: product.id,
                  warranty: product.warranty,
                };
              }
            });
          },
          node(_: never, { id }: { id: string }) {
            const product = products.find(p => p.id === id);

            if (product?.__typename === 'Oven') {
              return {
                __typename: 'Oven',
                id: product.id,
              };
            } else if (product?.__typename === 'Toaster') {
              return {
                __typename: 'Toaster',
                id: product.id,
                warranty: product.warranty,
              };
            }

            return null;
          },
          toasters() {
            return products
              .filter(product => product.__typename === 'Toaster')
              .map(toaster => ({
                __typename: 'Toaster',
                id: toaster.id,
                warranty: toaster.warranty,
              }));
          },
          nodes() {
            return products
              .filter(product => product.__typename === 'Toaster')
              .map(toaster => ({
                __typename: 'Toaster',
                id: toaster.id,
                warranty: toaster.warranty,
              }));
          },
          entitiesA(_: never, { keys }: { keys: any[] }) {
            return keys.map(key => {
              if (key.__typename === 'Oven') {
                const oven = products.find(p => p.id === key.id);

                if (oven?.__typename === 'Oven') {
                  return {
                    __typename: 'Oven',
                    id: oven.id,
                  };
                }
              }
              if (key.__typename === 'Toaster') {
                const toaster = products.find(p => p.id === key.id);

                if (toaster?.__typename === 'Toaster') {
                  return {
                    __typename: 'Toaster',
                    id: toaster.id,
                    warranty: toaster.warranty,
                  };
                }
              }

              return null;
            });
          },
        },
        Oven: {
          warranty() {
            throw new Error('Never');
          },
        },
      },
      resolverValidationOptions: {
        requireResolversToMatchSchema: 'ignore',
      },
    });

    const schemaB = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar KeyB
        type Query {
          entitiesB(keys: [KeyB]): [EntityB]
        }

        union EntityB = Oven

        interface Node {
          id: ID!
        }

        type Oven implements Node {
          id: ID!
          warranty: Int
        }
      `,
      resolvers: {
        Query: {
          entitiesB(_: never, { keys }: { keys: any[] }) {
            return keys.map(key => {
              if (key.__typename === 'Oven') {
                const oven = products.find(p => p.id === key.id);

                if (oven?.__typename === 'Oven') {
                  return {
                    __typename: 'Oven',
                    id: oven.id,
                    warranty: 1,
                  };
                }
              }

              return null;
            });
          },
        },
      },
    });

    const executorA = jest.fn(createDefaultExecutor(schemaA));
    const executorB = jest.fn(createDefaultExecutor(schemaB));

    const gatewaySchema = stitchSchemas({
      subschemas: [
        {
          schema: schemaA,
          executor: executorA as Executor,
          merge: {
            Oven: {
              selectionSet: '{ id }',
              fieldName: 'entitiesA',
              key: ({ id }: { id: string }) => ({ id, __typename: 'Oven' }),
              argsFromKeys: keys => ({ keys }),
            },
            Toaster: {
              selectionSet: '{ id }',
              fieldName: 'entitiesA',
              key: ({ id }: { id: string }) => ({ id, __typename: 'Toaster' }),
              argsFromKeys: keys => ({ keys }),
            },
          },
        },
        {
          schema: schemaB,
          executor: executorB as Executor,
          merge: {
            Oven: {
              selectionSet: '{ id }',
              fieldName: 'entitiesB',
              key: ({ id }: { id: string }) => ({ id, __typename: 'Oven' }),
              argsFromKeys: keys => ({ keys }),
            },
          },
        },
      ],
    });

    const result = await normalizedExecutor({
      document: parse(/* GraphQL */ `
        query {
          products {
            ... on Node {
              id
            }
          }
        }
      `),
      schema: gatewaySchema,
    });

    expect(result).toEqual({
      data: {
        products: [
          {
            id: 'oven1',
          },
          {
            id: 'oven2',
          },
          {
            id: 'toaster1',
          },
          {
            id: 'toaster2',
          },
        ],
      },
    });

    expect(executorA).toHaveBeenCalledTimes(1);
    expect(executorB).toHaveBeenCalledTimes(0);

    const document = executorA.mock.calls[0]?.[0].document as DocumentNode;
    expect(print(document)).toBeSimilarGqlDoc(/* GraphQL */ `
      query {
        products {
          __typename
          ... on Oven {
            id
          }
          ... on Node {
            id
          }
        }
      }
    `);
  });
  // `totalOrdersPrices` needs `userOrders` which needs `lastName` when `totalOrdersPrices` is asked by `Query.user`
  it('adds dependencies nestedly', async () => {
    const schema1 = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          firstName: String!
          lastName: String!
          address: String
        }

        type Query {
          user: User
        }
      `,
      resolvers: {
        Query: {
          user: () => {
            return {
              id: 1,
              firstName: 'Jake',
              lastName: 'Dawkins',
              address: 'everywhere',
            };
          },
        },
      },
    });
    const schema2 = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type UserOrder {
          id: ID!
        }

        type User {
          id: ID!
          totalOrdersPrices: Int
          aggregatedOrdersByStatus: Int
        }

        type Query {
          userWithOrderDetails(userId: ID!, userOrderIds: [ID]): User
        }
      `,
      resolvers: {
        Query: {
          userWithOrderDetails: (_root, { userId, userOrderIds }) => {
            return {
              id: userId,
              userOrders: userOrderIds?.map((userOrderId: string) => ({
                id: userOrderId,
              })),
            };
          },
        },
        User: {
          totalOrdersPrices(user) {
            if (user.userOrders instanceof Error) {
              return user.userOrders;
            }
            if (!user.userOrders) {
              throw new Error('UserOrders is required');
            }
            return 0;
          },
          aggregatedOrdersByStatus(user) {
            if (user.userOrders instanceof Error) {
              return user.userOrders;
            }
            if (!user.userOrders) {
              throw new Error('UserOrders is required');
            }
            return 1;
          },
        },
      },
    });
    const schema3 = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          userOrders: [UserOrder!]
        }

        type UserOrder {
          id: ID!
        }

        type Query {
          userWithOrders(id: ID!, lastName: String): User
        }
      `,
      resolvers: {
        Query: {
          userWithOrders: (_root, { id, lastName }) => {
            return {
              id,
              lastName,
            };
          },
        },
        User: {
          userOrders(user) {
            if (!user.lastName) {
              throw new Error('LastName is required');
            }
            return [
              {
                id: `${user.lastName}1`,
              },
            ];
          },
        },
      },
    });
    const stitchedSchema = stitchSchemas({
      subschemas: [
        {
          schema: schema1,
        },
        {
          schema: schema2,
          merge: {
            User: {
              selectionSet: '{ id }',
              fieldName: 'userWithOrderDetails',
              args: ({ id, userOrders }: { id: string; userOrders: any[] }) => ({
                userId: id,
                userOrderIds: userOrders?.map?.(({ id }: { id: string }) => id),
              }),
              fields: {
                totalOrdersPrices: {
                  selectionSet: '{ userOrders { id } }',
                  computed: true,
                },
                aggregatedOrdersByStatus: {
                  selectionSet: '{ userOrders { id } }',
                  computed: true,
                },
              },
            },
          },
        },
        {
          schema: schema3,
          merge: {
            User: {
              selectionSet: '{ id }',
              fieldName: 'userWithOrders',
              args: ({ id, lastName }: { id: string; lastName: string }) => ({
                id,
                lastName,
              }),
              fields: {
                userOrders: {
                  selectionSet: '{ lastName }',
                  computed: true,
                },
              },
            },
          },
        },
      ],
    });
    const res = await normalizedExecutor({
      schema: stitchedSchema,
      document: parse(/* GraphQL */ `
        query User {
          user {
            aggregatedOrdersByStatus
            totalOrdersPrices
          }
        }
      `),
    });
    expect(res).toEqual({
      data: {
        user: {
          aggregatedOrdersByStatus: 1,
          totalOrdersPrices: 0,
        },
      },
    });
  });

  // https://github.com/ardatan/graphql-mesh/issues/9902
  // Directives apply per selection (CollectFields). An unconditional sibling must
  // not be dropped just because a conditional copy of the same field was already added.
  describe('skip/include sibling selections (#9902)', () => {
    const sdl = /* GraphQL */ `
      type O1 {
        f0: String
        other: String
      }
      type Query {
        q0: O1
      }
    `;

    function delegationContextFor(schema: ReturnType<typeof makeExecutableSchema>) {
      return {
        subschema: schema,
        targetSchema: schema,
        operation: 'query' as const,
        transformedSchema: schema,
        returnType: schema.getQueryType()!,
        info: {
          fieldName: 'q0',
          fieldNodes: [],
          returnType: schema.getType('O1')! as GraphQLNamedOutputType,
          parentType: schema.getQueryType()!,
          schema,
          fragments: {},
          variableValues: {},
        } as any,
      } as DelegationContext;
    }

    it('keeps unconditional f0 when a @skip sibling was selected first', () => {
      const schema = makeExecutableSchema({ typeDefs: sdl });
      const prepared = prepareGatewayDocument(
        parse('{ q0 { f0 @skip(if: true) f0 } }'),
        delegationContextFor(schema),
      );
      expect(print(prepared)).toBeSimilarGqlDoc(/* GraphQL */ `
        {
          q0 {
            f0 @skip(if: true)
            f0
          }
        }
      `);
    });

    it('keeps unconditional f0 across duplicate root fields with @include(if: false)', () => {
      const schema = makeExecutableSchema({ typeDefs: sdl });
      const prepared = prepareGatewayDocument(
        parse('{ q0 { f0 @include(if: false) other } q0 { f0 } }'),
        delegationContextFor(schema),
      );
      expect(print(prepared)).toBeSimilarGqlDoc(/* GraphQL */ `
        {
          q0 {
            f0 @include(if: false)
            other
          }
          q0 {
            f0
          }
        }
      `);
    });

    it('keeps unconditional f0 when @skip uses a variable', () => {
      const schema = makeExecutableSchema({ typeDefs: sdl });
      const prepared = prepareGatewayDocument(
        parse('query ($s: Boolean!) { q0 { f0 @skip(if: $s) f0 } }'),
        delegationContextFor(schema),
      );
      expect(print(prepared)).toBeSimilarGqlDoc(/* GraphQL */ `
        query ($s: Boolean!) {
          q0 {
            f0 @skip(if: $s)
            f0
          }
        }
      `);
    });
  });
});
