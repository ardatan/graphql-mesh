// Overlapping executes that reuse one context object need execution-scoped
// storage; AsyncLocalStorage is the Node primitive for that isolation.
// eslint-disable-next-line import/no-nodejs-modules
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  defaultFieldResolver,
  defaultTypeResolver,
  getArgumentValues,
  getDirectiveValues,
  getNamedType,
  getOperationAST,
  getVariableValues,
  GraphQLError,
  GraphQLIncludeDirective,
  GraphQLSkipDirective,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isUnionType,
  Kind,
  TypeInfo,
  versionInfo,
  visit,
  visitWithTypeInfo,
  type FragmentDefinitionNode,
  type GraphQLField,
  type GraphQLFieldResolver,
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type GraphQLTypeResolver,
  type SelectionSetNode,
} from 'graphql';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import type { MeshPlugin } from '@graphql-mesh/types';
import { coerceGetVariableValuesResult } from '@graphql-tools/utils';
import { createRateLimiter, getBucketKey, parseWindowMs, rateLimitCallCost } from './bucket.js';
import { createRateLimitConfigGetter } from './directive-adapter.js';
import { getExecutionDocument, RateLimitExpansionError } from './execution-document.js';
import { resolveBucketIdentity } from './identity.js';
import { buildInterpolatorData, defaultIdentify } from './interpolation.js';
import type { RateLimitDirectiveArgs, RateLimitPluginOptions } from './options.js';
import { getResponsePath } from './response-path.js';
import {
  decideNestedPreflight,
  rulesReadArguments,
  ruleUsesParent,
  selectRateLimitRule,
} from './rules.js';

type RateLimitParentType = GraphQLObjectType | GraphQLInterfaceType;

export type {
  IdentifyFn,
  RateLimitConfig,
  RateLimitMaxFn,
  RateLimitPluginOptions,
  RateLimitPredicate,
} from './options.js';
export {
  decideNestedPreflight,
  isRateLimitPredicateTrue,
  normalizeRateLimitPredicateTemplate,
  ruleUsesParent,
  selectRateLimitRule,
} from './rules.js';

