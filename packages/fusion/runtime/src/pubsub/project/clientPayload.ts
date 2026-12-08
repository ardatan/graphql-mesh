import {
  getDirectiveValues,
  getNamedType,
  getNullableType,
  GraphQLIncludeDirective,
  GraphQLSkipDirective,
  isAbstractType,
  isInterfaceType,
  isLeafType,
  isListType,
  isObjectType,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLOutputType,
  type GraphQLSchema,
  type SelectionNode,
} from 'graphql';
import { projectPubSubKeyStub } from '@graphql-tools/stitch';
import { asGetArgumentValuesVariables } from '@graphql-tools/utils';
import type { PubsubPublishMetadata } from '../metadata.js';

/** Complete a leaf with GraphQL serialize; keep already-wire values on throw. */
function completePublishLeaf(outputType: GraphQLOutputType | undefined, value: unknown): unknown {
  if (value == null || !outputType) {
    return value;
  }
  const named = getNamedType(getNullableType(outputType));
  if (!named || !isLeafType(named)) {
    return value;
  }
  try {
    return named.serialize(value);
  } catch {
    return value;
  }
}

export type PublishInjectContext = {
  keyAliasPrefix: string;
  typenameAlias: string;
};

export function resolvePublishTypename(value: unknown, typenameAlias: string): string | undefined {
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

export function selectionIsIncluded(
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

export function typeConditionMatchesRuntime(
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
export function collectClientFieldGroups(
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
export function projectClientSelectedPayload(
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
  const parentType = runtimeTypename != null ? schema.getType(runtimeTypename) : undefined;
  for (const [key, group] of groups) {
    if (!(key in record)) {
      continue;
    }
    const child = record[key];
    let projected: unknown;
    if (group.childSelections.length) {
      projected = projectClientSelectedPayload(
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
      );
    } else if (
      parentType &&
      (isObjectType(parentType) || isInterfaceType(parentType)) &&
      parentType.getFields()[group.fieldName]
    ) {
      projected = completePublishLeaf(parentType.getFields()[group.fieldName]!.type, child);
    } else {
      projected = child;
    }
    Object.defineProperty(out, key, {
      value: projected,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return out;
}

export function projectKeyedPublishPayload(
  meta: PubsubPublishMetadata,
  value: unknown,
  injectCtx: PublishInjectContext,
  fieldNodes: readonly FieldNode[] | undefined,
  fragments: Record<string, FragmentDefinitionNode>,
  outputType: GraphQLOutputType | undefined,
  schema: GraphQLSchema,
  variableValues: Record<string, unknown>,
  /** Completed client value for unkeyed leaves; defaults to `value`. */
  completedValue: unknown = value,
): unknown {
  if (Array.isArray(value)) {
    // Unwrap one list layer so materialize sees Product, not [Product!]!.
    let elementType = outputType;
    if (outputType) {
      const nullable = getNullableType(outputType);
      if (isListType(nullable)) {
        elementType = nullable.ofType;
      }
    }
    const completedList = Array.isArray(completedValue) ? completedValue : value;
    // Keep one event with the same list shape; pick keys per item typename.
    return value.map((entry, index) =>
      projectKeyedPublishPayload(
        meta,
        entry,
        injectCtx,
        fieldNodes,
        fragments,
        elementType,
        schema,
        variableValues,
        completedList[index],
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
  if (!selections.length) {
    // Scalar / enum publish field: use completed client leaf when available.
    return completePublishLeaf(outputType, completedValue);
  }
  // Unkeyed fallback: project the completed client shape (serialized leaves).
  const completedTypename =
    resolvePublishTypename(completedValue, injectCtx.typenameAlias) ?? typename;
  return projectClientSelectedPayload(
    completedValue,
    selections,
    fragments,
    schema,
    variableValues,
    completedTypename,
  );
}
