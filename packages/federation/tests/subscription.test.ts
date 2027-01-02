import { parse } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { type ExecutionResult } from '@graphql-tools/utils';
import { createPubSub } from '@graphql-yoga/subscription';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import {
  assertAsyncIterable,
  assertSingleExecutionValue,
  composeLocalSchemasWithApollo,
  createPartGateway,
} from './helpers';

describe('Subscriptions in Federation', () => {
  it('works', async () => {
    const pubsub = createPubSub<{
      'comment:added': [postId: string, comment: (typeof comments)[0]];
    }>();
    const posts = [
      { id: '1', title: 'Post 1' },
      { id: '2', title: 'Post 2' },
    ];

    const comments = [{ id: '1', content: 'Comment 1', postId: '1' }];
    const postsSchema = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            posts: [Post]
            post(id: ID!): Post
          }

          type Post @key(fields: "id") {
            id: ID!
            title: String!
          }
        `),
        resolvers: {
          Query: {
            posts: () => posts,
            post: (_, { id }) => posts.find(post => post.id === id),
          },
          Post: {
            __resolveReference: post => posts.find(({ id }) => id === post.id),
          },
        },
      },
    ]);
    const commentsSchema = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Comment @key(fields: "id") {
            id: ID!
            content: String!
            post: Post
          }

          extend type Post @key(fields: "id") {
            id: ID!
            comments: [Comment]
          }

          type Mutation {
            addComment(postId: ID!, content: String!): Comment
          }

          type Subscription {
            commentAdded(postId: ID!): Comment
          }
        `),
        resolvers: {
          Comment: {
            post: comment => posts.find(post => post.id === comment.postId),
          },
          Post: {
            __resolveReference: post => posts.find(({ id }) => id === post.id),
            comments: post => comments.filter(comment => comment.postId === post.id),
          },
          Mutation: {
            addComment: (_, { postId, content }) => {
              const comment = {
                id: String(comments.length + 1),
                content,
                postId,
              };
              comments.push(comment);
              pubsub.publish('comment:added', postId, comment);
              return comment;
            },
          },
          Subscription: {
            commentAdded: {
              subscribe: (_, { postId }) => pubsub.subscribe('comment:added', postId),
              resolve: payload => payload,
            },
          },
        },
      },
    ]);
    const supergraphSdl = await composeLocalSchemasWithApollo([
      {
        name: 'posts',
        schema: postsSchema,
      },
      {
        name: 'comments',
        schema: commentsSchema,
      },
    ]);
    const schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        let executor;
        if (subschemaConfig.name.toLowerCase() === 'posts') {
          executor = createDefaultExecutor(postsSchema);
        } else if (subschemaConfig.name.toLowerCase() === 'comments') {
          executor = createDefaultExecutor(commentsSchema);
        } else {
          throw new Error(`Unknown subgraph: ${subschemaConfig.name}`);
        }
        subschemaConfig.executor = executor;
      },
    });
    const asyncIterable = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        subscription {
          commentAdded(postId: "1") {
            id
            content
            post {
              id
              title
            }
          }
        }
      `),
    });
    assertAsyncIterable(asyncIterable);
    const asyncIterator = asyncIterable[Symbol.asyncIterator]();
    try {
      const commentAddedPayload$ = asyncIterator.next();
      const mutationResult = await normalizedExecutor({
        schema,
        document: parse(/* GraphQL */ `
          mutation {
            addComment(postId: "1", content: "New comment") {
              id
              content
              post {
                id
                title
              }
            }
          }
        `),
      });
      assertSingleExecutionValue(mutationResult);
      expect(mutationResult.errors).toBeUndefined();
      const expectedComment = {
        id: '2',
        content: 'New comment',
        post: posts.find(post => post.id === '1'),
      };
      expect(mutationResult.data?.['addComment']).toEqual(expectedComment);
      const commentAddedPayload = await commentAddedPayload$;
      expect(commentAddedPayload?.value?.errors).toBeUndefined();
      expect(commentAddedPayload?.value?.data?.commentAdded).toEqual(expectedComment);
    } finally {
      await asyncIterator.return?.();
    }
  });

  it.each([
    'subscription { commentAdded(postId: "1") { id ... @defer { post { title } } } }',
    'subscription { commentAdded(postId: "1") { ... @defer { post { title } } } }',
  ])('loads a deferred field of another subgraph: %s', async query => {
    const comments = [{ id: '2', content: 'New comment', postId: '1' }];
    const pubsub = createPubSub<{
      'comment:added': [postId: string, comment: (typeof comments)[0]];
    }>();
    const posts = [{ id: '1', title: 'Post 1' }];
    const postsSchema = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Query {
            post(id: ID!): Post
          }
          type Post @key(fields: "id") {
            id: ID!
            title: String!
          }
        `),
        resolvers: {
          Query: { post: (_, { id }) => posts.find(post => post.id === id) },
          Post: { __resolveReference: post => posts.find(({ id }) => id === post.id) },
        },
      },
    ]);
    const commentsSchema = buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          type Comment @key(fields: "id") {
            id: ID!
            content: String!
            post: Post
          }
          extend type Post @key(fields: "id") {
            id: ID!
          }
          type Query {
            _unused: Boolean
          }
          type Subscription {
            commentAdded(postId: ID!): Comment
          }
        `),
        resolvers: {
          Comment: {
            __resolveReference: comment => comments.find(({ id }) => id === comment.id),
            post: comment => ({ id: comment.postId }),
          },
          Subscription: {
            commentAdded: {
              subscribe: (_, { postId }) => pubsub.subscribe('comment:added', postId),
              resolve: payload => payload,
            },
          },
        },
      },
    ]);
    const supergraphSdl = await composeLocalSchemasWithApollo([
      { name: 'posts', schema: postsSchema },
      { name: 'comments', schema: commentsSchema },
    ]);
    const schema = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        subschemaConfig.executor = createDefaultExecutor(
          subschemaConfig.name.toLowerCase() === 'posts' ? postsSchema : commentsSchema,
        );
      },
    });
    const result = await normalizedExecutor({ schema, document: parse(query) });
    assertAsyncIterable(result);
    const iterator = result[Symbol.asyncIterator]();
    try {
      const pending = iterator.next();
      pubsub.publish('comment:added', '1', comments[0]!);
      const first = await pending;
      expect(first.value?.errors).toBeUndefined();
      expect(first.value?.hasNext).toBe(true);
      let commentAdded = { ...(first.value?.data?.commentAdded as object) };
      for (;;) {
        const next = await iterator.next();
        if (next.done) {
          break;
        }
        const value = next.value as ExecutionResult;
        expect(value.errors).toBeUndefined();
        for (const incremental of value.incremental ?? []) {
          expect(incremental.errors).toBeUndefined();
          if (incremental.data) {
            expect(incremental.path).toEqual(['commentAdded']);
            commentAdded = { ...commentAdded, ...incremental.data };
          }
        }
        if (!value.hasNext) {
          break;
        }
      }
      expect(commentAdded).toEqual(
        query.includes('id ...')
          ? { id: '2', post: { title: 'Post 1' } }
          : { post: { title: 'Post 1' } },
      );
    } finally {
      await iterator.return?.();
    }
  });
});

describe('Subscriptions with aliases that take the name of a field Mesh needs', () => {
  let gateway: Awaited<ReturnType<typeof createPartGateway>>;
  beforeAll(async () => {
    gateway = await createPartGateway();
  });
  beforeEach(() => {
    gateway.requests.length = 0;
  });

  async function eventsOf(query: string): Promise<ExecutionResult[]> {
    const result = await normalizedExecutor({
      schema: gateway.schema,
      document: parse(query),
      contextValue: {},
    });
    assertAsyncIterable(result);
    const events: ExecutionResult[] = [];
    for await (const event of result) {
      events.push(event as ExecutionResult);
    }
    return events;
  }

  it.each([
    [
      'a key, from the subgraph that sends the event',
      '{ num: label name }',
      { num: 'Label p1', name: 'Name p1 d1' },
      { num: 'Label p2', name: 'Name p2 d2' },
    ],
    ['a key, from another subgraph', '{ num: name }', { num: 'Name p1 d1' }, { num: 'Name p2 d2' }],
    [
      'an object in a composite key',
      '{ depot: label name }',
      { depot: 'Label p1', name: 'Name p1 d1' },
      { depot: 'Label p2', name: 'Name p2 d2' },
    ],
    [
      'a nested key field',
      '{ depot { code: city } name }',
      { depot: { code: 'City d1' }, name: 'Name p1 d1' },
      { depot: { code: 'City d2' }, name: 'Name p2 d2' },
    ],
    [
      'a @requires field',
      '{ weight: label cost }',
      { weight: 'Label p1', cost: 'Cost p1 10' },
      { weight: 'Label p2', cost: 'Cost p2 20' },
    ],
    [
      '__typename',
      '{ __typename: label name }',
      { __typename: 'Label p1', name: 'Name p1 d1' },
      { __typename: 'Label p2', name: 'Name p2 d2' },
    ],
    [
      'a key, with __typename',
      '{ num: __typename name }',
      { num: 'Part', name: 'Name p1 d1' },
      { num: 'Part', name: 'Name p2 d2' },
    ],
    [
      'a key in a named fragment',
      '{ ...P } } fragment P on Part { num: label name key: num',
      { num: 'Label p1', name: 'Name p1 d1', key: 'p1' },
      { num: 'Label p2', name: 'Name p2 d2', key: 'p2' },
    ],
  ])('returns the client field for %s', async (_, selection, first, second) => {
    expect(await eventsOf(`subscription { partTouched ${selection} }`)).toEqual([
      { data: { partTouched: first } },
      { data: { partTouched: second } },
    ]);
  });

  it('returns the client field for entities in a list', async () => {
    expect(await eventsOf('subscription { partsTouched { num: label name } }')).toEqual([
      {
        data: {
          partsTouched: [
            { num: 'Label p1', name: 'Name p1 d1' },
            { num: 'Label p2', name: 'Name p2 d2' },
          ],
        },
      },
    ]);
  });

  it.each(['retired', 'recalled'])(
    'reports an error of %s under the name the client used',
    async field => {
      const events = await eventsOf(`subscription { partTouched { num: ${field} name } }`);
      expect(events.map(({ data }) => data)).toEqual([
        { partTouched: { num: null, name: 'Name p1 d1' } },
        { partTouched: { num: null, name: 'Name p2 d2' } },
      ]);
      for (const { errors } of events) {
        expect(errors).toHaveLength(1);
        expect(errors![0]!.path).toEqual(['partTouched', 'num']);
      }
    },
  );

  const nameRequests = Array(2).fill(
    'catalog: query($representations:[_Any!]!){_entities(representations:$representations){__typename ...on Part{name}}}',
  );

  it('changes the subgraph requests only for an alias that takes such a name', async () => {
    await eventsOf('subscription { partTouched { label: num text: label name } }');
    const requests = gateway.requests.splice(0);
    expect(requests).toEqual([
      'store: subscription{partTouched{__typename label:num text:label num depot{code}}}',
      ...nameRequests,
    ]);
    await eventsOf('subscription { partTouched { num: label name } }');
    expect(gateway.requests).toEqual([
      'store: subscription{partTouched{__typename __stitch_alias_num:label num depot{code}}}',
      ...nameRequests,
    ]);
  });
});