export default function useMeshRateLimit({
  config = [],
  cache,
}: RateLimitPluginOptions): MeshPlugin<any> {
  // Mesh-owned limiter (Redis atomic adapter or get/set). Adapt Mesh templates
  // here so a synthetic identifier argument never reaches messages.
  const checkRateLimit = createRateLimiter(cache);
  const getRateLimitRules = createRateLimitConfigGetter(config);
  const wrappedSchemas = new WeakSet<GraphQLSchema>();
  // Share once-per-execution context-only admit/deny between nested preflight
  // and the resolver wrapper (abstract selections defer in preflight). Scoped
  // via AsyncLocalStorage so overlapping executes that reuse one context object
  // cannot share admissions.
  type ContextOnlyState = {
    admitted: Set<string>;
    denied: Map<string, GraphQLError>;
    inflight: Map<string, Promise<GraphQLError | undefined>>;
    // Response paths of objects selected through an interface. GraphQL.js
    // resolves nested fields with the runtime object parentType, so the
    // wrapper cannot rely on info.parentType to see the interface selection.
    // Preflight stores candidate return interfaces on the index-stripped path.
    // The executed field then records the interface that actually ran on the
    // path that keeps list indices, so sibling list items cannot overwrite
    // each other.
    returnedInterfaceTypes: Map<string, Map<string, GraphQLInterfaceType>>;
    executedReturnedInterfaceTypes: Map<string, Map<string, GraphQLInterfaceType>>;
    // Runtime object type at each executed response path. Fragment matching
    // uses this so an inactive occurrence cannot lend its interface condition
    // to a field that ran through a different selection.
    executedRuntimeTypes: Map<string, GraphQLObjectType>;
    // Execution fallbacks. Unconfigured fields must keep the caller's
    // fieldResolver, and abstract values must reuse one type decision.
    fieldResolver?: GraphQLFieldResolver<unknown, unknown>;
    typeResolver?: GraphQLTypeResolver<unknown, unknown>;
    resolvedTypes: WeakMap<object, Map<string, unknown>>;
  };
  const executionStates = new WeakMap<object, ContextOnlyState>();
  const contextOnlyAls = new AsyncLocalStorage<ContextOnlyState>();

  function createContextOnlyState(): ContextOnlyState {
    return {
      admitted: new Set(),
      denied: new Map(),
      inflight: new Map(),
      returnedInterfaceTypes: new Map(),
      executedReturnedInterfaceTypes: new Map(),
      executedRuntimeTypes: new Map(),
      resolvedTypes: new WeakMap(),
    };
  }

  function rememberResolvedType(
    state: ContextOnlyState,
    value: object,
    abstractName: string,
    resolved: unknown,
  ): void {
    let byType = state.resolvedTypes.get(value);
    if (!byType) {
      byType = new Map();
      state.resolvedTypes.set(value, byType);
    }
    byType.set(abstractName, resolved);
  }

  function memoizeResolvedType<T>(
    state: ContextOnlyState | undefined,
    value: unknown,
    abstractName: string,
    resolve: () => T,
  ): T {
    if (!state || value == null || typeof value !== 'object') {
      return resolve();
    }
    const cached = state.resolvedTypes.get(value)?.get(abstractName);
    if (cached !== undefined || state.resolvedTypes.get(value)?.has(abstractName)) {
      return cached as T;
    }
    const resolved = resolve();
    if (resolved != null && typeof (resolved as { then?: unknown }).then === 'function') {
      return Promise.resolve(resolved).then(result => {
        rememberResolvedType(state, value, abstractName, result);
        return result;
      }) as T;
    }
    rememberResolvedType(state, value, abstractName, resolved);
    return resolved;
  }

  function markContextOnlyAdmitted(key: string): void {
    contextOnlyAls.getStore()?.admitted.add(key);
  }

  /**
   * Drop list indices / list markers so matching list items share one
   * context-only result. Keep string response keys (including aliases) so
   * distinct locations stay distinct. Works for both runtime info paths
   * (`users.0.secret`) and document paths from {@link getResponsePath}
   * (`users.@.secret` or `users.secret`).
   */
  function normalizeResponseAncestry(path: ReadonlyArray<string | number>): string[] {
    return path.filter((part): part is string => typeof part === 'string' && part !== '@');
  }

  function contextOnlyShareKey(
    fieldName: string,
    bucketKey: string,
    cost: unknown,
    responsePath: ReadonlyArray<string | number>,
    max: unknown,
  ): string {
    // Include resolved max so a looser admit cannot cover a stricter sibling
    // (arg-dependent maxFn / when on the same inherited bucket).
    return JSON.stringify([
      fieldName,
      bucketKey,
      String(cost ?? 1),
      normalizeResponseAncestry(responsePath),
      String(max ?? ''),
    ]);
  }

  function objectPathKey(path: ReadonlyArray<string | number>): string {
    return JSON.stringify(normalizeResponseAncestry(path));
  }

  /** Keep list indices so each list item owns its executed interface. */
  function indexedObjectPathKey(path: ReadonlyArray<string | number>): string {
    return JSON.stringify(path.filter(part => part !== '@'));
  }

  function interfaceMap(
    store: Map<string, Map<string, GraphQLInterfaceType>> | undefined,
    path: ReadonlyArray<string | number>,
  ): Map<string, GraphQLInterfaceType> {
    const key = objectPathKey(path);
    let current = store?.get(key);
    if (!current) {
      current = new Map();
      store?.set(key, current);
    }
    return current;
  }

  function recordReturnedInterface(
    field: GraphQLField<unknown, unknown>,
    responsePath: ReadonlyArray<string | number>,
  ): void {
    const named = getNamedType(field.type);
    if (isInterfaceType(named)) {
      interfaceMap(contextOnlyAls.getStore()?.returnedInterfaceTypes, responsePath).set(
        named.name,
        named,
      );
    }
  }

  function recordExecutedReturnedInterface(
    field: GraphQLField<unknown, unknown>,
    responsePath: ReadonlyArray<string | number>,
  ): void {
    const named = getNamedType(field.type);
    if (!isInterfaceType(named)) {
      return;
    }
    const store = contextOnlyAls.getStore()?.executedReturnedInterfaceTypes;
    if (!store) {
      return;
    }
    store.set(indexedObjectPathKey(responsePath), new Map([[named.name, named]]));
  }

  function selectionIncluded(
    selection: { directives?: ReadonlyArray<unknown> },
    variableValues: GraphQLResolveInfo['variableValues'],
  ): boolean {
    const node = selection as Parameters<typeof getDirectiveValues>[1];
    if (getDirectiveValues(GraphQLSkipDirective, node, variableValues)?.if === true) {
      return false;
    }
    if (getDirectiveValues(GraphQLIncludeDirective, node, variableValues)?.if === false) {
      return false;
    }
    return true;
  }

  function objectMatchesTypeCondition(
    schema: GraphQLSchema,
    runtimeType: GraphQLObjectType,
    typeName: string,
  ): boolean {
    if (runtimeType.name === typeName) {
      return true;
    }
    const named = schema.getType(typeName);
    if (isInterfaceType(named)) {
      return runtimeType.getInterfaces().some(iface => iface.name === typeName);
    }
    if (isUnionType(named)) {
      return named.getTypes().some(member => member.name === runtimeType.name);
    }
    return false;
  }

  function possibleObjectTypes(
    schema: GraphQLSchema,
    type: GraphQLNamedType | null | undefined,
  ): GraphQLObjectType[] {
    if (!type) {
      return [];
    }
    if (isObjectType(type)) {
      return [type];
    }
    if (isInterfaceType(type) || isUnionType(type)) {
      return [...schema.getPossibleTypes(type)];
    }
    return [];
  }

  async function resolveAbstractObjectType(
    schema: GraphQLSchema,
    named: GraphQLNamedType,
    value: unknown,
    context: unknown,
    info: GraphQLResolveInfo,
  ): Promise<GraphQLObjectType | undefined> {
    if (!isInterfaceType(named) && !isUnionType(named)) {
      return undefined;
    }
    const state = contextOnlyAls.getStore();
    const resolveType = named.resolveType ?? state?.typeResolver ?? defaultTypeResolver;
    const resolved = await memoizeResolvedType(state, value, named.name, () =>
      resolveType(value as never, context, info, named),
    );
    const resolvedName =
      typeof resolved === 'string'
        ? resolved
        : ((resolved as { name?: string } | null | undefined)?.name ?? undefined);
    const found = resolvedName ? schema.getType(resolvedName) : undefined;
    return isObjectType(found) ? found : undefined;
  }

  async function recordRuntimeObjectTypes(
    schema: GraphQLSchema,
    field: GraphQLField<unknown, unknown>,
    result: unknown,
    responsePath: ReadonlyArray<string | number>,
    context: unknown,
    info: GraphQLResolveInfo,
  ): Promise<void> {
    const store = contextOnlyAls.getStore()?.executedRuntimeTypes;
    if (!store || result == null) {
      return;
    }
    const recordValue = async (
      value: unknown,
      path: ReadonlyArray<string | number>,
      type: GraphQLOutputType,
    ): Promise<void> => {
      if (value == null) {
        return;
      }
      let current = type;
      while (isNonNullType(current)) {
        current = current.ofType;
      }
      if (isListType(current)) {
        if (!Array.isArray(value)) {
          return;
        }
        await Promise.all(
          value.map((item, index) => recordValue(item, [...path, index], current.ofType)),
        );
        return;
      }
      if (typeof value !== 'object') {
        return;
      }
      const named = getNamedType(current);
      let objectType: GraphQLObjectType | undefined;
      if (isObjectType(named)) {
        objectType = named;
      } else {
        objectType = await resolveAbstractObjectType(schema, named, value, context, info);
      }
      if (objectType) {
        store.set(indexedObjectPathKey(path), objectType);
      }
    };
    await recordValue(result, responsePath, field.type);
  }

  function activeInterfaceConditions(
    info: GraphQLResolveInfo,
    runtimeType: GraphQLObjectType,
  ): GraphQLInterfaceType[] {
    const store = contextOnlyAls.getStore();
    const responsePath = responsePathFromInfo(info.path);
    const parentKeys = responsePath.filter((part): part is string => typeof part === 'string');
    const fieldKey = parentKeys.pop();
    if (!fieldKey) {
      return [];
    }
    const rootType = info.schema.getRootType(info.operation.operation);
    if (!rootType) {
      return [];
    }
    const selected = new Map<string, GraphQLInterfaceType>();
    const fragments = info.fragments;

    type SelectionScope = {
      selectionSet: SelectionSetNode;
      enclosing: GraphQLInterfaceType[];
    };

    let remainingSelections = 10_000;
    const seenSpreads = new Set<string>();
    const takeSelection = (node: SelectionSetNode['selections'][number]): void => {
      remainingSelections -= 1;
      if (remainingSelections < 0) {
        throw new RateLimitExpansionError(node);
      }
    };

    const visitScopes = (
      scopes: SelectionScope[],
      path: ReadonlyArray<string | number>,
      currentType: GraphQLObjectType,
      onField: (
        selection: SelectionScope['selectionSet']['selections'][number],
        scope: SelectionScope,
      ) => void,
    ): void => {
      const visit = (selectionSet: SelectionSetNode, enclosing: GraphQLInterfaceType[]): void => {
        for (const selection of selectionSet.selections) {
          takeSelection(selection);
          if (!selectionIncluded(selection, info.variableValues)) {
            continue;
          }
          if (selection.kind === Kind.FIELD) {
            onField(selection, { selectionSet, enclosing });
            continue;
          }
          if (selection.kind === Kind.INLINE_FRAGMENT) {
            const typeName = selection.typeCondition?.name.value;
            if (typeName && !objectMatchesTypeCondition(info.schema, currentType, typeName)) {
              continue;
            }
            const named = typeName ? info.schema.getType(typeName) : undefined;
            const nextEnclosing =
              named && isInterfaceType(named) ? [...enclosing, named] : enclosing;
            visit(selection.selectionSet, nextEnclosing);
            continue;
          }
          if (selection.kind === Kind.FRAGMENT_SPREAD) {
            const fragment = fragments[selection.name.value] as FragmentDefinitionNode | undefined;
            if (!fragment) {
              continue;
            }
            const spreadKey = JSON.stringify([
              selection.name.value,
              path,
              currentType.name,
              enclosing.map(iface => iface.name),
            ]);
            if (seenSpreads.has(spreadKey)) {
              continue;
            }
            seenSpreads.add(spreadKey);
            if (
              !objectMatchesTypeCondition(
                info.schema,
                currentType,
                fragment.typeCondition.name.value,
              )
            ) {
              continue;
            }
            const named = info.schema.getType(fragment.typeCondition.name.value);
            const nextEnclosing =
              named && isInterfaceType(named) ? [...enclosing, named] : enclosing;
            visit(fragment.selectionSet, nextEnclosing);
          }
        }
      };
      for (const scope of scopes) {
        visit(scope.selectionSet, scope.enclosing);
      }
    };

    const childScopesForField = (
      scopes: SelectionScope[],
      responseKey: string,
      path: ReadonlyArray<string | number>,
      currentType: GraphQLObjectType,
    ): SelectionScope[] => {
      const next: SelectionScope[] = [];
      visitScopes(scopes, path, currentType, (selection, scope) => {
        if (selection.kind !== Kind.FIELD || !selection.selectionSet) {
          return;
        }
        const key = selection.alias?.value ?? selection.name.value;
        if (key === responseKey) {
          // Fragment conditions apply to the selection set that contains the
          // field. Nested fields start a new enclosing list.
          next.push({ selectionSet: selection.selectionSet, enclosing: [] });
        }
      });
      return next;
    };

    // Walk the executed response path, keeping every list index. A missing
    // element type is not replaced with the parent object's type.
    let scopes: SelectionScope[] = [{ selectionSet: info.operation.selectionSet, enclosing: [] }];
    let path: Array<string | number> = [];
    let currentType: GraphQLObjectType | undefined = rootType;
    for (let index = 0; index < responsePath.length - 1; index++) {
      const part = responsePath[index];
      if (typeof part === 'number') {
        path = [...path, part];
        if (typeof responsePath[index + 1] === 'number') {
          continue;
        }
        currentType = store?.executedRuntimeTypes.get(indexedObjectPathKey(path));
        continue;
      }
      if (!currentType) {
        return [...selected.values()];
      }
      scopes = childScopesForField(scopes, part, path, currentType);
      path = [...path, part];
      if (typeof responsePath[index + 1] === 'number') {
        continue;
      }
      currentType =
        index === responsePath.length - 2
          ? runtimeType
          : store?.executedRuntimeTypes.get(indexedObjectPathKey(path));
    }
    if (!currentType || scopes.length === 0) {
      return [...selected.values()];
    }
    visitScopes(scopes, path, runtimeType, (selection, scope) => {
      if (selection.kind !== Kind.FIELD) {
        return;
      }
      const key = selection.alias?.value ?? selection.name.value;
      if (key !== fieldKey) {
        return;
      }
      for (const iface of scope.enclosing) {
        selected.set(iface.name, iface);
      }
    });
    return [...selected.values()];
  }

  function executedReturnedInterfaces(
    parentPath: ReadonlyArray<string | number>,
  ): Map<string, GraphQLInterfaceType> | undefined {
    const store = contextOnlyAls.getStore();
    if (!store) {
      return undefined;
    }
    const path = [...parentPath];
    for (;;) {
      const executed = store.executedReturnedInterfaceTypes.get(indexedObjectPathKey(path));
      if (executed) {
        return executed;
      }
      if (path.length === 0 || typeof path[path.length - 1] !== 'number') {
        break;
      }
      path.pop();
    }
    return store.returnedInterfaceTypes.get(objectPathKey(parentPath));
  }

  function selectedInterfaceTypes(
    info: GraphQLResolveInfo,
    runtimeType: GraphQLObjectType,
  ): GraphQLInterfaceType[] {
    const selected = new Map<string, GraphQLInterfaceType>();
    // GraphQL 17 intersects object and interface parents to never after this
    // guard, so read the interface through a widened value.
    if (isInterfaceType(info.parentType)) {
      const parentInterface = info.parentType as unknown as GraphQLInterfaceType;
      selected.set(parentInterface.name, parentInterface);
    }
    const parentPath = responsePathFromInfo(info.path).slice(0, -1);
    for (const iface of executedReturnedInterfaces(parentPath)?.values() ?? []) {
      selected.set(iface.name, iface);
    }
    for (const iface of activeInterfaceConditions(info, runtimeType)) {
      selected.set(iface.name, iface);
    }
    return [...selected.values()].filter(iface =>
      runtimeType.getInterfaces().some(implemented => implemented.name === iface.name),
    );
  }

  function declaredObjectTypesAlongPath(
    schema: GraphQLSchema,
    document: ReturnType<typeof getExecutionDocument>,
    path: readonly (string | number)[],
    operationName: string | undefined,
  ): Array<readonly GraphQLNamedType[]> {
    const types: Array<readonly GraphQLNamedType[]> = [];
    let node: any = document;
    const operation = getOperationAST(document, operationName);
    let parents: GraphQLNamedType[] = [];
    const root = operation ? schema.getRootType(operation.operation) : undefined;
    if (root) {
      parents = [root];
    }
    types.push(parents);
    for (const part of path) {
      node = node?.[part];
      if (node?.kind === 'Field') {
        const fieldName = node.name.value as string;
        const returns = new Map<string, GraphQLNamedType>();
        for (const parent of parents) {
          const owners =
            isObjectType(parent) || isInterfaceType(parent)
              ? [parent]
              : isUnionType(parent)
                ? [...parent.getTypes()]
                : [];
          for (const owner of owners) {
            const field = owner.getFields()[fieldName];
            if (!field) {
              continue;
            }
            const named = getNamedType(field.type);
            returns.set(named.name, named);
          }
        }
        parents = returns.size > 0 ? [...returns.values()] : parents;
        types.push(parents);
      }
    }
    return types;
  }

  function fragmentConditionsCanExclude(
    schema: GraphQLSchema,
    objectTypes: ReadonlyArray<readonly GraphQLNamedType[]>,
    ancestors: ReadonlyArray<unknown>,
  ): boolean {
    let depth = 0;
    for (const ancestor of ancestors) {
      if (ancestor == null || Array.isArray(ancestor)) {
        continue;
      }
      const kind = (ancestor as { kind?: string }).kind;
      if (kind === 'Field') {
        depth += 1;
        continue;
      }
      if (kind !== 'InlineFragment') {
        continue;
      }
      const typeName = (ancestor as { typeCondition?: { name?: { value?: string } } }).typeCondition
        ?.name?.value;
      if (!typeName) {
        continue;
      }
      const possible = (objectTypes[depth] ?? []).flatMap(type =>
        possibleObjectTypes(schema, type),
      );
      if (
        possible.length === 0 ||
        possible.some(objectType => !objectMatchesTypeCondition(schema, objectType, typeName))
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Direct rules on every interface this object implements for `fieldName`.
   * Interface selections still consume these ceilings even when the concrete
   * field defines its own (possibly looser) rule.
   */
  function interfaceCeilingsForField(
    schema: GraphQLSchema,
    type: GraphQLObjectType,
    fieldName: string,
  ): Array<{ rules: RateLimitDirectiveArgs[]; bucketType: GraphQLInterfaceType }> {
    const ceilings: Array<{ rules: RateLimitDirectiveArgs[]; bucketType: GraphQLInterfaceType }> =
      [];
    for (const iface of type.getInterfaces()) {
      const ifaceField = iface.getFields()[fieldName];
      if (!ifaceField) {
        continue;
      }
      const rules = getRateLimitRules(schema, iface, ifaceField);
      if (rules) {
        ceilings.push({ rules, bucketType: iface });
      }
    }
    return ceilings;
  }

  /**
   * Run a context-only bucket check once per key for this execution. Denied
   * results propagate to every sibling path; admitted keys skip re-check.
   */
  async function shareContextOnlyCheck(
    key: string,
    run: () => Promise<GraphQLError | undefined>,
  ): Promise<GraphQLError | undefined> {
    const state = contextOnlyAls.getStore();
    if (!state) {
      return run();
    }
    const denied = state.denied.get(key);
    if (denied) {
      return denied;
    }
    if (state.admitted.has(key)) {
      return undefined;
    }
    let pending = state.inflight.get(key);
    if (!pending) {
      pending = (async () => {
        try {
          const error = await run();
          if (error) {
            state.denied.set(key, error);
          } else {
            state.admitted.add(key);
          }
          return error;
        } finally {
          state.inflight.delete(key);
        }
      })();
      state.inflight.set(key, pending);
    }
    return pending;
  }

  /**
   * Primary ruleset for a field: concrete (or current type) wins; inherit from
   * an interface only when the concrete field has no rate-limit rules.
   *
   * `bucketType` is the type coordinate used in bucket keys: the concrete type
   * when rules are direct, or the interface when rules are inherited. Inherited
   * rules pool one quota across implementing types.
   *
   * When a concrete field has its own rules, interface rules are an extra
   * ceiling on interface selections (see `interfaceCeilingsForField`), not a
   * replacement that can loosen the interface cap.
   */
  function effectiveRateLimitRules(
    schema: GraphQLSchema,
    type: RateLimitParentType,
    field: GraphQLField<unknown, unknown>,
  ):
    | {
        rules: RateLimitDirectiveArgs[];
        bucketType: RateLimitParentType;
      }
    | undefined {
    const direct = getRateLimitRules(schema, type, field);
    if (direct) {
      return { rules: direct, bucketType: type };
    }
    if (!isObjectType(type)) {
      return undefined;
    }
    for (const iface of type.getInterfaces()) {
      const ifaceField = iface.getFields()[field.name];
      if (!ifaceField) {
        continue;
      }
      const inherited = getRateLimitRules(schema, iface, ifaceField);
      if (inherited) {
        return { rules: inherited, bucketType: iface };
      }
    }
    return undefined;
  }

  /**
   * Nested enforcement is required whenever the field has a rate-limit rule.
   * Type-conditioned fragments defer preflight, so the wrapper must still run.
   */
  function needsNestedEnforcement(
    schema: GraphQLSchema,
    type: GraphQLObjectType,
    field: GraphQLField<unknown, unknown>,
  ): boolean {
    if (effectiveRateLimitRules(schema, type, field)) {
      return true;
    }
    for (const iface of type.getInterfaces()) {
      const ifaceField = iface.getFields()[field.name];
      if (!ifaceField) {
        continue;
      }
      if (getRateLimitRules(schema, iface, ifaceField)) {
        return true;
      }
    }
    return false;
  }

  // Envelop calls onExecute with the schema that will run. onSchemaChange is not
  // guaranteed when the plugin is registered after the schema is already set.
  function wrapNestedRateLimitedFields(schema: GraphQLSchema) {
    if (wrappedSchemas.has(schema)) {
      return;
    }
    wrappedSchemas.add(schema);
    for (const type of Object.values(schema.getTypeMap())) {
      if ((isInterfaceType(type) || isUnionType(type)) && type.resolveType) {
        const originalResolveType = type.resolveType;
        type.resolveType = (value, context, info, abstractType) =>
          memoizeResolvedType(contextOnlyAls.getStore(), value, abstractType.name, () =>
            originalResolveType(value, context, info, abstractType),
          );
      }
      if (!isObjectType(type) || type.name.startsWith('__')) {
        continue;
      }
      for (const field of Object.values(type.getFields())) {
        const enforce = needsNestedEnforcement(schema, type, field);
        const namedReturn = getNamedType(field.type);
        const returnsInterface = isInterfaceType(namedReturn);
        const returnsComposite =
          returnsInterface || isObjectType(namedReturn) || isUnionType(namedReturn);
        if (!enforce && !returnsComposite) {
          continue;
        }
        const originalResolve = field.resolve;
        field.resolve = async (parent, args, context, info) => {
          // Root fields are checked before execution, where the parent is the
          // operation root value. Nested fields only know their parent here.
          if (enforce && info.path.prev != null) {
            const error = await enforceResolvedField(parent, args, context, info);
            if (error) {
              throw error;
            }
          }
          const resolve =
            originalResolve ?? contextOnlyAls.getStore()?.fieldResolver ?? defaultFieldResolver;
          const result = await resolve(parent, args, context, info);
          const responsePath = responsePathFromInfo(info.path);
          if (returnsInterface) {
            recordExecutedReturnedInterface(field, responsePath);
          }
          if (returnsComposite) {
            await recordRuntimeObjectTypes(schema, field, result, responsePath, context, info);
          }
          return result;
        };
      }
    }
  }

  function runtimeParentType(
    schema: GraphQLSchema,
    info: GraphQLResolveInfo,
    parent: unknown,
  ): RateLimitParentType {
    if (isObjectType(info.parentType)) {
      return info.parentType;
    }
    // Interface / union selections keep the abstract parentType; prefer runtime.
    const typename =
      parent != null &&
      typeof parent === 'object' &&
      typeof (parent as { __typename?: unknown }).__typename === 'string'
        ? (parent as { __typename: string }).__typename
        : undefined;
    if (typename) {
      const runtime = schema.getType(typename);
      if (isObjectType(runtime)) {
        return runtime;
      }
    }
    return info.parentType as RateLimitParentType;
  }

  function rulesForResolvedField(
    schema: GraphQLSchema,
    info: GraphQLResolveInfo,
    parent: unknown,
  ):
    | {
        field: GraphQLField<unknown, unknown>;
        rules: RateLimitDirectiveArgs[];
        type: RateLimitParentType;
        bucketType: RateLimitParentType;
      }
    | undefined {
    const type = runtimeParentType(schema, info, parent);
    const field = type.getFields()[info.fieldName];
    if (!field) {
      return undefined;
    }
    const effective = effectiveRateLimitRules(schema, type, field);
    return effective
      ? { field, rules: effective.rules, type, bucketType: effective.bucketType }
      : undefined;
  }

  function responsePathFromInfo(path: GraphQLResolveInfo['path']): Array<string | number> {
    const parts: Array<string | number> = [];
    let current: GraphQLResolveInfo['path'] | undefined = path;
    while (current) {
      parts.push(current.key);
      current = current.prev;
    }
    return parts.reverse();
  }

  async function enforceResolvedField(
    parent: unknown,
    fieldArgs: Record<string, unknown>,
    context: unknown,
    info: GraphQLResolveInfo,
  ): Promise<GraphQLError | undefined> {
    const resolved = rulesForResolvedField(info.schema, info, parent);
    if (!resolved) {
      return undefined;
    }
    const interpolationType = isInterfaceType(resolved.bucketType)
      ? resolved.bucketType
      : resolved.type;
    const interpolationField = interpolationType.getFields()[info.fieldName] ?? resolved.field;
    const withoutParent = buildInterpolatorData(context, fieldArgs, {
      type: interpolationType,
      field: interpolationField,
    });
    const preflight = decideNestedPreflight(resolved.rules, context, fieldArgs, withoutParent);
    const data = buildInterpolatorData(context, fieldArgs, {
      root: parent,
      type: interpolationType,
      field: interpolationField,
    });
    // Select against the runtime parent type. Concrete skip/none must not drop
    // an interface ceiling on the same selection.
    const options =
      preflight.kind === 'none'
        ? undefined
        : preflight.kind === 'defer'
          ? selectRateLimitRule(resolved.rules, context, fieldArgs, data)
          : preflight.rule;
    // Bucket coordinate: interface name when rules are inherited, else runtime type.
    const fieldName = `${resolved.bucketType.name}.${info.fieldName}`;
    const responsePath = responsePathFromInfo(info.path);
    const enforceOne = async (
      ceilingFieldName: string,
      ceilingOptions: RateLimitDirectiveArgs,
      ceilingData: Record<string, unknown>,
      readOnly = false,
    ): Promise<GraphQLError | undefined> => {
      const ceilingIdentity = resolveBucketIdentity(
        ceilingOptions,
        context,
        fieldArgs,
        ceilingData,
      );
      const ceilingCost = rateLimitCallCost(fieldArgs, ceilingOptions.arrayLengthField);
      const ceilingMessage = String(
        stringInterpolator.parse(
          ceilingOptions.message ?? `Rate limit of "${ceilingFieldName}" exceeded`,
          ceilingData,
        ),
      );
      const runCheck = async (readOnly = false): Promise<GraphQLError | undefined> => {
        const error = await checkRateLimit(
          ceilingFieldName,
          { args: fieldArgs, context: ceilingIdentity.identifier },
          {
            ...ceilingOptions,
            max: Number(ceilingOptions.max),
            identityArgs: ceilingIdentity.identityArgs,
            message: ceilingMessage,
            readOnly,
          },
        );
        if (!error) {
          return undefined;
        }
        return new GraphQLError(error, {
          nodes: info.fieldNodes,
          path: responsePath,
          extensions: {
            http: {
              status: 429,
              ...(ceilingOptions.window
                ? { headers: { 'Retry-After': ceilingOptions.window } }
                : {}),
            },
          },
        });
      };
      if (!ruleUsesParent(ceilingOptions)) {
        const shareKey = contextOnlyShareKey(
          ceilingFieldName,
          getBucketKey(
            ceilingFieldName,
            ceilingIdentity.identifier,
            fieldArgs,
            ceilingIdentity.identityArgs,
            parseWindowMs(ceilingOptions.window),
          ),
          ceilingCost,
          responsePath,
          ceilingOptions.max,
        );
        if (readOnly) {
          const state = contextOnlyAls.getStore();
          const denied = state?.denied.get(shareKey);
          if (denied) {
            return new GraphQLError(denied.message, {
              nodes: info.fieldNodes,
              path: responsePath,
              extensions: denied.extensions,
            });
          }
          if (state?.admitted.has(shareKey)) {
            return undefined;
          }
          return runCheck(true);
        }
        const shared = await shareContextOnlyCheck(shareKey, () => runCheck(false));
        if (shared) {
          return new GraphQLError(shared.message, {
            nodes: info.fieldNodes,
            path: responsePath,
            extensions: shared.extensions,
          });
        }
        return undefined;
      }
      return runCheck(readOnly);
    };

    // Interface selections still consume the interface quota. A concrete rule
    // is an extra ceiling, not a way to loosen that cap. Detect the interface
    // from the declared selection path: runtime parentType is the object type.
    const pending: Array<{
      fieldName: string;
      options: RateLimitDirectiveArgs;
      data: Record<string, unknown>;
    }> = [];
    const selectedInterfaces = isObjectType(resolved.type)
      ? selectedInterfaceTypes(info, resolved.type)
      : [];
    if (selectedInterfaces.length > 0 && isObjectType(resolved.type)) {
      const selectedNames = new Set(selectedInterfaces.map(iface => iface.name));
      for (const ceiling of interfaceCeilingsForField(info.schema, resolved.type, info.fieldName)) {
        if (!selectedNames.has(ceiling.bucketType.name)) {
          continue;
        }
        if (ceiling.bucketType.name === resolved.bucketType.name) {
          continue;
        }
        const ifaceField = ceiling.bucketType.getFields()[info.fieldName];
        if (!ifaceField) {
          continue;
        }
        const ifaceWithoutParent = buildInterpolatorData(context, fieldArgs, {
          type: ceiling.bucketType,
          field: ifaceField,
        });
        const ifacePreflight = decideNestedPreflight(
          ceiling.rules,
          context,
          fieldArgs,
          ifaceWithoutParent,
        );
        if (ifacePreflight.kind === 'none') {
          continue;
        }
        const ifaceData = buildInterpolatorData(context, fieldArgs, {
          root: parent,
          type: ceiling.bucketType,
          field: ifaceField,
        });
        const ifaceOptions =
          ifacePreflight.kind === 'defer'
            ? selectRateLimitRule(ceiling.rules, context, fieldArgs, ifaceData)
            : ifacePreflight.rule;
        if (!ifaceOptions) {
          continue;
        }
        pending.push({
          fieldName: `${ceiling.bucketType.name}.${info.fieldName}`,
          options: ifaceOptions,
          data: ifaceData,
        });
      }
    }

    if (options) {
      pending.push({ fieldName, options, data });
    }
    // Check every applicable ceiling before charging any of them. A later
    // refusal must not leave an earlier interface debit behind.
    for (const ceiling of pending) {
      const preview = await enforceOne(ceiling.fieldName, ceiling.options, ceiling.data, true);
      if (preview) {
        return preview;
      }
    }
    for (const ceiling of pending) {
      const error = await enforceOne(ceiling.fieldName, ceiling.options, ceiling.data, false);
      if (error) {
        return error;
      }
    }
    return undefined;
  }

  return {
    onPluginInit({ plugins }) {
      // Append after every plugin registered so far (and any later siblings once
      // the init loop reaches them). This onExecute runs last and re-wraps
      // whatever executor won setExecuteFn, including useJIT replacements.
      plugins.push({
        onExecute({ args, setExecuteFn, executeFn }) {
          const state = executionStates.get(args) ?? createContextOnlyState();
          setExecuteFn(execArgs => {
            state.fieldResolver = execArgs.fieldResolver ?? defaultFieldResolver;
            const baseTypeResolver = execArgs.typeResolver ?? defaultTypeResolver;
            state.typeResolver = (value, context, info, abstractType) =>
              memoizeResolvedType(state, value, abstractType.name, () =>
                baseTypeResolver(value, context, info, abstractType),
              );
            return contextOnlyAls.run(state, () =>
              executeFn({ ...execArgs, typeResolver: state.typeResolver }),
            );
          });
        },
      });
    },
    onSchemaChange({ schema }) {
      wrapNestedRateLimitedFields(schema);
    },
    async onExecute({ args, setResultAndStopExecution }) {
      const { schema, document, contextValue: context, variableValues } = args;
      const contextOnlyState = createContextOnlyState();
      // Hand this invocation to the final executor by args identity. Do not
      // leave the store on the caller's async chain after the hook returns.
      executionStates.set(args, contextOnlyState);
      contextOnlyState.fieldResolver = args.fieldResolver ?? defaultFieldResolver;
      wrapNestedRateLimitedFields(schema);
      return contextOnlyAls.run(contextOnlyState, async () => {
        const operation = getOperationAST(document, args.operationName);
        if (!operation) {
          return;
        }
        const coercedVariables = coerceGetVariableValuesResult(
          getVariableValues(schema, operation.variableDefinitions ?? [], variableValues ?? {}),
        );
        if ('errors' in coercedVariables) {
          // Let execution report its own coercion errors without charging a bucket.
          return;
        }
        // GraphQL 17 also needs source metadata; GraphQL 16 accepts the flat map.
        const argumentVariables = (
          versionInfo.major >= 17
            ? coercedVariables.variableValues
            : coercedVariables.variableValues.coerced
        ) as Parameters<typeof getArgumentValues>[2];
        let executionDocument: ReturnType<typeof getExecutionDocument>;
        try {
          executionDocument = getExecutionDocument(document, operation, argumentVariables);
        } catch (error) {
          if (error instanceof RateLimitExpansionError) {
            setResultAndStopExecution({ errors: [error] });
            return;
          }
          throw error;
        }
        const typeInfo = new TypeInfo(schema);
        const checks: (() => Promise<GraphQLError | undefined>)[] = [];
        const seenFields = new Set<string>();
        visit(
          executionDocument,
          visitWithTypeInfo(typeInfo, {
            Field(node, _key, _parent, path, ancestors) {
              const type = typeInfo.getParentType();
              const field = typeInfo.getFieldDef();
              if (!type || !field) {
                return;
              }
              const responsePath = getResponsePath(
                schema,
                executionDocument,
                path,
                args.operationName,
              );
              // Record before the rules check: the interface-returning parent
              // field often has no quota of its own.
              recordReturnedInterface(field, responsePath);
              const rateLimitParent =
                isObjectType(type) || isInterfaceType(type)
                  ? (type as RateLimitParentType)
                  : undefined;
              const effective = rateLimitParent
                ? effectiveRateLimitRules(schema, rateLimitParent, field)
                : undefined;
              const rules =
                effective?.rules ??
                (rateLimitParent ? getRateLimitRules(schema, rateLimitParent, field) : undefined);
              if (!rules || !rateLimitParent) {
                return;
              }
              const bucketType = effective?.bucketType ?? rateLimitParent;
              const nested = ancestors.some(
                ancestor =>
                  ancestor != null &&
                  !Array.isArray(ancestor) &&
                  (ancestor as { kind?: string }).kind === 'Field',
              );
              // Defer only when a local fragment condition can exclude this
              // parent. A guaranteed match such as `... on Node` under a Node
              // field still stops an exhausted static quota before parent work.
              // Keep the guard before argument coercion for fragments that may
              // be inactive.
              if (
                nested &&
                fragmentConditionsCanExclude(
                  schema,
                  declaredObjectTypesAlongPath(schema, executionDocument, path, args.operationName),
                  ancestors,
                )
              ) {
                return;
              }
              // Interface argument defaults can differ from the executed
              // concrete defaults. Defer argument-dependent abstract rules and
              // keep early-stop for argument-free interface quotas.
              if (nested && isInterfaceType(rateLimitParent) && rulesReadArguments(rules)) {
                return;
              }
              const interpolationType = isInterfaceType(bucketType) ? bucketType : rateLimitParent;
              const interpolationField = interpolationType.getFields()[field.name] ?? field;
              const fieldArgs = getArgumentValues(field, node, argumentVariables);
              const data = buildInterpolatorData(context, fieldArgs, {
                root: args.rootValue,
                type: interpolationType,
                field: interpolationField,
              });
              let options: RateLimitDirectiveArgs | undefined;
              if (nested) {
                // Nested parents do not exist yet. Charge context-only rules once
                // here (including static interface quotas) so an exhausted nested
                // cap can stop the operation before parent resolvers run.
                const decision = decideNestedPreflight(rules, context, fieldArgs, data);
                if (decision.kind === 'defer' || decision.kind === 'none') {
                  return;
                }
                options = decision.rule;
              } else {
                options = selectRateLimitRule(rules, context, fieldArgs, data);
                if (!options) {
                  return;
                }
              }
              const { identifier, identityArgs } = resolveBucketIdentity(
                options,
                context,
                fieldArgs,
                data,
              );
              const fieldName = `${bucketType.name}.${field.name}`;
              // Capture argument effects without requiring JSON serializable scalar values.
              const cost = rateLimitCallCost(fieldArgs, options.arrayLengthField);
              const responseKey = JSON.stringify([
                responsePath,
                getBucketKey(
                  fieldName,
                  identifier,
                  fieldArgs,
                  identityArgs,
                  parseWindowMs(options.window),
                ),
                String(cost),
              ]);
              if (seenFields.has(responseKey)) {
                return;
              }
              seenFields.add(responseKey);
              const contextOnlyKey = contextOnlyShareKey(
                fieldName,
                getBucketKey(
                  fieldName,
                  identifier,
                  fieldArgs,
                  identityArgs,
                  parseWindowMs(options.window),
                ),
                cost,
                responsePath,
                options.max,
              );
              const message = String(
                stringInterpolator.parse(
                  options.message ?? `Rate limit of "${fieldName}" exceeded`,
                  data,
                ),
              );
              checks.push(async () => {
                const error = await checkRateLimit(
                  fieldName,
                  { args: fieldArgs, context: identifier },
                  {
                    ...options,
                    max: Number(options.max),
                    // An explicit identifier or identifyFn is the complete key. Only the
                    // default-viewer path appends identityArgs.
                    identityArgs,
                    message,
                  },
                );
                if (error) {
                  return new GraphQLError(error, {
                    nodes: [node],
                    path: responsePath,
                    extensions: {
                      http: {
                        status: 429,
                        ...(options.window ? { headers: { 'Retry-After': options.window } } : {}),
                      },
                    },
                  });
                }
                if (nested && !ruleUsesParent(options)) {
                  markContextOnlyAdmitted(contextOnlyKey);
                }
              });
            },
          }),
        );
        // Bucket queues serialize shared keys; independent checks run concurrently.
        // Promise.all retains visit order even if cache requests finish out of order.
        const errors = (await Promise.all(checks.map(check => check()))).filter(
          (error): error is GraphQLError => error !== undefined,
        );
        if (errors.length) {
          setResultAndStopExecution({ errors });
        }
      });
    },
    onContextBuilding({ extendContext }) {
      extendContext({
        rateLimiterFn: (fieldName, params, options) =>
          checkRateLimit(
            fieldName,
            { ...params, context: String(defaultIdentify(params.context)) },
            options,
          ),
      });
    },
  };
}
