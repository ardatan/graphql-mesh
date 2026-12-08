import type {
  FieldNode,
  FragmentDefinitionNode,
  GraphQLNamedType,
  GraphQLObjectType,
  GraphQLOutputType,
  GraphQLResolveInfo,
  GraphQLSchema,
  OperationDefinitionNode,
  SelectionNode,
  SelectionSetNode,
} from 'graphql';
import {
  getArgumentValues,
  getNamedType,
  getNullableType,
  GraphQLError,
  isAbstractType,
  isEnumType,
  isLeafType,
  isListType,
  isNonNullType,
  isObjectType,
  Kind,
} from 'graphql';
import {
  FIELD_SUBSCHEMA_MAP_SYMBOL,
  getGraphQLResolveInfo,
  getVariableValues,
  OBJECT_SUBSCHEMA_SYMBOL,
  UNPATHED_ERRORS_SYMBOL,
} from '@graphql-tools/delegate';
import {
  asGetArgumentValuesVariables,
  collectFields,
  getDefinedRootType,
  isDangerousObjectKey,
  shouldIncludeNode,
  type ExecutionResult,
} from '@graphql-tools/utils';
import { getHydratedSlotSource } from './execute/hydrateEventPayload.js';
import { resolveAbstractObjectTypeSync } from './execute/resolveAbstractType.js';
import {
  readRuntimeTypename,
  readStoredRuntimeTypename,
  RUNTIME_TYPENAME,
} from './execute/runtimeTypename.js';
import {
  copyPlanResolvedFields,
  isPlanResolvedField,
  PLAN_RESOLVED_KEYS,
} from './planResolvedFields.js';

/** Same key executeStitchPlan / rootProxy use for local Island root leaves. */
const LOCAL_ROOT_LEAF_KEYS = Symbol.for('graphql-tools.stitch.localRootLeafKeys');

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Keep ExternalObject annotations across projection (aliases / entity hops). */
function copyExternalObjectAnnotations(from: object, to: Record<string, any>): void {
  const src = from as any;
  if (OBJECT_SUBSCHEMA_SYMBOL in from) {
    Object.defineProperty(to, OBJECT_SUBSCHEMA_SYMBOL, {
      value: src[OBJECT_SUBSCHEMA_SYMBOL],
      writable: true,
      configurable: true,
    });
  }
  if (FIELD_SUBSCHEMA_MAP_SYMBOL in from) {
    Object.defineProperty(to, FIELD_SUBSCHEMA_MAP_SYMBOL, {
      value: src[FIELD_SUBSCHEMA_MAP_SYMBOL],
      writable: true,
      configurable: true,
    });
  }
  if (UNPATHED_ERRORS_SYMBOL in from) {
    Object.defineProperty(to, UNPATHED_ERRORS_SYMBOL, {
      value: src[UNPATHED_ERRORS_SYMBOL],
      writable: true,
      configurable: true,
    });
  }
  copyPlanResolvedFields(from, to);
}

/**
 * Fetch execution stamps OBJECT_SUBSCHEMA_SYMBOL onto every plain object,
 * including JSON-scalar payloads. Identity leaf serialize would otherwise
 * leak those symbols to clients — clone enumerable own keys only.
 */
function stripExternalAnnotationsForClient(value: any): any {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(stripExternalAnnotationsForClient);
  }
  if (
    !(OBJECT_SUBSCHEMA_SYMBOL in value) &&
    !(FIELD_SUBSCHEMA_MAP_SYMBOL in value) &&
    !(UNPATHED_ERRORS_SYMBOL in value) &&
    !(PLAN_RESOLVED_KEYS in value)
  ) {
    return value;
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const out = Object.create(null);
  for (const key of Object.keys(value as object)) {
    out[key] = stripExternalAnnotationsForClient((value as Record<string, any>)[key]);
  }
  return out;
}

