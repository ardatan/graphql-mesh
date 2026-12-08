import {
  getNullableType,
  isAbstractType,
  isInterfaceType,
  isLeafType,
  isListType,
  isObjectType,
  Kind,
  type FragmentDefinitionNode,
  type GraphQLOutputType,
  type GraphQLSchema,
  type SelectionNode,
} from 'graphql';
import {
  asStripParent,
  copyExecutionAnnotations,
  isInjectedKey,
  resolveConcreteTypename,
  walkAllPlainObjects,
  type StripParentType,
} from './shared.js';

/**
 * Selection-shaped cleanup. `parentType` may be null for a union value that
 * has no runtime typename: injected keys are still dropped, and typed inline
 * fragments / fragment spreads continue so nested publish aliases are removed
 * without walking opaque custom scalar leaves.
 *
 * `visitedFragments` is per response object so overlapping spreads do not
 * explode; each child object / list item starts a fresh set.
 */
export function stripAlongSelection(
  value: unknown,
  schema: GraphQLSchema,
  parentType: StripParentType | null,
  selections: readonly SelectionNode[],
  keyAliasPrefix: string,
  typenameAlias: string,
  fragments: Record<string, FragmentDefinitionNode>,
  visitedFragments: Set<string>,
): unknown {
  if (Array.isArray(value)) {
    return value.map(entry =>
      stripAlongSelection(
        entry,
        schema,
        parentType,
        selections,
        keyAliasPrefix,
        typenameAlias,
        fragments,
        new Set(),
      ),
    );
  }
  if (typeof value !== 'object' || value == null) {
    return value;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto != null && proto !== Object.prototype) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};
  copyExecutionAnnotations(record, cleaned, keyAliasPrefix, typenameAlias);

  for (const key of Object.keys(record)) {
    if (isInjectedKey(key, keyAliasPrefix, typenameAlias)) {
      continue;
    }
    Object.defineProperty(cleaned, key, {
      value: record[key],
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }

  // Collect fields from the selection set and from fragments into one group map
  // so the same response key is cleaned once (direct field + fragment overlap).
  // Concrete parents match fragments by schema type; ignore a client
  // `__typename` alias that may hold a non-type label (e.g. id).
  const runtimeTypename = isObjectType(parentType)
    ? parentType.name
    : resolveConcreteTypename(record, typenameAlias);
  const fieldGroups = new Map<
    string,
    { fieldName: string; childSelections: SelectionNode[]; fieldParent: StripParentType | null }
  >();
  collectStripFieldGroups(
    selections,
    parentType,
    schema,
    fragments,
    visitedFragments,
    runtimeTypename,
    fieldGroups,
  );

  for (const [responseKey, group] of fieldGroups) {
    if (!(responseKey in cleaned)) {
      continue;
    }
    const fieldParent = group.fieldParent;
    if (!fieldParent) {
      continue;
    }
    const fieldDef = fieldParent.getFields()[group.fieldName];
    if (!fieldDef) {
      continue;
    }
    cleaned[responseKey] = stripValueForOutputType(
      cleaned[responseKey],
      schema,
      fieldDef.type,
      group.childSelections.length ? group.childSelections : undefined,
      keyAliasPrefix,
      typenameAlias,
      fragments,
    );
  }

  return cleaned;
}

function typeConditionApplies(
  schema: GraphQLSchema,
  typeCondName: string | undefined,
  runtimeTypename: string | undefined,
): boolean {
  if (!typeCondName) {
    return true;
  }
  if (!runtimeTypename) {
    return true;
  }
  if (runtimeTypename === typeCondName) {
    return true;
  }
  const cond = schema.getType(typeCondName);
  const concrete = schema.getType(runtimeTypename);
  if (!cond || !concrete || !isObjectType(concrete)) {
    return false;
  }
  return isAbstractType(cond) && schema.isSubType(cond, concrete);
}

function collectStripFieldGroups(
  selections: readonly SelectionNode[],
  parentType: StripParentType | null,
  schema: GraphQLSchema,
  fragments: Record<string, FragmentDefinitionNode>,
  visitedFragments: Set<string>,
  runtimeTypename: string | undefined,
  fieldGroups: Map<
    string,
    { fieldName: string; childSelections: SelectionNode[]; fieldParent: StripParentType | null }
  >,
): void {
  for (const selection of selections) {
    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragName = selection.name.value;
      if (visitedFragments.has(fragName)) {
        continue;
      }
      visitedFragments.add(fragName);
      const frag = fragments[fragName];
      if (!frag?.selectionSet) {
        continue;
      }
      const typeCond = frag.typeCondition?.name.value;
      if (!typeConditionApplies(schema, typeCond, runtimeTypename)) {
        continue;
      }
      const narrowed = typeCond ? asStripParent(schema.getType(typeCond)) : parentType;
      collectStripFieldGroups(
        frag.selectionSet.selections,
        narrowed ?? parentType,
        schema,
        fragments,
        visitedFragments,
        runtimeTypename,
        fieldGroups,
      );
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT && selection.selectionSet) {
      const typeCond = selection.typeCondition?.name.value;
      if (!typeConditionApplies(schema, typeCond, runtimeTypename)) {
        continue;
      }
      const narrowed = typeCond ? asStripParent(schema.getType(typeCond)) : parentType;
      collectStripFieldGroups(
        selection.selectionSet.selections,
        narrowed ?? parentType,
        schema,
        fragments,
        visitedFragments,
        runtimeTypename,
        fieldGroups,
      );
      continue;
    }
    if (selection.kind !== Kind.FIELD) {
      continue;
    }
    if (selection.name.value.startsWith('__')) {
      continue;
    }
    const responseKey = selection.alias?.value ?? selection.name.value;
    const childSelections = selection.selectionSet?.selections
      ? [...selection.selectionSet.selections]
      : [];
    const existing = fieldGroups.get(responseKey);
    if (existing) {
      existing.childSelections.push(...childSelections);
      if (!existing.fieldParent && parentType) {
        existing.fieldParent = parentType;
      }
    } else {
      fieldGroups.set(responseKey, {
        fieldName: selection.name.value,
        childSelections,
        fieldParent: parentType,
      });
    }
  }
}

