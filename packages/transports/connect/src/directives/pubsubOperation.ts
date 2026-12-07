import type { GraphQLField } from 'graphql';
import type { PubSub } from '@graphql-hive/pubsub';
import type { PubSubDirectiveArgs } from '@graphql-mesh/json-selection';
import { getResolverForPubSubOperation } from '@graphql-mesh/utils';

type ProcessPubSubOperationAnnotationsOpts = {
  field: GraphQLField<any, any>;
  globalPubsub: PubSub;
} & PubSubDirectiveArgs & {
    filterBy?: string;
    result?: string;
  };

export function processPubSubOperationAnnotations({
  field,
  globalPubsub,
  pubsubTopic,
  selection,
  filterBy,
  result,
}: ProcessPubSubOperationAnnotationsOpts) {
  const { subscribe, resolve } = getResolverForPubSubOperation({
    pubsubTopic,
    selection,
    filterBy,
    result,
    pubsub: globalPubsub,
  });
  field.subscribe = subscribe;
  field.resolve = resolve;
  return field;
}