function pushProjectionError(
  result: ExecutionResult,
  err: unknown,
  fieldNodes: FieldNode[],
  responsePath: ReadonlyArray<string | number>,
): void {
  if (result.errors == null) {
    (result as { errors?: GraphQLError[] }).errors = [];
  }
  const errors = result.errors as GraphQLError[];
  if (err instanceof GraphQLError) {
    errors.push(
      err.path?.length
        ? err
        : new GraphQLError(err.message, {
            nodes: err.nodes,
            path: responsePath.length ? [...responsePath] : undefined,
            originalError: err.originalError ?? err,
            extensions: err.extensions,
          }),
    );
  } else {
    errors.push(
      new GraphQLError(err instanceof Error ? err.message : String(err), {
        nodes: fieldNodes,
        path: responsePath.length ? [...responsePath] : undefined,
        originalError: err instanceof Error ? err : undefined,
      }),
    );
  }
}

/** List-item nullability: `[T]!` items may be null; `[T!]!` items may not. */
function listItemTypeIsNullable(fieldType: GraphQLOutputType | undefined): boolean {
  if (fieldType == null) {
    return true;
  }
  const listType = getNullableType(fieldType);
  if (!isListType(listType)) {
    return true;
  }
  return !isNonNullType(listType.ofType);
}

/**
 * Project execution data down to the client operation selection set.
 * Drops planning-only fields such as unrequested `__typename`.
 * Mutates `result.data` (and `result.errors` when projection fails).
 */
