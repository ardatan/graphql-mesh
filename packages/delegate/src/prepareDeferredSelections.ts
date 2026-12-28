import {
  defaultFieldResolver,
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type FragmentSpreadNode,
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type InlineFragmentNode,
  type OperationTypeNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import {
  getDefinedRootType,
  getRootTypeNames,
  memoize1,
  shouldIncludeNode,
} from '@graphql-tools/utils';
import { hasDeferDirective, shouldForwardDefer } from './finalizeGatewayRequest.js';
import { getCoercedVariableValues, getVariableValues } from './getCoercedVariableValues.js';
import { resolveSourceFieldName } from './resolveSourceFieldName.js';
import { type Subschema } from './Subschema.js';
import { type DelegationContext, type StitchingInfo } from './types.js';

const TYPENAME_FIELD: FieldNode = {
  kind: Kind.FIELD,
  name: { kind: Kind.NAME, value: '__typename' },
};

/** A field together with the type conditions of all fragments that enclose it. */
interface ConditionedField {
  field: FieldNode;
  types: readonly GraphQLNamedType[];
}

/** Everything selected on one object, looking through its fragments. */
interface ObjectFacts {
  /** Fields that are not under an active `@defer`. */
  immediate: ConditionedField[];
  /** Response key to field name, for the immediate and the deferred fields. */
  responseKeys: Map<string, string>;
  hasImmediateData: boolean;
}

/**
 * `finalizeGatewayRequest` removes the selections under a gateway-owned `@defer` from the
 * subgraph request, and the gateway resolves them after the first payload. That needs the
 * parent object, and a way to load the removed fields for it. This step makes sure of both:
 *
 * - When the gateway can load the fields later, it selects the keys for that (at least
 *   `__typename`) next to the deferred fragment.
 * - When it cannot, it drops the `@defer` directive, so the subgraph returns the fields with the
 *   parent. The gateway still delivers them in a later payload.
 *
 * It runs before the transforms, because the merge configuration uses the transformed names.
 */
export function prepareDeferredSelections(
  document: DocumentNode,
  delegationContext: DelegationContext<any>,
): DocumentNode {
  const { info, transformedSchema: schema, returnType } = delegationContext;
  if (info?.operation == null || !operationHasDefer(info)) {
    return document;
  }

  const subschema = delegationContext.subschema as Subschema;
  const stitchingInfo = info.schema?.extensions?.stitchingInfo as StitchingInfo | undefined;
  const variableValues = getCoercedVariableValues(info.variableValues) ?? {};
  const includeVariableValues = getVariableValues(info.variableValues);
  const forwardDefer = shouldForwardDefer(delegationContext);
  const isSubscription = info.operation.operation === 'subscription';
  const fragments: Record<string, FragmentDefinitionNode> = Object.create(null);
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments[definition.name.value] = definition;
    }
  }

  // Fields of another subschema are not loaded later for subscription events. Changing the request
  // would turn the error for a selection without data into a silent `null`.
  if (isSubscription && (forwardDefer || defersFieldOfAnotherSubschema())) {
    return document;
  }

  return {
    ...document,
    definitions: document.definitions.map(definition => {
      if (definition.kind === Kind.FRAGMENT_DEFINITION) {
        const type = schema.getType(definition.typeCondition.name.value);
        return type ? withSelectionSet(definition, type) : definition;
      }
      if (definition.kind !== Kind.OPERATION_DEFINITION) {
        return definition;
      }
      return {
        ...definition,
        selectionSet: {
          ...definition.selectionSet,
          selections: definition.selectionSet.selections.map(selection => {
            if (selection.kind !== Kind.FIELD || !selection.selectionSet) {
              return selection;
            }
            const type = getDelegatedType(definition.operation, selection);
            return type ? withSelectionSet(selection, type) : selection;
          }),
        },
      };
    }),
  };

  function getDelegatedType(
    operation: OperationTypeNode,
    rootField: FieldNode,
  ): GraphQLNamedType | undefined {
    return (
      schema.getType(getNamedType(returnType).name) ??
      getNamedType(getDefinedRootType(schema, operation).getFields()[rootField.name.value]?.type)
    );
  }

  function defersFieldOfAnotherSubschema(): boolean {
    return document.definitions.some(
      definition =>
        definition.kind === Kind.OPERATION_DEFINITION &&
        definition.selectionSet.selections.some(selection => {
          const type =
            selection.kind === Kind.FIELD && getDelegatedType(definition.operation, selection);
          return type && hasDeferredFieldOfAnotherSubschema(selection as FieldNode, type);
        }),
    );
  }

  function hasDeferredFieldOfAnotherSubschema(
    { selectionSet }: FieldNode,
    parentType: GraphQLNamedType,
  ): boolean {
    let found = false;
    walkFields(
      selectionSet?.selections ?? [],
      parentType,
      [parentType],
      ({ field, types, deferred }) => {
        const fieldName = field.name.value;
        if (found || fieldName === '__typename') {
          return;
        }
        const type = types[types.length - 1] ?? parentType;
        const fieldType = getNamedType(getFieldMap(type)?.[fieldName]?.type);
        found =
          (deferred &&
            getObjectTypes(type).some(
              objectType =>
                includesAllTypes(types, objectType) &&
                !objectType.getFields()[fieldName] &&
                isFieldOfAnySubschema(objectType.name, fieldName),
            )) ||
          (fieldType != null && hasDeferredFieldOfAnotherSubschema(field, fieldType));
      },
    );
    return found;
  }

  function isFieldOfAnySubschema(typeName: string, fieldName: string): boolean {
    const typeMaps = stitchingInfo?.mergedTypes[typeName]?.typeMaps.values() ?? [];
    return Array.from(typeMaps).some(typeMap => getFieldMap(typeMap[typeName])?.[fieldName]);
  }

  function withSelectionSet<TNode extends FieldNode | FragmentDefinitionNode>(
    node: TNode,
    type: GraphQLNamedType,
  ): TNode {
    const selectionSet = node.selectionSet!;
    let facts: ObjectFacts | undefined;
    const getFacts = () => (facts ??= collectObjectFacts(selectionSet, type));
    const selections = prepareSelections(selectionSet.selections, type, getFacts);
    return selections === selectionSet.selections
      ? node
      : { ...node, selectionSet: { ...selectionSet, selections } };
  }

  function prepareSelections(
    selections: readonly SelectionNode[],
    parentType: GraphQLNamedType,
    getFacts: () => ObjectFacts,
  ): readonly SelectionNode[] {
    const prepared: SelectionNode[] = [];
    let changed = false;
    for (const selection of selections) {
      if (selection.kind === Kind.FIELD) {
        const fieldType =
          selection.selectionSet && 'getFields' in parentType
            ? getNamedType(getFieldMap(parentType)?.[selection.name.value]?.type)
            : undefined;
        const field = fieldType ? withSelectionSet(selection, fieldType) : selection;
        changed ||= field !== selection;
        prepared.push(field);
        continue;
      }
      const type = getFragmentType(selection, parentType);
      if (!type) {
        prepared.push(selection);
        continue;
      }
      let fragment = selection;
      let removedLater = false;
      if (hasDeferDirective(selection.directives, variableValues)) {
        const dependencies = getDeferredDependencies(selection, type, parentType, getFacts());
        if (dependencies) {
          prepared.push(...dependencies);
          changed ||= dependencies.length > 0;
          removedLater = !forwardDefer;
        } else {
          fragment = {
            ...selection,
            directives: selection.directives?.filter(({ name }) => name.value !== 'defer'),
          };
          changed = true;
        }
      }
      if (fragment.kind === Kind.INLINE_FRAGMENT && !removedLater) {
        const inner = prepareSelections(fragment.selectionSet.selections, type, getFacts);
        if (inner !== fragment.selectionSet.selections) {
          fragment = { ...fragment, selectionSet: { ...fragment.selectionSet, selections: inner } };
          changed = true;
        }
      }
      prepared.push(fragment);
    }
    return changed ? prepared : selections;
  }

  /**
   * What to select next to a deferred fragment, so the gateway can resolve its fields later.
   * Returns `undefined` when the subgraph has to return the fields together with the parent.
   */
  function getDeferredDependencies(
    fragment: InlineFragmentNode | FragmentSpreadNode,
    type: GraphQLNamedType,
    parentType: GraphQLNamedType,
    facts: ObjectFacts,
  ): SelectionNode[] | undefined {
    const deferred: ConditionedField[] = [];
    walkFields([withoutDirectives(fragment)], parentType, [parentType], ({ field, types }) => {
      deferred.push({ field, types });
    });

    const resolveLocally =
      !forwardDefer && facts.hasImmediateData && canResolveLocally(type, deferred);
    const result: SelectionNode[] = [];
    for (const objectType of getObjectTypes(type)) {
      const dependencies = getObjectDependencies(objectType, deferred, facts, resolveLocally);
      if (!dependencies) {
        if (forwardDefer || resolveLocally) {
          continue;
        }
        return undefined;
      }
      if (!dependencies.length) {
        continue;
      }
      const selections = [TYPENAME_FIELD, ...dependencies];
      if (objectType === parentType) {
        result.push(...selections);
      } else {
        result.push({
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: {
            kind: Kind.NAMED_TYPE,
            name: { kind: Kind.NAME, value: objectType.name },
          },
          selectionSet: { kind: Kind.SELECTION_SET, selections },
        });
      }
    }
    if (!result.length && !facts.hasImmediateData && !forwardDefer) {
      result.push(TYPENAME_FIELD);
    }
    return result;
  }

  /**
   * The gateway can run the resolvers of an executable subschema itself, but only with the parent
   * data that is part of the first payload. So this is the choice for objects that have other data
   * selected, and it needs a resolver for each deferred field.
   */
  function canResolveLocally(type: GraphQLNamedType, deferred: ConditionedField[]): boolean {
    const sourceSchema =
      delegationContext.subschemaConfig?.schema ?? delegationContext.targetSchema;
    if (!hasFieldResolvers(sourceSchema)) {
      return false;
    }
    return getObjectTypes(type).every(objectType => {
      const sourceType = sourceSchema.getType(objectType.name);
      return deferred.every(({ field, types }) => {
        const fieldName = field.name.value;
        if (!isObjectType(sourceType) || !includesAllTypes(types, objectType)) {
          return true;
        }
        const sourceField =
          sourceType.getFields()[resolveSourceFieldName(subschema, objectType.name, fieldName)];
        return !sourceField || hasCustomResolver(sourceField);
      });
    });
  }

  /**
   * Returns `undefined` when the gateway cannot load the deferred fields of this type later. With
   * `resolveLocally`, only the fields of other subschemas need a key.
   */
  function getObjectDependencies(
    objectType: GraphQLObjectType,
    deferred: ConditionedField[],
    facts: ObjectFacts,
    resolveLocally: boolean,
  ): SelectionNode[] | undefined {
    const ownFields = objectType.getFields();
    const dependencies = new Set<SelectionNode>();
    let needsSourceKey = false;
    for (const { field, types } of deferred) {
      const fieldName = field.name.value;
      if (fieldName === '__typename' || !includesAllTypes(types, objectType)) {
        continue;
      }
      if (ownFields[fieldName]) {
        needsSourceKey = true;
        continue;
      }
      addFieldDependencies(objectType, fieldName, dependencies);
      const dynamicSelectionSets =
        stitchingInfo?.dynamicSelectionSetsByField[objectType.name]?.[fieldName];
      for (const getSelectionSet of dynamicSelectionSets ?? []) {
        for (const node of getSelectionSet(field)?.selections ?? []) {
          dependencies.add(node);
        }
      }
    }

    const isSelected = (node: SelectionNode) =>
      node.kind === Kind.FIELD &&
      !node.selectionSet &&
      facts.immediate.some(
        ({ field, types }) =>
          field.name.value === node.name.value &&
          !field.alias &&
          !field.arguments?.length &&
          includesAllTypes(types, objectType),
      );

    if (needsSourceKey && !forwardDefer) {
      const keys = getKeySelectionSets(objectType.name);
      if (!keys && !resolveLocally) {
        return undefined;
      }
      if (keys && !keys.some(key => key.selections.every(isSelected))) {
        for (const key of keys) {
          for (const node of key.selections) {
            dependencies.add(node);
          }
        }
      }
    }

    const missing: SelectionNode[] = [];
    for (const node of dependencies) {
      if (node.kind === Kind.FIELD) {
        if (!ownFields[node.name.value] || isSelected(node)) {
          continue;
        }
        const responseKey = node.alias?.value ?? node.name.value;
        const selectedName = facts.responseKeys.get(responseKey);
        if (selectedName != null && selectedName !== node.name.value) {
          // The client uses the response key of the dependency for another field.
          return undefined;
        }
      }
      missing.push(node);
    }
    return missing;
  }

  /** A key of another subschema can itself need a key that this subschema has. */
  function addFieldDependencies(
    objectType: GraphQLObjectType,
    fieldName: string,
    dependencies: Set<SelectionNode>,
  ): void {
    for (const node of stitchingInfo?.fieldNodesByField[objectType.name]?.[fieldName] ?? []) {
      if (dependencies.has(node)) {
        continue;
      }
      dependencies.add(node);
      if (!objectType.getFields()[node.name.value]) {
        addFieldDependencies(objectType, node.name.value, dependencies);
      }
    }
  }

  /** Keys the gateway can use to load more fields of this type from the same subschema. */
  function getKeySelectionSets(typeName: string): SelectionSetNode[] | undefined {
    if (isSubscription) {
      // Missing fields of subscription events are not loaded later, not even with a key.
      return undefined;
    }
    const mergedTypeInfo = stitchingInfo?.mergedTypes[typeName];
    if (!mergedTypeInfo?.resolvers.get(subschema)) {
      return undefined;
    }
    const entryPoints = mergedTypeInfo.entryPointSelectionSets?.get(subschema);
    if (entryPoints?.length) {
      return entryPoints;
    }
    const selectionSet = mergedTypeInfo.selectionSets.get(subschema);
    return selectionSet && [selectionSet];
  }

  function collectObjectFacts(selectionSet: SelectionSetNode, type: GraphQLNamedType): ObjectFacts {
    const facts: ObjectFacts = {
      immediate: [],
      responseKeys: new Map(),
      hasImmediateData: false,
    };
    walkFields(selectionSet.selections, type, [type], ({ field, types, deferred }) => {
      facts.responseKeys.set(field.alias?.value ?? field.name.value, field.name.value);
      if (!deferred) {
        facts.immediate.push({ field, types });
        facts.hasImmediateData ||= field.name.value !== '__typename';
      }
    });
    return facts;
  }

  function walkFields(
    selections: readonly SelectionNode[],
    parentType: GraphQLNamedType,
    types: readonly GraphQLNamedType[],
    onField: (field: ConditionedField & { deferred: boolean }) => void,
    deferred = false,
    visitedFragments = new Set<string>(),
  ): void {
    for (const selection of selections) {
      if (!shouldIncludeNode(includeVariableValues, selection)) {
        continue;
      }
      if (selection.kind === Kind.FIELD) {
        onField({ field: selection, types, deferred });
        continue;
      }
      // Untyped inline fragments use the parent type, not the last enclosing name.
      const fragmentType = getFragmentType(selection, parentType);
      if (!fragmentType) {
        continue;
      }
      const nextDeferred = deferred || hasDeferDirective(selection.directives, variableValues);
      // includesAllTypes only asks whether every enclosing type includes the
      // object, so the same type does not need to appear twice.
      const nextTypes = types.includes(fragmentType) ? types : [...types, fragmentType];
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        // Sibling spreads of one fragment expand the same fields when they
        // share the deferred state and the enclosing type conditions. The
        // unique type set also repeats on a cycle, so the walk stops.
        const visitKey = `${selection.name.value}\0${nextDeferred ? '1' : '0'}\0${nextTypes
          .map(enclosing => enclosing.name)
          .sort()
          .join(',')}\0${fragmentType.name}`;
        if (visitedFragments.has(visitKey)) {
          continue;
        }
        visitedFragments.add(visitKey);
      }
      walkFields(
        (selection.kind === Kind.FRAGMENT_SPREAD ? fragments[selection.name.value]! : selection)
          .selectionSet.selections,
        fragmentType,
        nextTypes,
        onField,
        nextDeferred,
        visitedFragments,
      );
    }
  }

  function getFragmentType(
    fragment: InlineFragmentNode | FragmentSpreadNode,
    parentType: GraphQLNamedType,
  ): GraphQLNamedType | undefined {
    if (fragment.kind === Kind.INLINE_FRAGMENT && !fragment.typeCondition) {
      return parentType;
    }
    const typeCondition =
      fragment.kind === Kind.INLINE_FRAGMENT
        ? fragment.typeCondition
        : fragments[fragment.name.value]?.typeCondition;
    return typeCondition && schema.getType(typeCondition.name.value);
  }

  function getObjectTypes(type: GraphQLNamedType): readonly GraphQLObjectType[] {
    if (isAbstractType(type)) {
      return schema.getPossibleTypes(type);
    }
    return isObjectType(type) ? [type] : [];
  }

  function includesType(type: GraphQLNamedType, objectType: GraphQLObjectType): boolean {
    return type === objectType || (isAbstractType(type) && schema.isSubType(type, objectType));
  }

  function includesAllTypes(
    types: readonly GraphQLNamedType[],
    objectType: GraphQLObjectType,
  ): boolean {
    return types.every(type => includesType(type, objectType));
  }
}

