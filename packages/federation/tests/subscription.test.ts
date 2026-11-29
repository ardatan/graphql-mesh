import { parse } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { createPubSub } from '@graphql-yoga/subscription';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import {
  assertAsyncIterable,
  assertSingleExecutionValue,
  composeLocalSchemasWithApollo,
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
});
