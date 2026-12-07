import {
  getArgumentValues,
  getNamedType,
  getVariableValues,
  isAbstractType,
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

/** True when publish needs coerced field args (`$args` in topic or selection). */
function publishNeedsFieldArgs(meta: PubsubPublishMetadata): boolean {
  if (meta.selection != null && meta.selection !== '') {
    return true;
  }
  return /\$args\b/.test(meta.pubsubTopic);
}

function metadataNeedsFieldArgs(
  metadata: Map<string, Map<string, PubsubPublishMetadata>>,
): boolean {
  for (const fieldsMap of metadata.values()) {
    for (const meta of fieldsMap.values()) {
      if (publishNeedsFieldArgs(meta)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Coerced GraphQL field args for each `@pubsubPublish` field occurrence, in
 * the same order `visitResult` walks collected fields (per type+field).
 * Uses `collectFields` / `collectSubFields` so `@skip`/`@include` and fragment
 * dedupe match execution. List items cycle the queued alias args with modulo
 * so each item keeps a/b (not last-wins). Abstract return types are expanded
 * to possible object types so inline-fragment publishes are collected.
 */
function collectPublishArgsQueues(
  schema: GraphQLSchema,
  request: ExecutionRequest,
  metadata: Map<string, Map<string, PubsubPublishMetadata>>,
  variableValuesForArgs: unknown,
  // Same shape visitResult / collectFields expect; cast at callsites for GQL16/17.
  variableValuesForCollect: any,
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

  const walkIntoType = (namedType: GraphQLObjectType, fieldNodes: readonly FieldNode[]) => {
    const { fields: subFields } = collectSubFields(
      schema,
      fragments,
      variableValuesForCollect,
      namedType,
      fieldNodes as FieldNode[],
    );
    walkCollected(namedType, subFields);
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
        walkIntoType(named, fieldNodes);
      } else if (isAbstractType(named)) {
        for (const concrete of schema.getPossibleTypes(named)) {
          walkIntoType(concrete, fieldNodes);
        }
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
): { visitor: ResultVisitorMap; request: ExecutionRequest } | false {
  if (!metadata.size) {
    return false;
  }

  const operation = getOperationASTFromRequest(request) as OperationDefinitionNode | null;
  let requestForVisit = request;
  let argsQueues = new Map<string, Array<Record<string, unknown>>>();

  if (operation && metadataNeedsFieldArgs(metadata)) {
    const coercedVariables = getVariableValues(
      schema,
      operation.variableDefinitions || [],
      request.variables || {},
    );
    const normalized = coerceGetVariableValuesResult(coercedVariables);
    if (!('errors' in normalized)) {
      const flatCoerced = normalized.variableValues.coerced as Record<string, unknown>;
      // visitResult wraps request.variables as `{ coerced, sources }`; pass the
      // flat coerced map (with defaults) so @include/@skip match execution.
      requestForVisit = { ...request, variables: flatCoerced };
      const variableValuesForArgs = variableValuesForGetArgumentValues(normalized);
      const variableValuesForCollect = {
        coerced: flatCoerced,
        sources: normalized.variableValues.sources ?? Object.create(null),
      };
      argsQueues = collectPublishArgsQueues(
        schema,
        requestForVisit,
        metadata,
        variableValuesForArgs,
        variableValuesForCollect,
      );
    }
  }

  const argsIndexByKey = new Map<string, number>();
  const pubsubPublishVisitor: ResultVisitorMap = {};
  for (const [typeName, fieldsMap] of metadata) {
    const typeVisitor = (pubsubPublishVisitor[typeName] ||= {}) as Record<string, ValueVisitor>;
    for (const [fieldName, { pubsubTopic, selection }] of fieldsMap) {
      const queueKey = fieldArgsQueueKey(typeName, fieldName);
      typeVisitor[fieldName] = value => {
        try {
          const queue = argsQueues.get(queueKey);
          let args: Record<string, unknown> = {};
          if (queue?.length) {
            // Cycle alias args per list item: a,b,a,b (not shift-then-reuse-last).
            const idx = argsIndexByKey.get(queueKey) ?? 0;
            args = queue[idx % queue.length] ?? {};
            argsIndexByKey.set(queueKey, idx + 1);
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
  return { visitor: pubsubPublishVisitor, request: requestForVisit };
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
  const built = buildPubsubPublishVisitor(schema, metadata, pubsub, request);
  if (built) {
    return visitResult(result, built.request, schema, built.visitor);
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
