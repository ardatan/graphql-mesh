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
  /** Pre-strip value with inject aliases; falls back to `value`. */
  rawValue: unknown = value,
  /**
   * GraphQL parent for JSONSelection `$this` (same as `@connect`).
   * Root mutation/query fields typically pass `{}` or the operation rootValue.
   */
  thisValue: unknown = {},
) {
  try {
    // Materialize / keyed stubs read raw (inject aliases). Unkeyed projection
    // uses the completed client value so local scalars match the HTTP response.
    const clientSelections = fieldNodes.flatMap(node => node.selectionSet?.selections ?? []);
    const materialized = materializeInjectedPubSubKeys(
      rawValue,
      injectCtx.keyAliasPrefix,
      injectCtx.typenameAlias,
      { schema, outputType, selections: clientSelections, fragments },
    );
    // Topic templates keep the field result as Mesh `root` so {$root.*} / embedded
    // lookups still route to the same topic as before this $this fix. JSONSelection
    // `$this` is bound separately to the GraphQL parent (`thisValue`).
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
        thisValue,
        args,
        context: request.context,
        env: process.env,
      });
    } else {
      payload = projectKeyedPublishPayload(
        meta,
        rawValue,
        injectCtx,
        fieldNodes,
        fragments,
        outputType,
        schema,
        (request.variables ?? {}) as Record<string, unknown>,
        value,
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
  /** Pre-strip root bag parallel to the completed `data` walk. */
  rawData?: Record<string, unknown>;
};

function digPublishPath(root: unknown, path: readonly (string | number)[]): unknown {
  let cur: unknown = root;
  for (const seg of path) {
    if (cur == null || typeof cur !== 'object') {
      return undefined;
    }
    cur = (cur as Record<string | number, unknown>)[seg];
  }
  return cur;
}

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
  visitPublishObject(runtime, data, rootType, fields, []);
}

export function visitPublishValue(
  runtime: PublishRuntime,
  value: unknown,
  returnType: GraphQLOutputType,
  fieldNodes: readonly FieldNode[],
  responsePath: readonly (string | number)[],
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
      visitPublishValue(runtime, value[i], nullableType.ofType, fieldNodes, [...responsePath, i]);
    }
    return;
  }
  // Prefer raw typename alias when walking completed objects that already stripped it.
  const rawAtPath =
    runtime.rawData != null ? digPublishPath(runtime.rawData, responsePath) : undefined;
  if (isAbstractType(nullableType)) {
    const typename =
      resolvePublishTypename(rawAtPath, runtime.injectCtx.typenameAlias) ??
      resolvePublishTypename(value, runtime.injectCtx.typenameAlias);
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
    visitPublishObject(runtime, value as Record<string, unknown>, concrete, fields, responsePath);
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
    visitPublishObject(
      runtime,
      value as Record<string, unknown>,
      nullableType,
      fields,
      responsePath,
    );
  }
}

export function visitPublishObject(
  runtime: PublishRuntime,
  object: Record<string, unknown>,
  type: GraphQLObjectType,
  fieldNodeMap: Map<string, FieldNode[]>,
  responsePath: readonly (string | number)[],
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
    const nextPath = [...responsePath, responseKey];
    const rawFieldValue =
      runtime.rawData != null ? digPublishPath(runtime.rawData, nextPath) : fieldValue;
    const publishMeta = typeMeta?.get(fieldName);
    if (publishMeta) {
      const args = resolvePublishArgs(runtime, fieldDef, fieldNode, publishMeta);
      // Root operation fields: GraphQL parent is the operation rootValue (often
      // empty). Nested object fields: parent is the enclosing result object.
      const thisValue =
        responsePath.length === 0
          ? ((runtime.request as { rootValue?: unknown }).rootValue ?? {})
          : object;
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
        rawFieldValue === undefined ? fieldValue : rawFieldValue,
        thisValue,
      );
    }
    visitPublishValue(runtime, fieldValue, fieldDef.type, fieldNodes, nextPath);
  }
}
