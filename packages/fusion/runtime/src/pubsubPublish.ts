import {
  getNamedType,
  Kind,
  type FieldNode,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import { process } from '@graphql-mesh/cross-helpers';
import { applySelection } from '@graphql-mesh/json-selection';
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

export interface PubsubPublishMetadata {
  pubsubTopic: string;
  /** Optional JSONSelection shaping the published payload from the field value. */
  selection?: string;
  entityInfo?: Record<string, SelectionSetNode>;
}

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
        pubsubPublish: { pubsubTopic: string; selection?: string };
      }>(fieldDef)?.pubsubPublish;
      if (!pubsubPublishes?.length) {
        continue;
      }
      for (const { pubsubTopic, selection } of pubsubPublishes) {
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

function collectOperationFieldArgs(
  request: ExecutionRequest,
): Map<string, Record<string, unknown>> {
  const argsByFieldName = new Map<string, Record<string, unknown>>();
  const operation = getOperationASTFromRequest(request) as OperationDefinitionNode | null;
  if (!operation?.selectionSet) {
    return argsByFieldName;
  }
  const variables = request.variables ?? {};
  for (const selection of operation.selectionSet.selections) {
    if (selection.kind !== Kind.FIELD) {
      continue;
    }
    const fieldNode = selection as FieldNode;
    const fieldName = fieldNode.name.value;
    const args: Record<string, unknown> = {};
    for (const arg of fieldNode.arguments ?? []) {
      const name = arg.name.value;
      if (arg.value.kind === Kind.VARIABLE) {
        args[name] = variables[arg.value.name.value];
      } else if (arg.value.kind === Kind.STRING || arg.value.kind === Kind.ENUM) {
        args[name] = arg.value.value;
      } else if (arg.value.kind === Kind.INT || arg.value.kind === Kind.FLOAT) {
        args[name] = Number(arg.value.value);
      } else if (arg.value.kind === Kind.BOOLEAN) {
        args[name] = arg.value.value;
      } else if (arg.value.kind === Kind.NULL) {
        args[name] = null;
      }
    }
    argsByFieldName.set(fieldName, args);
  }
  return argsByFieldName;
}

function buildPubsubPublishVisitor(
  metadata: Map<string, Map<string, PubsubPublishMetadata>>,
  pubsub: PubSubLike,
  request: ExecutionRequest,
): ResultVisitorMap | false {
  if (!metadata.size) {
    return false;
  }
  const fieldArgs = collectOperationFieldArgs(request);
  const pubsubPublishVisitor: ResultVisitorMap = {};
  for (const [typeName, fieldsMap] of metadata) {
    const typeVisitor = (pubsubPublishVisitor[typeName] ||= {}) as Record<string, ValueVisitor>;
    for (const [fieldName, { pubsubTopic, selection }] of fieldsMap) {
      typeVisitor[fieldName] = value => {
        try {
          const args = fieldArgs.get(fieldName) ?? {};
          const resolverData = {
            root: value,
            args,
            context: request.context,
            env: process.env,
          };
          const topic = stringInterpolator.parse(pubsubTopic, resolverData) as string;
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
  const pubsubPublishVisitor = buildPubsubPublishVisitor(metadata, pubsub, request);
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