function withoutDirectives<TNode extends InlineFragmentNode | FragmentSpreadNode>(
  node: TNode,
): TNode {
  return { ...node, directives: [] };
}

function getFieldMap(type: GraphQLNamedType | undefined) {
  return isObjectType(type) || isInterfaceType(type) ? type.getFields() : undefined;
}

function hasCustomResolver({ resolve }: GraphQLField<unknown, unknown>): boolean {
  return resolve != null && resolve !== defaultFieldResolver;
}

const hasFieldResolvers = memoize1(function hasFieldResolvers(schema: GraphQLSchema): boolean {
  const rootTypeNames = getRootTypeNames(schema);
  return Object.values(schema.getTypeMap()).some(
    type =>
      isObjectType(type) &&
      !type.name.startsWith('__') &&
      !rootTypeNames.has(type.name) &&
      Object.values(type.getFields()).some(hasCustomResolver),
  );
});

const operationsWithDefer = new WeakMap<object, WeakMap<object, boolean>>();

/** Walks each operation once, so operations without `@defer` pay one lookup per delegation. */
function operationHasDefer({ operation, fragments }: GraphQLResolveInfo): boolean {
  let byFragments = operationsWithDefer.get(operation);
  if (byFragments == null) {
    byFragments = new WeakMap();
    operationsWithDefer.set(operation, byFragments);
  }
  let hasDefer = byFragments.get(fragments);
  if (hasDefer == null) {
    const selectionSets: SelectionSetNode[] = [operation.selectionSet];
    for (const name in fragments) {
      selectionSets.push(fragments[name]!.selectionSet);
    }
    hasDefer = selectionSets.some(selectionSetHasDefer);
    byFragments.set(fragments, hasDefer);
  }
  return hasDefer;
}

function selectionSetHasDefer(selectionSet: SelectionSetNode): boolean {
  return selectionSet.selections.some(
    selection =>
      (selection.kind !== Kind.FIELD && hasDeferDirective(selection.directives)) ||
      ('selectionSet' in selection &&
        selection.selectionSet != null &&
        selectionSetHasDefer(selection.selectionSet)),
  );
}
