import {
  getArgumentValues,
  getDirectiveValues,
  getNamedType,
  getNullableType,
  getVariableValues,
  GraphQLIncludeDirective,
  GraphQLSkipDirective,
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
  buildPubSubEntityResolutionMap,
  materializeInjectedPubSubKeys,
  projectPubSubKeyStub,
  setStitchPublishResult,
  stripInjectedPubSubKeys,
  type InjectPubSubPublishKeysResult,
  type PubSubEntityResolutionMap,
  type StitchPublishResultFn,
} from '@graphql-tools/stitch';
import {
  asGetArgumentValuesVariables,
  coerceGetVariableValuesResult,
  collectFields,
  collectSubFields,
  getDirectiveExtensions,
  getOperationASTFromRequest,
  type ExecutionRequest,
  type ExecutionResult,
  type Executor,
} from '@graphql-tools/utils';

export type PubsubPublishMetadata = PubSubDirectiveArgs & {
  entityInfo?: Record<string, SelectionSetNode>;
  /** Concrete `__typename` -> keys when the publish field returns an abstract type. */
  entityInfoByTypename?: Map<string, Record<string, SelectionSetNode>>;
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
  entityResolutionMap:
    PubSubEntityResolutionMap | Map<string, Record<string, SelectionSetNode>> = new Map(),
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
        const returnType = getNamedType(fieldDef.type);
        const entityInfo = entityResolutionMap.get(returnType.name);
        let entityInfoByTypename: Map<string, Record<string, SelectionSetNode>> | undefined;
        if (isAbstractType(returnType)) {
          entityInfoByTypename = new Map();
          for (const concrete of schema.getPossibleTypes(returnType)) {
            const concreteInfo = entityResolutionMap.get(concrete.name);
            if (concreteInfo && Object.keys(concreteInfo).length) {
              entityInfoByTypename.set(concrete.name, concreteInfo);
            }
          }
          if (!entityInfoByTypename.size) {
            entityInfoByTypename = undefined;
          }
        }
        typeMap.set(fieldName, { pubsubTopic, selection, entityInfo, entityInfoByTypename });
      }
    }
  }
  return pubsubPublishMetadataMap;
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

type PublishInjectContext = {
  keyAliasPrefix: string;
  typenameAlias: string;
};

function resolvePublishTypename(value: unknown, typenameAlias: string): string | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  // Prefer the collision-safe injected typename over a client `__typename` alias.
  if (typeof record[typenameAlias] === 'string') {
    return record[typenameAlias] as string;
  }
  if (typeof record.__typename === 'string') {
    return record.__typename;
  }
  return undefined;
}

function selectionIsIncluded(
  node: { directives?: readonly { name: { value: string } }[] },
  variableValues: Record<string, unknown>,
): boolean {
  // GraphQL v17 getDirectiveValues expects the coerced variable envelope.
  const vars = asGetArgumentValuesVariables(variableValues) as any;
  const skip = getDirectiveValues(GraphQLSkipDirective, node as any, vars);
  if (skip?.if === true) {
    return false;
  }
  const include = getDirectiveValues(GraphQLIncludeDirective, node as any, vars);
  if (include?.if === false) {
    return false;
  }
  return true;
}

function typeConditionMatchesRuntime(
  schema: GraphQLSchema,
  typeConditionName: string | undefined,
  runtimeTypename: string | undefined,
): boolean {
  if (!typeConditionName || runtimeTypename == null) {
    return true;
  }
  if (typeConditionName === runtimeTypename) {
    return true;
  }
  const conditionType = schema.getType(typeConditionName);
  const runtimeType = schema.getType(runtimeTypename);
  if (!conditionType || !runtimeType) {
    return false;
  }
  if (
    isAbstractType(conditionType) &&
    (isObjectType(runtimeType) || isInterfaceType(runtimeType))
  ) {
    return schema.isSubType(conditionType, runtimeType);
  }
  return false;
}

/**
 * Group included field nodes by response key and merge their child selections
 * so repeated `details { first } details { second }` (including list values)
 * project once instead of replacing one projected array with another.
 */
