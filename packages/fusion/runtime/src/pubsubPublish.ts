import {
  getArgumentValues,
  getNamedType,
  getVariableValues,
  isObjectType,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLField,
  type GraphQLObjectType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import { process } from '@graphql-mesh/cross-helpers';
import {
  applyPubSubSelection,
  toPubSubTopicKey,
  type PubSubDirectiveArgs,
} from '@graphql-mesh/json-selection';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import { variableValuesForGetArgumentValues } from '@graphql-mesh/utils';
import {
  asGetArgumentValuesVariables,
  coerceGetVariableValuesResult,
  collectFields,
  collectSubFields,
  getDirectiveExtensions,
  getOperationASTFromRequest,
  isAsyncIterable,
  visitResult,
  type ExecutionRequest,
  type ExecutionResult,
  type Executor,
  type ResultVisitorMap,
  type ValueVisitor,
} from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';

export type PubsubPublishMetadata = PubSubDirectiveArgs & {
  entityInfo?: Record<string, SelectionSetNode>;
};

type PubSubLike = {
  publish: (topic: string, payload: unknown) => void | Promise<void>;
};

/**
 * Collect `@pubsubPublish` fields. Optional `entityResolutionMap` attaches
 * key selection sets (router query-plan path) for publish hydration.
 */
export function getPubsubPublishMetadata(
  schema: GraphQLSchema,
  entityResolutionMap: Map<string, Record<string, SelectionSetNode>> = new Map(),
) {
  const pubsubPublishMetadataMap: Map<string, Map<string, PubsubPublishMetadata>> = new Map();
  for (const typeName in schema.getTypeMap()) {
    const type = schema.getType(typeName);
    if (type == null || !('getFields' in type)) {
      continue;
    }
    const fields = type.getFields();
    for (const fieldName in fields) {
      const fieldDef = fields[fieldName];
      if (!fieldDef) {
        continue;
      }
      const pubsubPublishes = getDirectiveExtensions<{
        pubsubPublish: PubSubDirectiveArgs;
      }>(fieldDef)?.pubsubPublish;
      if (!pubsubPublishes?.length) {
        continue;
      }
      for (const { pubsubTopic, selection } of pubsubPublishes) {
        if (!pubsubTopic) {
          continue;
        }
        let typeMap = pubsubPublishMetadataMap.get(typeName);
        if (!typeMap) {
          typeMap = new Map<string, PubsubPublishMetadata>();
          pubsubPublishMetadataMap.set(typeName, typeMap);
        }
        const returnTypeName = getNamedType(fieldDef.type).name;
        const entityInfo = entityResolutionMap.get(returnTypeName);
        typeMap.set(fieldName, { pubsubTopic, selection, entityInfo });
      }
    }
  }
  return pubsubPublishMetadataMap;
}

function fieldArgsQueueKey(typeName: string, fieldName: string): string {
  return `${typeName}\0${fieldName}`;
}

/**
 * Coerced GraphQL field args for each `@pubsubPublish` field occurrence, in
 * the same order `visitResult` walks collected fields (FIFO per type+field).
 * Uses `collectFields` / `collectSubFields` so `@skip`/`@include` and fragment
 * dedupe match execution; nested list items reuse the last shifted args.
 */
function collectPublishArgsQueues(
  schema: GraphQLSchema,
  request: ExecutionRequest,
  metadata: Map<string, Map<string, PubsubPublishMetadata>>,
): Map<string, Array<Record<string, unknown>>> {
  const queues = new Map<string, Array<Record<string, unknown>>>();
  const operation = getOperationASTFromRequest(request) as OperationDefinitionNode | null;
  if (!operation?.selectionSet) {
    return queues;
  }

  const fragments: Record<string, FragmentDefinitionNode> = Object.create(null);
  for (const def of request.document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragments[def.name.value] = def;
    }
  }

  const coercedVariables = getVariableValues(
    schema,
    operation.variableDefinitions || [],
    request.variables || {},
  );
  const normalized = coerceGetVariableValuesResult(coercedVariables);
  if ('errors' in normalized) {
    return queues;
  }
  const variableValuesForArgs = variableValuesForGetArgumentValues(normalized);
  // Match visitResult: directive inclusion uses the request variable bag.
  const variableValuesForCollect = {
    coerced: (request.variables ?? {}) as Record<string, unknown>,
    sources: {},
  };

  const rootTypeName =
    operation.operation === 'mutation'
      ? schema.getMutationType()?.name
      : operation.operation === 'subscription'
        ? schema.getSubscriptionType()?.name
        : schema.getQueryType()?.name;
  if (!rootTypeName) {
    return queues;
  }
  const rootType = schema.getType(rootTypeName);
  if (!isObjectType(rootType)) {
    return queues;
  }

  const pushArgs = (
    parentType: GraphQLObjectType,
    fieldDef: GraphQLField<any, any>,
    fieldNode: FieldNode,
  ) => {
    const typeMeta = metadata.get(parentType.name);
    if (!typeMeta?.has(fieldNode.name.value)) {
      return;
    }
    const key = fieldArgsQueueKey(parentType.name, fieldNode.name.value);
    let queue = queues.get(key);
    if (!queue) {
      queue = [];
      queues.set(key, queue);
    }
    try {
      queue.push(
        getArgumentValues(
          fieldDef,
          fieldNode,
          asGetArgumentValuesVariables(variableValuesForArgs as Record<string, unknown>),
        ) as Record<string, unknown>,
      );
    } catch {
      queue.push({});
    }
  };

  const walkCollected = (parentType: GraphQLObjectType, fieldNodeMap: Map<string, FieldNode[]>) => {
    for (const [, fieldNodes] of fieldNodeMap) {
      const fieldNode = fieldNodes[0];
      if (!fieldNode) {
        continue;
      }
      const fieldName = fieldNode.name.value;
      if (fieldName.startsWith('__')) {
        continue;
      }
      const fieldDef = parentType.getFields()[fieldName];
      if (!fieldDef) {
        continue;
      }
      pushArgs(parentType, fieldDef, fieldNode);
      const named = getNamedType(fieldDef.type);
      if (isObjectType(named)) {
        const { fields: subFields } = collectSubFields(
          schema,
          fragments,
          variableValuesForCollect,
          named,
          fieldNodes,
        );
        walkCollected(named, subFields);
      }
    }
  };

  const { fields } = collectFields(
    schema,
    fragments,
    variableValuesForCollect,
    rootType,
    operation.selectionSet,
  );
  walkCollected(rootType, fields);
  return queues;
}