export function projectDataToOperation(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  result: ExecutionResult,
  /** Optional gateway context for function-valued field resolution. */
  contextValue?: any,
  /**
   * When true (root-proxy path), keep local Island root leaves gateway-internal
   * so graphql-js can serialize once. Direct executor clients pass false and
   * receive already-serialized wire values.
   */
  preserveLocalRootLeaves = false,
  /** Execution root (`execute` rootValue / published subscription envelope). */
  executionRoot?: unknown,
): void {
  const data = result.data as Record<string, any> | null | undefined;
  if (data == null) {
    return;
  }
  const rootType = getDefinedRootType(schema, operation.operation);
  const { fields } = collectFields(
    schema,
    fragments,
    getVariableValues(variableValues),
    rootType,
    operation.selectionSet,
  );
  // Prototype-safe record so absent keys cannot resolve through inheritance,
  // and valid aliases such as `constructor: name` keep their projected values.
  const projected = Object.create(null);
  const localRootLeafKeys =
    data != null && typeof data === 'object'
      ? ((data as any)[LOCAL_ROOT_LEAF_KEYS] as Set<string> | undefined)
      : undefined;
  const projectedLocalLeafKeys = localRootLeafKeys?.size ? new Set<string>() : undefined;
  let nonNullRootNulled = false;
  for (const [responseKey, fieldNodes] of fields) {
    if (!Object.prototype.hasOwnProperty.call(data, responseKey)) {
      continue;
    }
    const fieldNode = fieldNodes[0]!;
    const field = rootType.getFields()[fieldNode.name.value];
    const raw = data[responseKey];
    // Local Island root leaves: root proxies keep gateway-internal values
    // (graphql-js serialize once). Direct executor serializes here for clients.
    if (
      localRootLeafKeys?.has(responseKey) &&
      field != null &&
      isLeafType(getNamedType(field.type))
    ) {
      if (preserveLocalRootLeaves) {
        projected[responseKey] = raw;
        projectedLocalLeafKeys!.add(responseKey);
        continue;
      }
      // Fall through to projectValue with fromSubgraph=false so leaf serialize runs.
    }
    // Fetch-stamped root bags are fromSubgraph; local Island root leaves are not
    // (even when the bag also carries OBJECT_SUBSCHEMA from a sibling Fetch).
    const fromSubgraph =
      data != null &&
      typeof data === 'object' &&
      OBJECT_SUBSCHEMA_SYMBOL in data &&
      !localRootLeafKeys?.has(responseKey);
    try {
      projected[responseKey] = projectValue(
        schema,
        fragments,
        variableValues,
        field ? getNamedType(field.type) : undefined,
        fieldNodes,
        raw,
        result,
        fromSubgraph,
        data,
        field ?? null,
        contextValue,
        [responseKey],
        operation,
        rootType,
        executionRoot,
        field?.type,
      );
    } catch (err) {
      projected[responseKey] = null;
      if (field && isNonNullType(field.type)) {
        // Non-null root: entire data must be null (siblings are not preserved).
        nonNullRootNulled = true;
      }
      pushProjectionError(result, err, fieldNodes, [responseKey]);
    }
  }
  if (projectedLocalLeafKeys?.size) {
    Object.defineProperty(projected, LOCAL_ROOT_LEAF_KEYS, {
      value: projectedLocalLeafKeys,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  result.data = nonNullRootNulled ? null : projected;
}

/**
 * Serialize preserved local Island root leaves for pubsub flush without mutating
 * the client `result` (root-proxy still lets graphql-js serialize once). Direct
 * executor projections already store wire values, so this returns `result.data`
 * unchanged when no {@link LOCAL_ROOT_LEAF_KEYS} remain.
 */
export function completedDataForStitchPlanPublish(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  result: ExecutionResult,
): Record<string, unknown> | null | undefined {
  const data = result.data as Record<string, any> | null | undefined;
  if (data == null) {
    return data;
  }
  const localKeys = (data as any)[LOCAL_ROOT_LEAF_KEYS] as Set<string> | undefined;
  if (!localKeys?.size) {
    return data;
  }
  const rootType = getDefinedRootType(schema, operation.operation);
  const { fields } = collectFields(
    schema,
    fragments,
    getVariableValues(variableValues),
    rootType,
    operation.selectionSet,
  );
  const out: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(data)) {
    out[key] = data[key];
  }
  for (const [responseKey, fieldNodes] of fields) {
    if (!localKeys.has(responseKey) || !Object.prototype.hasOwnProperty.call(data, responseKey)) {
      continue;
    }
    const fieldNode = fieldNodes[0]!;
    const field = rootType.getFields()[fieldNode.name.value];
    if (!field || !isLeafType(getNamedType(field.type))) {
      continue;
    }
    try {
      out[responseKey] = serializeGatewayInternalLeaf(field.type, data[responseKey]);
    } catch {
      // Publish-only completion: do not mutate the client result (graphql-js
      // still serializes internal leaves). Null the field or whole data at the
      // nearest nullable boundary, matching GraphQL response nullability.
      out[responseKey] = null;
      if (isNonNullType(field.type)) {
        return null;
      }
    }
  }
  return out;
}

/**
 * Serialize a gateway-internal leaf (or list of leaves) for publish. Honors
 * non-null wrappers: null / serialize failures propagate to the nearest
 * nullable boundary. Nullable list items become null without failing the list.
 */
function serializeGatewayInternalLeaf(outputType: GraphQLOutputType, value: unknown): unknown {
  if (isNonNullType(outputType)) {
    const completed = serializeGatewayInternalLeaf(outputType.ofType, value);
    if (completed == null) {
      throw new TypeError('Cannot return null for non-nullable publish leaf');
    }
    return completed;
  }
  if (value == null) {
    return value;
  }
  if (isListType(outputType)) {
    if (!Array.isArray(value)) {
      return value;
    }
    return value.map(item => {
      try {
        return serializeGatewayInternalLeaf(outputType.ofType, item);
      } catch (err) {
        if (isNonNullType(outputType.ofType)) {
          throw err;
        }
        return null;
      }
    });
  }
  if (isLeafType(outputType)) {
    return outputType.serialize(value);
  }
  return value;
}

function projectValue(
  schema: GraphQLSchema,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  runtimeType: GraphQLNamedType | undefined,
  fieldNodes: FieldNode[],
  value: any,
  /** Execution result — projection errors are appended here. */
  result: ExecutionResult,
  /**
   * True when `value` came from a subgraph/ExternalObject payload (already wire
   * JSON). False/undefined for local resolver results that still need serialize.
   */
  fromSubgraph?: boolean,
  /** Parent object when resolving function-valued fields (defaultFieldResolver). */
  parent?: Record<string, any>,
  /** Field config for argument coercion when invoking function-valued fields. */
  fieldConfig?: { args?: readonly any[]; type: GraphQLOutputType } | null,
  /** Gateway context for function-valued field resolution. */
  contextValue?: any,
  /** Response path for function-throw errors. */
  responsePath: ReadonlyArray<string | number> = [],
  /** Operation for complete resolver info during sync abstract fallback. */
  operation?: OperationDefinitionNode,
  /** Parent output type for complete resolver info during sync abstract fallback. */
  parentType?: GraphQLNamedType,
  /** Execution root for resolveType / isTypeOf (`info.rootValue`). */
  executionRoot?: unknown,
  /**
   * Declared GraphQL output type of the field (e.g. `[Node!]!`). Kept stable
   * across list-item recursion so type resolvers that inspect `info.returnType`
   * still see the list wrapper.
   */
  declaredReturnType?: GraphQLOutputType,
): any {
  if (value == null) {
    return value;
  }
  if (Array.isArray(value)) {
    // Advance the output type one list level so [[Item!]] nullability is
    // checked against Item!, not the outer list's item type.
    const listType = fieldConfig?.type != null ? getNullableType(fieldConfig.type) : undefined;
    const itemFieldConfig =
      listType != null && isListType(listType)
        ? { ...fieldConfig!, type: listType.ofType }
        : fieldConfig;
    const declared = declaredReturnType ?? fieldConfig?.type;
    return value.map((item, index) => {
      const itemPath = [...responsePath, index];
      try {
        return projectValue(
          schema,
          fragments,
          variableValues,
          runtimeType,
          fieldNodes,
          item,
          result,
          fromSubgraph,
          parent,
          itemFieldConfig,
          contextValue,
          itemPath,
          operation,
          parentType,
          executionRoot,
          declared,
        );
      } catch (err) {
        if (!listItemTypeIsNullable(fieldConfig?.type)) {
          throw err;
        }
        pushProjectionError(result, err, fieldNodes, itemPath);
        return null;
      }
    });
  }
  // Function-valued fields: resolve like defaultFieldResolver with
  // parent/args/context/info rather than invoking with no context.
  if (typeof value === 'function') {
    const fieldNode = fieldNodes[0];
    let args: Record<string, any> = {};
    if (fieldConfig && fieldNode) {
      try {
        args = getArgumentValues(
          fieldConfig as any,
          fieldNode,
          asGetArgumentValuesVariables(variableValues),
        );
      } catch {
        args = {};
      }
    }
    const info = {
      fieldName: fieldNode?.name.value ?? responsePath.at(-1),
      fieldNodes,
      returnType: fieldConfig?.type,
      schema,
      variableValues,
      path: undefined,
    };
    try {
      value =
        parent != null
          ? value.call(parent, args, contextValue, info)
          : value(args, contextValue, info);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new GraphQLError(message, {
        nodes: fieldNodes,
        path: responsePath.length ? responsePath : undefined,
        originalError: err instanceof Error ? err : undefined,
      });
    }
    if (value == null) {
      return value;
    }
    // Local function results are not subgraph wire values.
    fromSubgraph = false;
  }
  // Leaf scalars first — Date/Buffer/etc. are typeof 'object' but must serialize
  // (otherwise `{...date}` becomes `{}` and odata DateTime fields go empty).
  // Enums: @inaccessible values stripped from the API schema (ANONYMOUS) must
  // null out. Subgraph JSON usually already sends the enum *name* string — keep
  // it when present on the schema; do not re-serialize names through
  // `serialize` (object-valued enums throw → null). Local resolver / internal
  // object values still go through serialize → name.
  if (runtimeType && isLeafType(runtimeType)) {
    if (isEnumType(runtimeType)) {
      if (fromSubgraph && typeof value === 'string') {
        return runtimeType.getValue(value) ? value : null;
      }
      try {
        return runtimeType.serialize(value);
      } catch {
        return null;
      }
    }
    // Subgraph JSON is already wire-format for primitives. Local custom
    // scalars (e.g. EpochMillis number → ISO) must serialize for direct
    // executor clients; builtins remain identity via serialize.
    if (fromSubgraph) {
      if (typeof value === 'string' || typeof value === 'boolean') {
        return value;
      }
      if (typeof value === 'number' && runtimeType.name !== 'ID') {
        return value;
      }
    }
    try {
      return stripExternalAnnotationsForClient(runtimeType.serialize(value));
    } catch (err) {
      // Subgraph wire passthrough is the early `fromSubgraph` branch above.
      // Local Island failures must surface — do not leak rejected primitives.
      if (!fromSubgraph) {
        // Locate before nullability propagation so the failing leaf path is kept.
        throw new GraphQLError(err instanceof Error ? err.message : String(err), {
          nodes: fieldNodes,
          path: responsePath.length ? [...responsePath] : undefined,
          originalError: err instanceof Error ? err : undefined,
        });
      }
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        return value;
      }
      return null;
    }
  }
  if (typeof value !== 'object') {
    return value;
  }
  // Non-plain objects (Date, Buffer, ObjectId, …) with unknown/missing leaf type:
  // do not spread into `{}` — prefer serialize when we have a leaf, else ISO/string.
  if (!isPlainObject(value) && !Array.isArray(value)) {
    if (value instanceof Date) {
      return value.toISOString();
    }
    if (typeof (value as any).toJSON === 'function') {
      try {
        return (value as any).toJSON();
      } catch {
        /* fall through */
      }
    }
    return value;
  }

  let objectType: GraphQLObjectType | undefined;
  if (isObjectType(runtimeType)) {
    objectType = runtimeType;
  } else if (isAbstractType(runtimeType) && readStoredRuntimeTypename(value) != null) {
    // Prefer the private runtime stamp over a client alias that reused the
    // `__typename` response key (e.g. `__typename: label` writing "Alice").
    const t = schema.getType(readStoredRuntimeTypename(value)!);
    if (isObjectType(t)) {
      objectType = t;
    } else if (t == null) {
      return null;
    }
  } else if (isAbstractType(runtimeType) && typeof value.__typename === 'string') {
    const t = schema.getType(value.__typename);
    if (isObjectType(t)) {
      objectType = t;
    } else if (t == null) {
      // Concrete type removed from the API schema (@inaccessible) - null the
      // abstract field value (e.g. Foo resolving to inaccessible Baz).
      return null;
    }
    // else: __typename is still an interface (@interfaceObject) - project
    // via projectInterfaceObjectValue below.
  } else if (isAbstractType(runtimeType)) {
    // Sync resolveType / isTypeOf fallback. Async resolvers are observed and
    // ignored here; typeless values fall through to interface projection.
    // Build a path-bearing info stub so resolvers that read `info.path` (or
    // siblings) do not throw during projection.
    let path: { prev: any; key: string | number; typename: string | undefined } | undefined;
    for (const key of responsePath) {
      path = { prev: path, key, typename: undefined };
    }
    objectType = resolveAbstractObjectTypeSync(
      schema,
      runtimeType,
      value,
      contextValue,
      getGraphQLResolveInfo({
        schema,
        fragments,
        variableValues,
        fieldNodes,
        fieldName: fieldNodes[0]?.name.value ?? '',
        returnType: declaredReturnType ?? fieldConfig?.type ?? runtimeType,
        parentType: (parentType as GraphQLObjectType | undefined) ?? (runtimeType as any),
        path,
        rootValue: executionRoot,
        operation,
      } as any)!,
    );
  } else if (typeof value.__typename === 'string') {
    const t = schema.getType(value.__typename);
    if (isObjectType(t)) {
      objectType = t;
    }
  }

  const selectionSet: SelectionSetNode = {
    kind: Kind.SELECTION_SET,
    selections: fieldNodes.flatMap(fieldNode => fieldNode.selectionSet?.selections ?? []),
  };
  if (!selectionSet.selections.length) {
    // Leaf field - return scalar/object as-is without __typename injection noise
    const { __typename: _t, ...rest } = value as Record<string, any>;
    if (Object.keys(rest).length) {
      copyExternalObjectAnnotations(value, rest);
      return rest;
    }
    return value;
  }

  // @interfaceObject responses may keep the interface name as __typename
  // (NodeWithName / Account). Typeless abstracts that still lack a concrete
  // type after sync resolveType/isTypeOf (and any async stamp before
  // projection) project interface fields the same way: selected leaves stay
  // available. Subscription NonNull abstract roots still error earlier via
  // event stamping when no concrete type can be established.
  if (!objectType && isAbstractType(runtimeType)) {
    return projectInterfaceObjectValue(
      schema,
      fragments,
      variableValues,
      runtimeType,
      selectionSet,
      value,
      result,
      contextValue,
      responsePath,
      operation,
      // Interface-object path: child fields are owned by the abstract type, not
      // the enclosing field's parent (e.g. Query for viewer.subject).
      runtimeType,
      executionRoot,
    );
  }
  if (!objectType) {
    const { __typename: _t, ...rest } = value as Record<string, any>;
    copyExternalObjectAnnotations(value, rest);
    return rest;
  }

  const { fields } = collectFields(
    schema,
    fragments,
    getVariableValues(variableValues),
    objectType,
    selectionSet,
  );
  const projected = Object.create(null);
  for (const [responseKey, nestedFieldNodes] of fields) {
    const nestedFieldNode = nestedFieldNodes[0]!;
    if (nestedFieldNode.name.value === '__typename') {
      const runtimeTn = readRuntimeTypename(value as Record<string, unknown>);
      projected[responseKey] =
        (typeof value[responseKey] === 'string' ? value[responseKey] : undefined) ??
        runtimeTn ??
        objectType.name;
      continue;
    }
    const field = objectType.getFields()[nestedFieldNode.name.value];
    if (
      !Object.prototype.hasOwnProperty.call(value, responseKey) &&
      !Object.prototype.hasOwnProperty.call(value, nestedFieldNode.name.value)
    ) {
      // GraphQL completion: unresolved nullable fields become null (e.g.
      // Book.author when the id-key hop returned null for that entity).
      if (field && !isNonNullType(field.type)) {
        projected[responseKey] = null;
      }
      continue;
    }
    const raw = Object.prototype.hasOwnProperty.call(value, responseKey)
      ? value[responseKey]
      : value[nestedFieldNode.name.value];
    // Plan-resolved Island leaves on a Fetch-stamped parent must still serialize.
    const fromSubgraph =
      OBJECT_SUBSCHEMA_SYMBOL in value && !isPlanResolvedField(value, responseKey);
    const nestedPath = [...responsePath, responseKey];
    try {
      projected[responseKey] = projectValue(
        schema,
        fragments,
        variableValues,
        field ? getNamedType(field.type) : undefined,
        nestedFieldNodes,
        raw,
        result,
        fromSubgraph,
        value,
        field ?? null,
        contextValue,
        nestedPath,
        operation,
        objectType,
        executionRoot,
        field?.type,
      );
    } catch (err) {
      // Nullable nested field: null only this key so siblings (e.g. viewer.name)
      // survive. Non-null bubbles to the parent response position.
      if (field && isNonNullType(field.type)) {
        throw err;
      }
      projected[responseKey] = null;
      pushProjectionError(result, err, nestedFieldNodes, nestedPath);
    }
  }
  // Abstract parent fields need __typename for graphql-js resolveType even when
  // the client selection only used inline fragments (no explicit __typename).
  // Non-enumerable so JSON/direct-executor responses do not leak it when the
  // client did not select `__typename`.
  if (
    isAbstractType(runtimeType) &&
    !Object.prototype.hasOwnProperty.call(projected, '__typename')
  ) {
    Object.defineProperty(projected, '__typename', {
      value: readRuntimeTypename(value as Record<string, unknown>) ?? objectType.name,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  // Local (non-ExternalObject) parents still need unselected own props for
  // downstream resolvers (e.g. `_id` for inherited Node.id). Keep them
  // non-enumerable so direct-executor clients only see selected schema fields
  // (e.g. do not leak `internalNotes`).
  if (!(OBJECT_SUBSCHEMA_SYMBOL in value)) {
    const fieldMap = objectType.getFields();
    for (const key of Object.keys(value as object)) {
      if (fieldMap[key] != null) {
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(projected, key) && !isDangerousObjectKey(key)) {
        Object.defineProperty(projected, key, {
          value: (value as Record<string, any>)[key],
          enumerable: false,
          writable: true,
          configurable: true,
        });
      }
    }
  }
  copyExternalObjectAnnotations(value, projected);
  return projected;
}

/**
 * Project a value whose runtime __typename is still an interface (federation
 * @interfaceObject). Include interface fields; skip concrete-typed fragments
 * unless the value carries a matching concrete __typename.
 */
function projectInterfaceObjectValue(
  schema: GraphQLSchema,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  abstractType: NonNullable<ReturnType<typeof getNamedType>>,
  selectionSet: SelectionSetNode,
  value: Record<string, any>,
  result: ExecutionResult,
  contextValue?: any,
  responsePath: ReadonlyArray<string | number> = [],
  operation?: OperationDefinitionNode,
  /** Type that owns child fields (the abstract / interface object type). */
  parentType?: GraphQLNamedType,
  executionRoot?: unknown,
): Record<string, any> {
  const projected = Object.create(null);
  const abstractFields =
    isAbstractType(abstractType) && 'getFields' in abstractType
      ? (abstractType as any).getFields()
      : {};
  const fieldParentType = parentType ?? abstractType;

  const applyField = (fieldNode: FieldNode) => {
    const responseKey = fieldNode.alias?.value ?? fieldNode.name.value;
    const hasResponseKey = Object.prototype.hasOwnProperty.call(value, responseKey);
    const hasFieldName = Object.prototype.hasOwnProperty.call(value, fieldNode.name.value);
    if (fieldNode.name.value === '__typename') {
      projected[responseKey] =
        readRuntimeTypename(value) ??
        (typeof value.__typename === 'string' ? value.__typename : undefined) ??
        abstractType.name;
      return;
    }
    if (!hasResponseKey && !hasFieldName) {
      return;
    }
    const field = abstractFields[fieldNode.name.value];
    // Prefer an aliased response key. Only fall back to the schema field when
    // the `__typename` slot still holds the private runtime discriminator (not
    // a hydrated alias such as `__typename: title` with English "Account").
    let raw = hasResponseKey ? value[responseKey] : value[fieldNode.name.value];
    if (
      responseKey === '__typename' &&
      fieldNode.name.value !== '__typename' &&
      getHydratedSlotSource(value, responseKey) == null &&
      typeof raw === 'string' &&
      (value as Record<PropertyKey, unknown>)[RUNTIME_TYPENAME] === raw &&
      hasFieldName
    ) {
      raw = value[fieldNode.name.value];
    }
    const fromSubgraph =
      OBJECT_SUBSCHEMA_SYMBOL in value && !isPlanResolvedField(value, responseKey);
    const nestedPath = [...responsePath, responseKey];
    try {
      projected[responseKey] = projectValue(
        schema,
        fragments,
        variableValues,
        field?.type != null ? getNamedType(field.type as GraphQLOutputType) : undefined,
        [fieldNode],
        raw,
        result,
        fromSubgraph,
        value,
        field ?? null,
        contextValue,
        nestedPath,
        operation,
        fieldParentType,
        executionRoot,
        field?.type as GraphQLOutputType | undefined,
      );
    } catch (err) {
      if (field?.type != null && isNonNullType(field.type as GraphQLOutputType)) {
        throw err;
      }
      projected[responseKey] = null;
      pushProjectionError(result, err, [fieldNode], nestedPath);
    }
  };

  const varsForDirectives = getVariableValues(variableValues);

  for (const sel of selectionSet.selections) {
    if (!shouldIncludeNode(varsForDirectives, sel)) {
      continue;
    }
    if (sel.kind === Kind.FIELD) {
      applyField(sel);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      const cond = sel.typeCondition?.name.value;
      if (!cond || cond === abstractType.name) {
        for (const nested of sel.selectionSet.selections) {
          if (nested.kind === Kind.FIELD && shouldIncludeNode(varsForDirectives, nested)) {
            applyField(nested);
          }
        }
      } else if (value.__typename === cond) {
        for (const nested of sel.selectionSet.selections) {
          if (nested.kind === Kind.FIELD && shouldIncludeNode(varsForDirectives, nested)) {
            applyField(nested);
          }
        }
      } else if (!value.__typename && cond) {
        // Subgraph omitted __typename; still project concrete-fragment fields
        // that are present on the value (union intersection / provides cases).
        const concrete = schema.getType(cond);
        if (
          isObjectType(concrete) &&
          isAbstractType(abstractType) &&
          schema.isSubType(abstractType, concrete)
        ) {
          for (const nested of sel.selectionSet.selections) {
            if (nested.kind !== Kind.FIELD || !shouldIncludeNode(varsForDirectives, nested)) {
              continue;
            }
            const key = nested.alias?.value ?? nested.name.value;
            if (key in value || nested.name.value in value) {
              applyField(nested);
            }
          }
        }
      }
      // Concrete fragment with interface-object __typename: omit (no match).
    } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments[sel.name.value];
      if (!fragment) {
        continue;
      }
      const cond = fragment.typeCondition.name.value;
      if (cond === abstractType.name || value.__typename === cond) {
        for (const nested of fragment.selectionSet.selections) {
          if (nested.kind === Kind.FIELD && shouldIncludeNode(varsForDirectives, nested)) {
            applyField(nested);
          }
        }
      } else if (!value.__typename) {
        const concrete = schema.getType(cond);
        if (
          isObjectType(concrete) &&
          isAbstractType(abstractType) &&
          schema.isSubType(abstractType, concrete)
        ) {
          for (const nested of fragment.selectionSet.selections) {
            if (nested.kind !== Kind.FIELD || !shouldIncludeNode(varsForDirectives, nested)) {
              continue;
            }
            const key = nested.alias?.value ?? nested.name.value;
            if (key in value || nested.name.value in value) {
              applyField(nested);
            }
          }
        }
      }
    }
  }
  copyExternalObjectAnnotations(value, projected);
  return projected;
}

/** @internal test helper */
export function selectionHasAbstractTypes(
  schema: GraphQLSchema,
  selectionSet: SelectionSetNode,
  parentType: GraphQLObjectType,
  fragments: Record<string, FragmentDefinitionNode>,
  seen = new Set<string>(),
): boolean {
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      if (!selection.selectionSet) {
        continue;
      }
      const field = parentType.getFields()[selection.name.value];
      if (!field) {
        continue;
      }
      const named = getNamedType(field.type);
      if (isAbstractType(named)) {
        return true;
      }
      if (isObjectType(named)) {
        const key = `${named.name}:${selection.name.value}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        if (selectionHasAbstractTypes(schema, selection.selectionSet, named, fragments, seen)) {
          return true;
        }
      }
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      const typeName = selection.typeCondition?.name.value;
      if (typeName) {
        const t = schema.getType(typeName);
        if (isAbstractType(t)) {
          return true;
        }
        if (
          isObjectType(t) &&
          selectionHasAbstractTypes(schema, selection.selectionSet, t, fragments, seen)
        ) {
          return true;
        }
      } else if (
        selectionHasAbstractTypes(schema, selection.selectionSet, parentType, fragments, seen)
      ) {
        return true;
      }
    } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments[selection.name.value];
      if (!fragment) {
        continue;
      }
      const t = schema.getType(fragment.typeCondition.name.value);
      if (isAbstractType(t)) {
        return true;
      }
      if (
        isObjectType(t) &&
        selectionHasAbstractTypes(schema, fragment.selectionSet, t, fragments, seen)
      ) {
        return true;
      }
    }
  }
  return false;
}

void (null as unknown as SelectionNode);
