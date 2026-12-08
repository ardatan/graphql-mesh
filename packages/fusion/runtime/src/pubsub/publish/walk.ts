import {
  getArgumentValues,
  getNamedType,
  getNullableType,
  isAbstractType,
  isInterfaceType,
  isListType,
  isObjectType,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLField,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionNode,
} from 'graphql';
import { process } from '@graphql-mesh/cross-helpers';
import { applyPubSubSelection, toPubSubTopicKey } from '@graphql-mesh/json-selection';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import { materializeInjectedPubSubKeys } from '@graphql-tools/stitch';
import {
  asGetArgumentValuesVariables,
  collectFields,
  collectSubFields,
  getOperationASTFromRequest,
  type ExecutionRequest,
} from '@graphql-tools/utils';
import { publishNeedsFieldArgs, type PubSubLike, type PubsubPublishMetadata } from '../metadata.js';
import {
  projectClientSelectedPayload,
  projectKeyedPublishPayload,
  resolvePublishTypename,
  selectionIsIncluded,
  typeConditionMatchesRuntime,
  type PublishInjectContext,
} from '../project/clientPayload.js';

export function firePubSubPublish(
  meta: PubsubPublishMetadata,
  value: unknown,
  args: Record<string, unknown>,
  pubsub: PubSubLike,
  request: ExecutionRequest,
  injectCtx: PublishInjectContext,
  fieldNodes: readonly FieldNode[],
  fragments: Record<string, FragmentDefinitionNode>,
  outputType: GraphQLOutputType,
  schema: GraphQLSchema,
) {
  try {
    // Materialize for topic interpolation and explicit selections / keyed stubs.
    // Unkeyed client-shape projection reads the raw value inside
    // projectKeyedPublishPayload so inject aliases cannot overwrite aliases.
    // Pass client selections so aliased leaves (e.g. `details: meta`) stay opaque.
    const clientSelections = fieldNodes.flatMap(node => node.selectionSet?.selections ?? []);
    const materialized = materializeInjectedPubSubKeys(
      value,
      injectCtx.keyAliasPrefix,
      injectCtx.typenameAlias,
      { schema, outputType, selections: clientSelections, fragments },
    );
    const resolverData = {
      root: materialized,
      args,
      context: request.context,
      env: process.env,
    };
    const topic = toPubSubTopicKey(stringInterpolator.parse(meta.pubsubTopic, resolverData));
    if (topic === undefined) {
      return;
    }
    let payload: unknown;
    if (meta.selection != null && meta.selection !== '') {
      payload = applyPubSubSelection(meta.selection, materialized, {
        args,
        context: request.context,
        env: process.env,
      });
    } else {
      payload = projectKeyedPublishPayload(
        meta,
        value,
        injectCtx,
        fieldNodes,
        fragments,
        outputType,
        schema,
        (request.variables ?? {}) as Record<string, unknown>,
      );
    }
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
}

export type PublishRuntime = {
  schema: GraphQLSchema;
  fragments: Record<string, FragmentDefinitionNode>;
  variableValuesForCollect: any;
  variableValuesForArgs: unknown;
  resolveFieldArgs: boolean;
  metadata: Map<string, Map<string, PubsubPublishMetadata>>;
  pubsub: PubSubLike;
  request: ExecutionRequest;
  injectCtx: PublishInjectContext;
};

/**
 * Resolve publish field args from the selection node at this response path.
 * Alias paths (list indices stripped) stay aligned because each visit uses the
 * field node for that response key under the concrete runtime type, not a
 * shared modulo queue over (type, field).
 */
export function resolvePublishArgs(
  runtime: PublishRuntime,
  fieldDef: GraphQLField<any, any>,
  fieldNode: FieldNode,
  meta: PubsubPublishMetadata,
): Record<string, unknown> {
  if (!runtime.resolveFieldArgs || !publishNeedsFieldArgs(meta)) {
    return {};
  }
  try {
    return getArgumentValues(
      fieldDef,
      fieldNode,
      asGetArgumentValuesVariables(runtime.variableValuesForArgs as Record<string, unknown>),
    ) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Walk mutation `data` along the selection. Publish args come from the field
 * node at each alias path under the concrete runtime type (list indices do not
 * shift args). Abstract return types follow `__typename` only; selection is
 * never expanded across every hypothetical getPossibleTypes path.
 */
export function publishAlongResult(runtime: PublishRuntime, data: Record<string, unknown>) {
  const operation = getOperationASTFromRequest(runtime.request) as OperationDefinitionNode | null;
  if (!operation?.selectionSet) {
    return;
  }
  const rootType =
    operation.operation === 'mutation'
      ? runtime.schema.getMutationType()
      : operation.operation === 'subscription'
        ? runtime.schema.getSubscriptionType()
        : runtime.schema.getQueryType();
  if (!rootType || !isObjectType(rootType)) {
    return;
  }
  const { fields } = collectFields(
    runtime.schema,
    runtime.fragments,
    runtime.variableValuesForCollect,
    rootType,
    operation.selectionSet,
  );
  visitPublishObject(runtime, data, rootType, fields);
}

export function visitPublishValue(
  runtime: PublishRuntime,
  value: unknown,
  returnType: GraphQLOutputType,
  fieldNodes: readonly FieldNode[],
) {
  if (value == null) {
    return;
  }
  const nullableType = getNullableType(returnType);
  if (isListType(nullableType)) {
    if (!Array.isArray(value)) {
      return;
    }
    for (let i = 0; i < value.length; i++) {
      visitPublishValue(runtime, value[i], nullableType.ofType, fieldNodes);
    }
    return;
  }
  if (isAbstractType(nullableType)) {
    const typename = resolvePublishTypename(value, runtime.injectCtx.typenameAlias);
    const concrete =
      typeof typename === 'string' ? runtime.schema.getType(typename as string) : null;
    if (!isObjectType(concrete)) {
      return;
    }
    const { fields } = collectSubFields(
      runtime.schema,
      runtime.fragments,
      runtime.variableValuesForCollect,
      concrete,
      fieldNodes as FieldNode[],
    );
    visitPublishObject(runtime, value as Record<string, unknown>, concrete, fields);
    return;
  }
  if (isObjectType(nullableType)) {
    const { fields } = collectSubFields(
      runtime.schema,
      runtime.fragments,
      runtime.variableValuesForCollect,
      nullableType,
      fieldNodes as FieldNode[],
    );
    visitPublishObject(runtime, value as Record<string, unknown>, nullableType, fields);
  }
}

export function visitPublishObject(
  runtime: PublishRuntime,
  object: Record<string, unknown>,
  type: GraphQLObjectType,
  fieldNodeMap: Map<string, FieldNode[]>,
) {
  const typeMeta = runtime.metadata.get(type.name);
  for (const [responseKey, fieldNodes] of fieldNodeMap) {
    const fieldNode = fieldNodes[0];
    if (!fieldNode) {
      continue;
    }
    const fieldName = fieldNode.name.value;
    if (fieldName.startsWith('__')) {
      continue;
    }
    const fieldDef = type.getFields()[fieldName];
    if (!fieldDef) {
      continue;
    }
    const fieldValue = object[responseKey];
    // Skip positions dataflow never wrote (partial mutation bags).
    if (fieldValue === undefined) {
      continue;
    }
    const publishMeta = typeMeta?.get(fieldName);
    if (publishMeta) {
      const args = resolvePublishArgs(runtime, fieldDef, fieldNode, publishMeta);
      firePubSubPublish(
        publishMeta,
        fieldValue,
        args,
        runtime.pubsub,
        runtime.request,
        runtime.injectCtx,
        fieldNodes,
        runtime.fragments,
        fieldDef.type,
        runtime.schema,
      );
    }
    visitPublishValue(runtime, fieldValue, fieldDef.type, fieldNodes);
  }
}