function buildPubsubPublishVisitor(
  schema: GraphQLSchema,
  metadata: Map<string, Map<string, PubsubPublishMetadata>>,
  pubsub: PubSubLike,
  request: ExecutionRequest,
): ResultVisitorMap | false {
  if (!metadata.size) {
    return false;
  }
  const argsQueues = collectPublishArgsQueues(schema, request, metadata);
  const lastArgsByKey = new Map<string, Record<string, unknown>>();
  const pubsubPublishVisitor: ResultVisitorMap = {};
  for (const [typeName, fieldsMap] of metadata) {
    const typeVisitor = (pubsubPublishVisitor[typeName] ||= {}) as Record<string, ValueVisitor>;
    for (const [fieldName, { pubsubTopic, selection }] of fieldsMap) {
      const queueKey = fieldArgsQueueKey(typeName, fieldName);
      typeVisitor[fieldName] = value => {
        try {
          const queue = argsQueues.get(queueKey);
          let args: Record<string, unknown>;
          if (queue?.length) {
            args = queue.shift() ?? {};
            lastArgsByKey.set(queueKey, args);
          } else {
            // List items reuse the same selection's args (one queue entry, N visits).
            args = lastArgsByKey.get(queueKey) ?? {};
          }
          const resolverData = {
            root: value,
            args,
            context: request.context,
            env: process.env,
          };
          const topic = toPubSubTopicKey(stringInterpolator.parse(pubsubTopic, resolverData));
          if (topic === undefined) {
            return value;
          }
          const payload =
            selection != null && selection !== ''
              ? applyPubSubSelection(selection, value, {
                  args,
                  context: request.context,
                  env: process.env,
                })
              : value;
          const maybePromise = pubsub.publish(topic, payload);
          if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
            (maybePromise as Promise<void>).catch(() => {
              // Swallow publish errors to avoid unhandled promise rejections.
            });
          }
        } catch {
          // A synchronous throw is ignored like a rejected promise: the mutation
          // result is returned as is.
        }
        return value;
      };
    }
  }
  return pubsubPublishVisitor;
}

function isMutationRequest(request: ExecutionRequest): boolean {
  if (request.operationType === 'mutation') {
    return true;
  }
  return getOperationASTFromRequest(request)?.operation === 'mutation';
}

/**
 * Walk a Mutation result and fire `@pubsubPublish` (visitResult over annotated
 * fields). Used by fusion's executor wrap and router-runtime's plan path.
 */
export function handleResultWithPubSubPublish(
  schema: GraphQLSchema,
  metadata: Map<string, Map<string, PubsubPublishMetadata>>,
  request: ExecutionRequest,
  result: ExecutionResult,
) {
  const pubsub = (request.context as { pubsub?: PubSubLike } | undefined)?.pubsub;
  if (!isMutationRequest(request) || result.data == null || pubsub == null) {
    return result;
  }
  const pubsubPublishVisitor = buildPubsubPublishVisitor(schema, metadata, pubsub, request);
  if (pubsubPublishVisitor) {
    return visitResult(result, request, schema, pubsubPublishVisitor);
  }
  return result;
}

/**
 * Wrap a unified-graph executor so Mutation results fire `@pubsubPublish`.
 * No-op when the schema has no such directive.
 */
export function wrapExecutorWithPubsubPublish(schema: GraphQLSchema, executor: Executor): Executor {
  const metadata = getPubsubPublishMetadata(schema);
  if (!metadata.size) {
    return executor;
  }
  return function pubsubPublishExecutor(request) {
    return handleMaybePromise(
      () => executor(request),
      result => {
        if (isAsyncIterable(result)) {
          return result;
        }
        return handleResultWithPubSubPublish(schema, metadata, request, result);
      },
    );
  };
}