function stripValueForOutputType(
  value: unknown,
  schema: GraphQLSchema,
  outputType: GraphQLOutputType,
  selections: readonly SelectionNode[] | undefined,
  keyAliasPrefix: string,
  typenameAlias: string,
  fragments: Record<string, FragmentDefinitionNode>,
): unknown {
  if (value == null) {
    return value;
  }
  const nullable = getNullableType(outputType);
  if (isListType(nullable)) {
    if (!Array.isArray(value)) {
      return value;
    }
    return value.map(entry =>
      stripValueForOutputType(
        entry,
        schema,
        nullable.ofType,
        selections,
        keyAliasPrefix,
        typenameAlias,
        fragments,
      ),
    );
  }
  if (isLeafType(nullable)) {
    // Custom scalars / enums / leaves stay opaque.
    return value;
  }
  if (isAbstractType(nullable)) {
    if (!selections?.length) {
      return walkAllPlainObjects(value, keyAliasPrefix, typenameAlias);
    }
    const typename = resolveConcreteTypename(value, typenameAlias);
    const concrete = typename ? asStripParent(schema.getType(typename)) : null;
    if (concrete && isObjectType(concrete)) {
      return stripAlongSelection(
        value,
        schema,
        concrete,
        selections,
        keyAliasPrefix,
        typenameAlias,
        fragments,
        new Set(),
      );
    }
    // No runtime typename: interfaces still expose shared fields; unions rely
    // on typed inline fragments. Never return early with injected aliases.
    const abstractParent = isInterfaceType(nullable) ? nullable : null;
    return stripAlongSelection(
      value,
      schema,
      abstractParent,
      selections,
      keyAliasPrefix,
      typenameAlias,
      fragments,
      new Set(),
    );
  }
  if (isObjectType(nullable)) {
    if (!selections?.length) {
      return walkAllPlainObjects(value, keyAliasPrefix, typenameAlias);
    }
    return stripAlongSelection(
      value,
      schema,
      nullable,
      selections,
      keyAliasPrefix,
      typenameAlias,
      fragments,
      new Set(),
    );
  }
  return value;
}