function collectClientFieldGroups(
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
  schema: GraphQLSchema,
  variableValues: Record<string, unknown>,
  runtimeTypename: string | undefined,
  groups: Map<string, { fieldName: string; childSelections: SelectionNode[] }>,
  visitedFragments: Set<string>,
): void {
  for (const sel of selections) {
    if (!selectionIsIncluded(sel, variableValues)) {
      continue;
    }
    if (sel.kind === Kind.FIELD) {
      // Keep client-selected `__typename` (including aliases like `type`).
      // Other `__*` introspection fields are not part of publish payloads.
      if (sel.name.value.startsWith('__') && sel.name.value !== '__typename') {
        continue;
      }
      const key = sel.alias?.value ?? sel.name.value;
      const childSelections = sel.selectionSet ? [...sel.selectionSet.selections] : [];
      const existing = groups.get(key);
      if (existing) {
        existing.childSelections.push(...childSelections);
      } else {
        groups.set(key, { fieldName: sel.name.value, childSelections });
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (!typeConditionMatchesRuntime(schema, sel.typeCondition?.name.value, runtimeTypename)) {
        continue;
      }
      if (sel.selectionSet) {
        collectClientFieldGroups(
          sel.selectionSet.selections,
          fragments,
          schema,
          variableValues,
          runtimeTypename,
          groups,
          visitedFragments,
        );
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const frag = fragments[sel.name.value];
      if (!frag?.selectionSet || visitedFragments.has(sel.name.value)) {
        continue;
      }
      if (!typeConditionMatchesRuntime(schema, frag.typeCondition?.name.value, runtimeTypename)) {
        continue;
      }
      visitedFragments.add(sel.name.value);
      collectClientFieldGroups(
        frag.selectionSet.selections,
        fragments,
        schema,
        variableValues,
        runtimeTypename,
        groups,
        visitedFragments,
      );
    }
  }
}

/**
 * Project an unkeyed publish payload to the client's selected subfields,
 * including merged field nodes and inline / named fragments.
 */
function projectClientSelectedPayload(
  value: unknown,
  selections: readonly SelectionNode[] | undefined,
  fragments: Record<string, FragmentDefinitionNode>,
  schema: GraphQLSchema,
  variableValues: Record<string, unknown>,
  runtimeTypename?: string,
): unknown {
  if (value == null || !selections?.length) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(entry =>
      projectClientSelectedPayload(
        entry,
        selections,
        fragments,
        schema,
        variableValues,
        runtimeTypename,
      ),
    );
  }
  if (typeof value !== 'object') {
    return value;
  }
  const record = value as Record<string, unknown>;
  // Null prototype so a client `__proto__` alias becomes an own property.
  const out: Record<string, unknown> = Object.create(null);
  const groups = new Map<string, { fieldName: string; childSelections: SelectionNode[] }>();
  collectClientFieldGroups(
    selections,
    fragments,
    schema,
    variableValues,
    runtimeTypename,
    groups,
    new Set(),
  );
  for (const [key, group] of groups) {
    if (!(key in record)) {
      continue;
    }
    const child = record[key];
    const projected = group.childSelections.length
      ? projectClientSelectedPayload(
          child,
          group.childSelections,
          fragments,
          schema,
          variableValues,
          typeof child === 'object' &&
            child &&
            typeof (child as Record<string, unknown>).__typename === 'string'
            ? ((child as Record<string, unknown>).__typename as string)
            : undefined,
        )
      : child;
    Object.defineProperty(out, key, {
      value: projected,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return out;
}

function projectKeyedPublishPayload(
  meta: PubsubPublishMetadata,
  value: unknown,
  injectCtx: PublishInjectContext,
  fieldNodes: readonly FieldNode[] | undefined,
  fragments: Record<string, FragmentDefinitionNode>,
  outputType: GraphQLOutputType | undefined,
  schema: GraphQLSchema,
  variableValues: Record<string, unknown>,
): unknown {
  if (Array.isArray(value)) {
    // Keep one event with the same list shape; pick keys per item typename.
    return value.map(entry =>
      projectKeyedPublishPayload(
        meta,
        entry,
        injectCtx,
        fieldNodes,
        fragments,
        outputType,
        schema,
        variableValues,
      ),
    );
  }
  const typename = resolvePublishTypename(value, injectCtx.typenameAlias);
  const fromAbstractMap =
    typeof typename === 'string' && !!meta.entityInfoByTypename?.get(typename);
  const entityInfo =
    (typeof typename === 'string' ? meta.entityInfoByTypename?.get(typename) : undefined) ??
    meta.entityInfo;
  if (entityInfo && Object.keys(entityInfo).length) {
    // Gateway keys-only stub when selection is omitted and keys are known.
    // Subscribe hydrateEventPayload fills the rest on the stitch backbone.
    return projectPubSubKeyStub(
      value,
      entityInfo,
      injectCtx.keyAliasPrefix,
      injectCtx.typenameAlias,
      { retainTypename: fromAbstractMap, schema, outputType },
    );
  }
  const selections = fieldNodes?.flatMap(node => node.selectionSet?.selections ?? []) ?? [];
  // Unkeyed fallback: project from the raw result before materializing inject
  // aliases so client aliases (e.g. `secret: name`) are not overwritten by
  // injected source fields that share the same response key.
  return projectClientSelectedPayload(
    value,
    selections,
    fragments,
    schema,
    variableValues,
    typename,
  );
}

function firePubSubPublish(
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

type PublishRuntime = {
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
function resolvePublishArgs(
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
function publishAlongResult(runtime: PublishRuntime, data: Record<string, unknown>) {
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

function visitPublishValue(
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

function visitPublishObject(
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

function isMutationRequest(request: ExecutionRequest): boolean {
  if (request.operationType === 'mutation') {
    return true;
  }
  return getOperationASTFromRequest(request)?.operation === 'mutation';
}

export type HandlePubSubPublishOptions = {
  /**
   * When true, `request.variables` are already coerced (stitch backbone
   * `variableValues`). Skip a second `getVariableValues` so custom scalars that
   * reject their own output still resolve `$args` topic strings.
   */
  variablesAlreadyCoerced?: boolean;
};

/**
 * Walk a Mutation result and fire `@pubsubPublish`. Used by the stitch
 * plan/execute publisher callback (fusion attaches it via
 * {@link wrapExecutorWithPubsubPublish}).
 */
export function handleResultWithPubSubPublish(
  schema: GraphQLSchema,
  metadata: Map<string, Map<string, PubsubPublishMetadata>>,
  request: ExecutionRequest,
  result: ExecutionResult,
  inject: InjectPubSubPublishKeysResult = {
    document: request.document,
    didInject: false,
    keyAliasPrefix: '__pubsubPublishKey_',
    typenameAlias: '__pubsubPublishTypename',
  },
  options?: HandlePubSubPublishOptions,
) {
  if (!isMutationRequest(request) || result.data == null) {
    return result;
  }

  const pubsub = (request.context as { pubsub?: PubSubLike } | undefined)?.pubsub;
  if (pubsub != null && metadata.size) {
    const operation = getOperationASTFromRequest(request) as OperationDefinitionNode | null;
    if (operation?.selectionSet) {
      const fragments: Record<string, FragmentDefinitionNode> = Object.create(null);
      for (const def of request.document.definitions) {
        if (def.kind === Kind.FRAGMENT_DEFINITION) {
          fragments[def.name.value] = def;
        }
      }

      let requestForWalk = request;
      let variableValuesForCollect: any = {
        coerced: (request.variables ?? {}) as Record<string, unknown>,
        sources: Object.create(null),
      };
      let variableValuesForArgs: unknown = request.variables ?? {};
      let resolveFieldArgs = false;

      if (metadataNeedsFieldArgs(metadata)) {
        if (options?.variablesAlreadyCoerced) {
          const flatCoerced = (request.variables ?? {}) as Record<string, unknown>;
          variableValuesForCollect = {
            coerced: flatCoerced,
            sources: Object.create(null),
          };
          variableValuesForArgs = flatCoerced;
          resolveFieldArgs = true;
        } else {
          const coercedVariables = getVariableValues(
            schema,
            operation.variableDefinitions || [],
            request.variables || {},
          );
          const normalized = coerceGetVariableValuesResult(coercedVariables);
          if (!('errors' in normalized)) {
            const flatCoerced = normalized.variableValues.coerced as Record<string, unknown>;
            // collectFields / @include/@skip need defaults applied like execution.
            requestForWalk = { ...request, variables: flatCoerced };
            variableValuesForCollect = {
              coerced: flatCoerced,
              sources: normalized.variableValues.sources ?? Object.create(null),
            };
            variableValuesForArgs = variableValuesForGetArgumentValues(normalized);
            resolveFieldArgs = true;
          }
        }
      }

      // Publish walks the original client document so injected aliases are not
      // treated as publish fields; values still carry injected keys for stubs.
      const walkDocument = inject.didInject
        ? { ...requestForWalk, document: request.document }
        : requestForWalk;

      publishAlongResult(
        {
          schema,
          fragments,
          variableValuesForCollect,
          variableValuesForArgs,
          resolveFieldArgs,
          metadata,
          pubsub,
          request: walkDocument,
          injectCtx: {
            keyAliasPrefix: inject.keyAliasPrefix,
            typenameAlias: inject.typenameAlias,
          },
        },
        result.data as Record<string, unknown>,
      );
    }
  }

  if (!inject.didInject) {
    return result;
  }
  // Strip injected aliases even when `pubsub` was absent so clients never see
  // gateway-only key aliases.
  return {
    ...result,
    data: stripInjectedPubSubKeys(result.data, {
      didInject: true,
      keyAliasPrefix: inject.keyAliasPrefix,
      typenameAlias: inject.typenameAlias,
      schema,
      document: inject.document,
      operationName: request.operationName,
    }) as ExecutionResult['data'],
  };
}

function createStitchPublishResultCallback(
  schema: GraphQLSchema,
  metadata: Map<string, Map<string, PubsubPublishMetadata>>,
): StitchPublishResultFn {
  return ({ data, publish, requestDocument, operationName, context, variableValues }) => {
    const pubsub = (context as { pubsub?: PubSubLike } | undefined)?.pubsub;
    if (pubsub == null || !metadata.size) {
      return;
    }
    const request: ExecutionRequest = {
      document: requestDocument,
      operationName: operationName ?? undefined,
      context,
      variables: variableValues,
    };
    // Publish only; backbone execute strips injected aliases after the callback.
    handleResultWithPubSubPublish(
      schema,
      metadata,
      request,
      { data },
      {
        document: requestDocument,
        didInject: false,
        keyAliasPrefix: publish.keyAliasPrefix,
        typenameAlias: publish.typenameAlias,
      },
      { variablesAlreadyCoerced: true },
    );
  };
}

/**
 * Wrap a unified-graph executor so Mutation results fire `@pubsubPublish`.
 * No-op when the schema has no such directive.
 *
 * Publish is owned by the stitch plan/execute path: plan injects keys and
 * records descriptors; execute invokes the attached publisher callback then
 * strips aliases. This wrap only attaches that callback onto the caller's
 * context instance via {@link setStitchPublishResult} (no clone, no post-executor walk).
 */
export function wrapExecutorWithPubsubPublish(schema: GraphQLSchema, executor: Executor): Executor {
  const entityResolutionMap = buildPubSubEntityResolutionMap(schema);
  const metadata = getPubsubPublishMetadata(schema, entityResolutionMap);
  if (!metadata.size) {
    return executor;
  }
  const publishCallback = createStitchPublishResultCallback(schema, metadata);

  return function pubsubPublishExecutor(request) {
    const context = request.context;
    if (context == null || typeof context !== 'object') {
      return executor(request);
    }
    const pubsub = (context as { pubsub?: PubSubLike }).pubsub;
    // No pubsub: leave context untouched (no publish callback, no strip).
    if (pubsub == null) {
      return executor(request);
    }

    // Attach on the caller's context (Symbol when extensible, WeakMap fallback
    // when frozen) so private-field class instances keep their identity.
    setStitchPublishResult(context, publishCallback);
    return executor(request);
  };
}
