import {
  getArgumentValues,
  getNamedType,
  getVariableValues,
  isObjectType,
  Kind,
  versionInfo,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLField,
  type GraphQLObjectType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { process } from '@graphql-mesh/cross-helpers';
import {
  applySelection,
  toPubSubTopicKey,
  type PubSubDirectiveArgs,
} from '@graphql-mesh/json-selection';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import {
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

function emptySources(): Record<string, unknown> {
  return Object.create(null);
}

/** GraphQL 16 wants a flat map; GraphQL 17 wants `{ coerced, sources }`. */
function asGetArgumentValuesVariables(variableValues: any): any {
  if (variableValues == null) {
    return undefined;
  }
  if (versionInfo.major >= 17 && !('coerced' in variableValues)) {
    return {
      coerced: variableValues,
      sources: emptySources(),
    };
  }
  return variableValues;
}

function coerceGetVariableValuesResult(result: {
  errors?: readonly any[];
  coerced?: Record<string, any>;
  variableValues?: { coerced: Record<string, any>; sources?: any };
}): any {
  if (result.errors != null && result.errors.length > 0) {
    return { errors: result.errors };
  }
  if (result.variableValues != null) {
    return {
      variableValues: {
        coerced: result.variableValues.coerced,
        sources: result.variableValues.sources ?? emptySources(),
      },
    };
  }
  if (result.coerced != null) {
    return {
      variableValues: {
        coerced: result.coerced,
        sources: emptySources(),
      },
    };
  }
  return {
    variableValues: {
      coerced: Object.create(null),
      sources: emptySources(),
    },
  };
}

function fieldArgsQueueKey(typeName: string, fieldName: string): string {
  return `${typeName}\0${fieldName}`;
}

/**
 * Coerced GraphQL field args for each `@pubsubPublish` field occurrence, in
 * visit order (FIFO per type+field). Walks fragments and nested selections so
 * aliased siblings keep separate args.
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
  const variableValuesForArgs =
    versionInfo.major >= 17 ? normalized.variableValues : normalized.variableValues.coerced;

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
          asGetArgumentValuesVariables(variableValuesForArgs),
        ) as Record<string, unknown>,
      );
    } catch {
      queue.push({});
    }
  };

  const walk = (selections: readonly SelectionNode[], parentType: GraphQLObjectType) => {
    for (const selection of selections) {
      switch (selection.kind) {
        case Kind.FIELD: {
          const fieldName = selection.name.value;
          if (fieldName.startsWith('__')) {
            break;
          }
          const fieldDef = parentType.getFields()[fieldName];
          if (!fieldDef) {
            break;
          }
          pushArgs(parentType, fieldDef, selection);
          if (selection.selectionSet) {
            const named = getNamedType(fieldDef.type);
            if (isObjectType(named)) {
              walk(selection.selectionSet.selections, named);
            }
          }
          break;
        }
        case Kind.INLINE_FRAGMENT: {
          const typeName = selection.typeCondition?.name.value;
          const nextType = typeName != null ? schema.getType(typeName) : parentType;
          if (isObjectType(nextType)) {
            walk(selection.selectionSet.selections, nextType);
          }
          break;
        }
        case Kind.FRAGMENT_SPREAD: {
          const fragment = fragments[selection.name.value];
          if (!fragment) {
            break;
          }
          const typeName = fragment.typeCondition.name.value;
          const nextType = schema.getType(typeName);
          if (isObjectType(nextType)) {
            walk(fragment.selectionSet.selections, nextType);
          }
          break;
        }
      }
    }
  };

  walk(operation.selectionSet.selections, rootType);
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
  const pubsubPublishVisitor: ResultVisitorMap = {};
  for (const [typeName, fieldsMap] of metadata) {
    const typeVisitor = (pubsubPublishVisitor[typeName] ||= {}) as Record<string, ValueVisitor>;
    for (const [fieldName, { pubsubTopic, selection }] of fieldsMap) {
      const queueKey = fieldArgsQueueKey(typeName, fieldName);
      typeVisitor[fieldName] = value => {
        try {
          const queue = argsQueues.get(queueKey);
          const args = queue?.length ? (queue.shift() ?? {}) : {};
          const resolverData = {
            root: value,
            args,
            context: request.context,
            env: process.env,
          };
          const topic = toPubSubTopicKey(stringInterpolator.parse(pubsubTopic, resolverData));
          const payload =
            selection != null && selection !== ''
              ? applySelection(selection, value, {
                  vars: {
                    args,
                    thisValue: value,
                    env: process.env as Record<string, string | undefined>,
                    context: request.context,
                  },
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
