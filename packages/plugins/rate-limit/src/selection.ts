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
) {
  const als = scope.als;
  const { memoizeResolvedType, indexedObjectPathKey, objectPathKey } = state;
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
    const state = als.getStore();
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
    const store = als.getStore()?.executedRuntimeTypes;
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
    const store = als.getStore();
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
    const store = als.getStore();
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

  return {
    recordRuntimeObjectTypes,
    selectedInterfaceTypes,
  };
}

export type SelectionHelpers = ReturnType<typeof createSelectionHelpers>;
