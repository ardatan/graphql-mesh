import {
  defaultTypeResolver,
  getDirectiveValues,
  getNamedType,
  getOperationAST,
  GraphQLIncludeDirective,
  GraphQLSkipDirective,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isUnionType,
  Kind,
  type FragmentDefinitionNode,
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import { RateLimitExpansionError } from './execution-document.js';
import type { getExecutionDocument } from './execution-document.js';
import {
  rateLimitStateFromContext,
  responsePathFromInfo,
  type ExecutionStateHelpers,
  type RateLimitExecutionScope,
} from './execution-state.js';

export function selectionIncluded(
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

export function objectMatchesTypeCondition(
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

export function possibleObjectTypes(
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

export function declaredObjectTypesAlongPath(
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
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions ?? []) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }
  for (const part of path) {
    node = node?.[part];
    if (node?.kind === 'InlineFragment' || node?.kind === 'FragmentSpread') {
      const typeName =
        node.kind === 'InlineFragment'
          ? node.typeCondition?.name?.value
          : fragments.get(node.name.value)?.typeCondition.name.value;
      if (typeName) {
        // Resolve the next field in the fragment's selection scope. Looking it
        // up on the outer interface misses fields declared only on that scope.
        parents = parents
          .flatMap(type => possibleObjectTypes(schema, type))
          .filter(type => objectMatchesTypeCondition(schema, type, typeName));
      }
      continue;
    }
    if (node?.kind === 'Field') {
      const fieldName = node.name.value as string;
      const returns = new Map<string, GraphQLNamedType>();
      for (const parent of parents) {
        const owners =
          isObjectType(parent) || isInterfaceType(parent)
            ? [parent, ...possibleObjectTypes(schema, parent)]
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
      // An undeclared field does not keep the parent type. Empty means the
      // return type is unknown, so preflight must defer.
      parents = returns.size > 0 ? [...returns.values()] : [];
      types.push(parents);
    }
  }
  return types;
}

export function fragmentConditionsCanExclude(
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
    const possible = (objectTypes[depth] ?? []).flatMap(type => possibleObjectTypes(schema, type));
    if (
      possible.length === 0 ||
      possible.some(objectType => !objectMatchesTypeCondition(schema, objectType, typeName))
    ) {
      return true;
    }
  }
  return false;
}

export function createSelectionHelpers(
  scope: RateLimitExecutionScope,
  state: ExecutionStateHelpers,
  stateKey: symbol,
) {
  const stateFromContext = (context: unknown) => rateLimitStateFromContext(context, stateKey);
  const {
    memoizeResolvedType,
    indexedObjectPathKey,
    objectPathKey,
    wrapListOccurrence,
    unwrapListOccurrence,
  } = state;

  function wrapAbstractOccurrence(
    type: GraphQLOutputType,
    value: unknown,
    context: unknown,
  ): unknown {
    const named = getNamedType(type);
    if (!isInterfaceType(named) && !isUnionType(named)) {
      return value;
    }
    return wrapListOccurrence(stateFromContext(context), value);
  }
  async function resolveAbstractObjectType(
    schema: GraphQLSchema,
    named: GraphQLNamedType,
    value: unknown,
    context: unknown,
    info: GraphQLResolveInfo,
    occurrence: ReadonlyArray<string | number>,
  ): Promise<GraphQLObjectType | undefined> {
    if (!isInterfaceType(named) && !isUnionType(named)) {
      return undefined;
    }
    const state = stateFromContext(context);
    // Call the original resolver. The schema wrapper keys by info.path, which
    // is the list field while recording items, not the item occurrence.
    const originalResolveType = scope.originalResolveTypes.get(named) ?? named.resolveType;
    const target = unwrapListOccurrence(state, value);
    const resolved = await memoizeResolvedType(state, occurrence, named.name, value, () => {
      if (originalResolveType) {
        return originalResolveType(target as never, context, info, named);
      }
      // The execution typeResolver memoizes by occurrence. Pass the proxy so a
      // repeated object does not reuse the previous list item's decision.
      if (state?.typeResolver) {
        return state.typeResolver(value, context, info, named);
      }
      return defaultTypeResolver(target as never, context, info, named);
    });
    const resolvedName =
      typeof resolved === 'string'
        ? resolved
        : ((resolved as { name?: string } | null | undefined)?.name ?? undefined);
    const found = resolvedName ? schema.getType(resolvedName) : undefined;
    return isObjectType(found) ? found : undefined;
  }

  async function listItems(value: unknown): Promise<unknown[] | undefined> {
    if (value == null || typeof value === 'string') {
      return undefined;
    }
    if (Array.isArray(value)) {
      return value;
    }
    // Leave async iterables intact. The executor streams them and closes the
    // original iterator on abort.
    if (typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
      return undefined;
    }
    if (typeof (value as Iterable<unknown>)[Symbol.iterator] === 'function') {
      return [...(value as Iterable<unknown>)];
    }
    return undefined;
  }

  async function materializeCompositeResult(
    type: GraphQLOutputType,
    value: unknown,
    context: unknown,
  ): Promise<unknown> {
    if (value == null) {
      return value;
    }
    let current = type;
    while (isNonNullType(current)) {
      current = current.ofType;
    }
    if (!isListType(current)) {
      return wrapAbstractOccurrence(current, value, context);
    }
    const items = await listItems(value);
    if (!items) {
      return value;
    }
    // Visit sparse slots too. Array.map skips holes, and a missing entry then
    // throws before the executor sees the list.
    // Do not wait for every item. A pending promise must not block a ready
    // sibling whose nested resolver can already run.
    return Array.from({ length: items.length }, (_, index) => {
      const item = items[index];
      if (item != null && typeof (item as { then?: unknown }).then === 'function') {
        const pending = Promise.resolve(item).then(
          value => materializeCompositeResult(current.ofType, value, context),
          error => Promise.reject(error),
        );
        pending.catch(() => undefined);
        return pending;
      }
      const pending = materializeCompositeResult(current.ofType, item, context).catch(error => {
        const rejected = Promise.reject(error);
        rejected.catch(() => undefined);
        return rejected;
      });
      return pending;
    });
  }

  function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> & {
    initialCount?: number;
  } {
    return (
      value != null &&
      typeof value === 'object' &&
      typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function'
    );
  }

  function wrapStreamedCompositeResult(
    schema: GraphQLSchema,
    field: GraphQLField<unknown, unknown>,
    result: AsyncIterable<unknown> & { initialCount?: number },
    responsePath: ReadonlyArray<string | number>,
    valueType: GraphQLOutputType,
    context: unknown,
    info: GraphQLResolveInfo,
  ): AsyncIterable<unknown> & { initialCount?: number } {
    const itemType = listItemType(valueType);
    // A manual iterator forwards return() immediately. An async generator would
    // queue cancellation behind a pending pull.
    const wrapped = {
      initialCount: result.initialCount,
      [Symbol.asyncIterator]() {
        const iterator = result[Symbol.asyncIterator]();
        let index = 0;
        let closed = false;
        return {
          async next() {
            if (closed) {
              return { done: true, value: undefined };
            }
            try {
              const next = await iterator.next();
              if (closed) {
                return { done: true, value: undefined };
              }
              if (next.done) {
                closed = true;
                return { done: true, value: undefined };
              }
              const itemIndex = index;
              index += 1;
              // A rejected item value is an item error. Awaiting it would reject
              // next() and hide later valid items. Read the producer result
              // without writing back, because that result may be frozen.
              const prepareItem = async (raw: unknown) => {
                let value = raw;
                if (value != null && typeof (value as { then?: unknown }).then === 'function') {
                  value = await value;
                }
                if (closed) {
                  return value;
                }
                const materialized = await materializeCompositeResult(itemType, value, context);
                const exposed = wrapNestedAsyncLists(
                  schema,
                  field,
                  materialized,
                  [...responsePath, itemIndex],
                  itemType,
                  context,
                  info,
                );
                // Record each nested item on its own. Waiting for every inner
                // item would hide a ready sibling that releases a slow one.
                return exposeRecordedComposite(
                  schema,
                  field,
                  exposed,
                  [...responsePath, itemIndex],
                  context,
                  info,
                  itemType,
                );
              };
              // Return the item promise itself. Awaiting it here would stop the
              // executor from pulling a later item that the first item needs.
              if (
                next.value != null &&
                typeof (next.value as { then?: unknown }).then === 'function'
              ) {
                const pending = Promise.resolve(next.value).then(prepareItem, error =>
                  Promise.reject(error),
                );
                pending.catch(() => undefined);
                return { done: false, value: pending };
              }
              return { done: false, value: await prepareItem(next.value) };
            } catch (error) {
              // The executor stops after a rejected pull and does not call
              // return(). Close the producer here, and keep this error if
              // cleanup also fails.
              if (!closed) {
                closed = true;
                try {
                  await iterator.return?.();
                } catch {
                  // Preserve the pull or preparation error.
                }
              }
              throw error;
            }
          },
          async return() {
            if (closed) {
              return { done: true, value: undefined };
            }
            closed = true;
            await iterator.return?.();
            return { done: true, value: undefined };
          },
          async throw(error: unknown) {
            closed = true;
            if (iterator.throw) {
              return iterator.throw(error);
            }
            throw error;
          },
        };
      },
    };
    return wrapped;
  }

  function wrapNestedAsyncLists(
    schema: GraphQLSchema,
    field: GraphQLField<unknown, unknown>,
    value: unknown,
    responsePath: ReadonlyArray<string | number>,
    valueType: GraphQLOutputType,
    context: unknown,
    info: GraphQLResolveInfo,
  ): unknown {
    if (value == null) {
      return value;
    }
    if (typeof (value as { then?: unknown }).then === 'function') {
      const pending = Promise.resolve(value).then(
        resolved =>
          wrapNestedAsyncLists(schema, field, resolved, responsePath, valueType, context, info),
        error => Promise.reject(error),
      );
      pending.catch(() => undefined);
      return pending;
    }
    let current = valueType;
    while (isNonNullType(current)) {
      current = current.ofType;
    }
    if (!isListType(current)) {
      return value;
    }
    if (isAsyncIterable(value)) {
      return wrapStreamedCompositeResult(
        schema,
        field,
        value,
        responsePath,
        current,
        context,
        info,
      );
    }
    if (!Array.isArray(value)) {
      return value;
    }
    return value.map((item, index) =>
      wrapNestedAsyncLists(
        schema,
        field,
        item,
        [...responsePath, index],
        current.ofType,
        context,
        info,
      ),
    );
  }

  function listItemType(type: GraphQLOutputType): GraphQLOutputType {
    let current = type;
    while (isNonNullType(current)) {
      current = current.ofType;
    }
    return isListType(current) ? current.ofType : current;
  }

  function exposeRecordedComposite(
    schema: GraphQLSchema,
    field: GraphQLField<unknown, unknown>,
    value: unknown,
    responsePath: ReadonlyArray<string | number>,
    context: unknown,
    info: GraphQLResolveInfo,
    valueType: GraphQLOutputType,
  ): unknown {
    if (value != null && typeof (value as { then?: unknown }).then === 'function') {
      const pending = Promise.resolve(value).then(
        resolved =>
          exposeRecordedComposite(schema, field, resolved, responsePath, context, info, valueType),
        error => Promise.reject(error),
      );
      pending.catch(() => undefined);
      return pending;
    }
    let current = valueType;
    while (isNonNullType(current)) {
      current = current.ofType;
    }
    if (Array.isArray(value) && isListType(current)) {
      return value.map((item, index) =>
        exposeRecordedComposite(
          schema,
          field,
          item,
          [...responsePath, index],
          context,
          info,
          current.ofType,
        ),
      );
    }
    const pending = recordRuntimeObjectTypes(
      schema,
      field,
      value,
      responsePath,
      context,
      info,
      valueType,
    ).then(() => value);
    pending.catch(() => undefined);
    return pending;
  }

  async function recordRuntimeObjectTypes(
    schema: GraphQLSchema,
    field: GraphQLField<unknown, unknown>,
    result: unknown,
    responsePath: ReadonlyArray<string | number>,
    context: unknown,
    info: GraphQLResolveInfo,
    valueType: GraphQLOutputType = field.type,
  ): Promise<void> {
    const store = stateFromContext(context)?.executedRuntimeTypes;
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
        const items = await listItems(value);
        if (!items) {
          return;
        }
        // Record in list order so each occurrence keeps the decision the
        // executor will replay. One item's type error stays on that index.
        // Record each item as it settles. A slow sibling must not hold back a
        // ready item whose nested resolver can already run.
        await Promise.all(
          items.map(async (item, index) => {
            try {
              await recordValue(await item, [...path, index], current.ofType);
            } catch {
              // Leave this index unrecorded.
            }
          }),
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
        try {
          objectType = await resolveAbstractObjectType(schema, named, value, context, info, path);
        } catch {
          // Leave this occurrence unrecorded. The stored failure is replayed
          // for the same occurrence proxy when the executor resolves it.
        }
      }
      if (objectType) {
        store.set(indexedObjectPathKey(path), objectType);
      }
    };
    await recordValue(result, responsePath, valueType);
  }

  function activeInterfaceConditions(
    info: GraphQLResolveInfo,
    runtimeType: GraphQLObjectType,
    context: unknown,
  ): GraphQLInterfaceType[] {
    const store = stateFromContext(context);
    const responsePath = responsePathFromInfo(info.path);
    const parentKeys = responsePath.filter((part): part is string => typeof part === 'string');
    const fieldKey = parentKeys.pop();
    if (!fieldKey) {
      return [];
    }
    const cacheKey = JSON.stringify([
      responsePath.filter(part => part !== '@' && typeof part !== 'number'),
      fieldKey,
      runtimeType.name,
      responsePath.map((_, index) => {
        const prefix = responsePath.slice(0, index + 1);
        return store?.executedRuntimeTypes.get(indexedObjectPathKey(prefix))?.name ?? '';
      }),
    ]);
    const cached = store?.interfaceConditionCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    const remember = (interfaces: GraphQLInterfaceType[]): GraphQLInterfaceType[] => {
      store?.interfaceConditionCache.set(cacheKey, interfaces);
      return interfaces;
    };
    const rootType = info.schema.getRootType(info.operation.operation);
    if (!rootType) {
      return remember([]);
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
        // The field resolver already knows the current list item's type.
        currentType =
          index === responsePath.length - 2
            ? runtimeType
            : store?.executedRuntimeTypes.get(indexedObjectPathKey(path));
        continue;
      }
      if (!currentType) {
        return remember([...selected.values()]);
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
      return remember([...selected.values()]);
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
    return remember([...selected.values()]);
  }

  function executedReturnedInterfaces(
    parentPath: ReadonlyArray<string | number>,
    context: unknown,
  ): Map<string, GraphQLInterfaceType> | undefined {
    const store = stateFromContext(context);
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
    context: unknown,
  ): GraphQLInterfaceType[] {
    const selected = new Map<string, GraphQLInterfaceType>();
    // GraphQL 17 intersects object and interface parents to never after this
    // guard, so read the interface through a widened value.
    if (isInterfaceType(info.parentType)) {
      const parentInterface = info.parentType as unknown as GraphQLInterfaceType;
      selected.set(parentInterface.name, parentInterface);
    }
    const parentPath = responsePathFromInfo(info.path).slice(0, -1);
    for (const iface of executedReturnedInterfaces(parentPath, context)?.values() ?? []) {
      selected.set(iface.name, iface);
    }
    for (const iface of activeInterfaceConditions(info, runtimeType, context)) {
      selected.set(iface.name, iface);
    }
    return [...selected.values()].filter(iface =>
      runtimeType.getInterfaces().some(implemented => implemented.name === iface.name),
    );
  }

  return {
    isAsyncIterable,
    materializeCompositeResult,
    listItemType,
    recordRuntimeObjectTypes,
    selectedInterfaceTypes,
    wrapNestedAsyncLists,
    wrapStreamedCompositeResult,
  };
}

export type SelectionHelpers = ReturnType<typeof createSelectionHelpers>;
