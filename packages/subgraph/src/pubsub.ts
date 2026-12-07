import { defaultFieldResolver, type GraphQLFieldConfig, type GraphQLSchema } from 'graphql';
import type { PubSub } from '@graphql-hive/pubsub';
import {
  applySelection,
  toPubSubTopicKey,
  type PubSubDirectiveArgs,
} from '@graphql-mesh/json-selection';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import { getResolverForPubSubOperation } from '@graphql-mesh/utils';
import { getDirectiveExtensions, MapperKind, mapSchema } from '@graphql-tools/utils';
import { handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';

const processEnv =
  typeof process !== 'undefined'
    ? (process.env as Record<string, string | undefined>)
    : ({} as Record<string, string | undefined>);

/** Operation-only legacy args still read by `getResolverForPubSubOperation`. */
type PubSubFieldDirectiveArgs = PubSubDirectiveArgs & {
  filterBy?: string;
  result?: string;
};

/**
 * Wire Mesh `@pubsubOperation` / `@pubsubPublish` when a `pubsub` instance is
 * provided. When `pubsub` is absent, returns the schema unchanged (clear
 * no-op — those directives do not install subscribe/publish side effects).
 */
export function wirePubSubDirectives(
  schema: GraphQLSchema,
  pubsub: PubSub | undefined,
): GraphQLSchema {
  if (!pubsub) {
    return schema;
  }

  const hasOperation = schema.getDirective('pubsubOperation') != null;
  const hasPublish = schema.getDirective('pubsubPublish') != null;
  if (!hasOperation && !hasPublish) {
    // Still scan field extensions — directives may be imported without a local def
    // after `@link` / compose. Cheap presence check via one mapSchema pass below.
  }

  return mapSchema(schema, {
    [MapperKind.ROOT_FIELD](fieldConfig, _fieldName, _typeName, mappedSchema) {
      return wireFieldPubSub(fieldConfig, mappedSchema, pubsub);
    },
    [MapperKind.OBJECT_FIELD](fieldConfig, _fieldName, _typeName, mappedSchema) {
      return wireFieldPubSub(fieldConfig, mappedSchema, pubsub);
    },
  });
}

function wireFieldPubSub(
  fieldConfig: GraphQLFieldConfig<any, any>,
  schema: GraphQLSchema,
  pubsub: PubSub,
): GraphQLFieldConfig<any, any> {
  const dirs = getDirectiveExtensions<{
    pubsubOperation: PubSubFieldDirectiveArgs;
    pubsubPublish: PubSubDirectiveArgs;
  }>(fieldConfig, schema);

  let next = fieldConfig;

  if (dirs.pubsubOperation?.length) {
    // Last wins when repeatable; matches fusion runtime Object.assign loop.
    let subscribe: ReturnType<typeof getResolverForPubSubOperation>['subscribe'] | undefined;
    let resolve: ReturnType<typeof getResolverForPubSubOperation>['resolve'] | undefined;
    for (const args of dirs.pubsubOperation) {
      const resolver = getResolverForPubSubOperation({
        pubsubTopic: args.pubsubTopic,
        filterBy: args.filterBy,
        result: args.result,
        selection: args.selection,
        pubsub,
      });
      subscribe = resolver.subscribe;
      resolve = resolver.resolve;
    }
    next = {
      ...next,
      subscribe,
      resolve: resolve || next.resolve,
    };
  }

  if (dirs.pubsubPublish?.length) {
    const originalResolve = next.resolve || defaultFieldResolver;
    const publishArgs = dirs.pubsubPublish;
    next = {
      ...next,
      resolve(root, args, context, info) {
        return handleMaybePromise(
          () => originalResolve(root, args, context, info),
          payload => {
            const jobs: Promise<void>[] = [];
            const resolverData = {
              root,
              args,
              context,
              info,
              env: processEnv,
            };
            for (const pub of publishArgs) {
              const topic = toPubSubTopicKey(
                stringInterpolator.parse(pub.pubsubTopic, resolverData),
              );
              const published = pub.selection
                ? applySelection(pub.selection, payload, {
                    vars: {
                      args: args ?? {},
                      thisValue: payload,
                      env: processEnv,
                      context,
                    },
                  })
                : payload;
              const job = pubsub.publish(topic, published);
              if (isPromise(job)) {
                jobs.push(job);
              }
            }
            if (jobs.length) {
              return Promise.all(jobs).then(() => payload);
            }
            return payload;
          },
        );
      },
    };
  }

  return next;
}
