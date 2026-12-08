import {
  getNullableType,
  getOperationAST,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
} from 'graphql';
import { PUBSUB_PUBLISH_KEY_ALIAS_PREFIX, PUBSUB_PUBLISH_TYPENAME_ALIAS } from './aliases.js';
import { stripAlongSelection } from './stripAlongSelection.js';
import { asStripParent, walkAllPlainObjects } from './stripShared.js';

export type StripInjectedPubSubKeysOptions = {
  didInject?: boolean;
  keyAliasPrefix?: string;
  typenameAlias?: string;
  /** When set with `document`, scalar / enum leaves are opaque (no deep strip). */
  schema?: GraphQLSchema;
  document?: DocumentNode;
  operationName?: string | null;
};

export function stripInjectedPubSubKeys<T>(
  data: T,
  options: StripInjectedPubSubKeysOptions = {},
): T {
  const didInject = options.didInject ?? false;
  if (!didInject) {
    return data;
  }
  const keyAliasPrefix = options.keyAliasPrefix ?? PUBSUB_PUBLISH_KEY_ALIAS_PREFIX;
  const typenameAlias = options.typenameAlias ?? PUBSUB_PUBLISH_TYPENAME_ALIAS;

  if (options.schema && options.document) {
    const operation = getOperationAST(options.document, options.operationName ?? undefined);
    const rootType =
      operation?.operation === 'mutation'
        ? options.schema.getMutationType()
        : operation?.operation === 'query'
          ? options.schema.getQueryType()
          : operation?.operation === 'subscription'
            ? options.schema.getSubscriptionType()
            : null;
    if (operation?.selectionSet && rootType && isObjectType(rootType)) {
      const fragments: Record<string, FragmentDefinitionNode> = Object.create(null);
      for (const def of options.document.definitions) {
        if (def.kind === Kind.FRAGMENT_DEFINITION) {
          fragments[def.name.value] = def;
        }
      }
      return stripAlongSelection(
        data,
        options.schema,
        rootType,
        operation.selectionSet.selections,
        keyAliasPrefix,
        typenameAlias,
        fragments,
        new Set(),
      ) as T;
    }
  }

  return walkAllPlainObjects(data, keyAliasPrefix, typenameAlias) as T;
}
