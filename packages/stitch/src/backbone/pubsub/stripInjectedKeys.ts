import {
  getNullableType,
  getOperationAST,
  isAbstractType,
  isInterfaceType,
  isLeafType,
  isListType,
  isObjectType,
  Kind,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type SelectionNode,
} from 'graphql';
import { PUBSUB_PUBLISH_KEY_ALIAS_PREFIX, PUBSUB_PUBLISH_TYPENAME_ALIAS } from './publishKeys.js';

export type StripInjectedPubSubKeysOptions = {
  didInject?: boolean;
  keyAliasPrefix?: string;
  typenameAlias?: string;
  /** When set with `document`, scalar / enum leaves are opaque (no deep strip). */
  schema?: GraphQLSchema;
  document?: DocumentNode;
  operationName?: string | null;
};

type StripParentType = GraphQLObjectType | GraphQLInterfaceType;

/**
 * Drop gateway-injected `@pubsubPublish` key aliases from the mutation
 * response so the client only sees fields they selected.
 *
 * With `schema` + `document`, cleanup follows GraphQL selection shape and does
 * not recurse into custom scalar / leaf values. Without them, every plain
 * object is walked (legacy behavior).
 */
export function stripInjectedPubSubKeys<T>(
  data: T,
  options: StripInjectedPubSubKeysOptions = {},
): T {
  const didInject = options.didInject ?? false;
  if (!didInject) {
    return data;
  }
  const keyAliasPrefix = options.keyAliasPrefix ?? PUBSUB_PUBLISH_KEY_ALIAS_PREFIX;
  const typenameAlias = options.typenameAlias ?? PUBSUB_PUBLISH_TYPENAME_ALIAS;

  if (options.schema && options.document) {
    const operation = getOperationAST(options.document, options.operationName ?? undefined);
    const rootType =
      operation?.operation === 'mutation'
        ? options.schema.getMutationType()
        : operation?.operation === 'query'
          ? options.schema.getQueryType()
          : operation?.operation === 'subscription'
            ? options.schema.getSubscriptionType()
            : null;
    if (operation?.selectionSet && rootType && isObjectType(rootType)) {
      const fragments: Record<string, FragmentDefinitionNode> = Object.create(null);
      for (const def of options.document.definitions) {
        if (def.kind === Kind.FRAGMENT_DEFINITION) {
          fragments[def.name.value] = def;
        }
      }
      return stripAlongSelection(
        data,
        options.schema,
        rootType,
        operation.selectionSet.selections,
        keyAliasPrefix,
        typenameAlias,
        fragments,
        new Set(),
      ) as T;
    }
  }

  return walkAllPlainObjects(data, keyAliasPrefix, typenameAlias) as T;
}

function isInjectedKey(key: string, keyAliasPrefix: string, typenameAlias: string): boolean {
  return key === typenameAlias || key.startsWith(keyAliasPrefix);
}

/**
 * Keep stitch execution annotations (subschema stamps, local-leaf markers,
 * non-enumerable runtime typename) when cloning a response object for cleanup.
 */
function copyExecutionAnnotations(
  from: object,
  to: object,
  keyAliasPrefix: string,
  typenameAlias: string,
) {
  for (const sym of Object.getOwnPropertySymbols(from)) {
    const desc = Object.getOwnPropertyDescriptor(from, sym);
    if (desc) {
      Object.defineProperty(to, sym, desc);
    }
  }
  for (const key of Object.getOwnPropertyNames(from)) {
    if (Object.prototype.propertyIsEnumerable.call(from, key)) {
      continue;
    }
    if (isInjectedKey(key, keyAliasPrefix, typenameAlias)) {
      continue;
    }
    const desc = Object.getOwnPropertyDescriptor(from, key);
    if (desc) {
      Object.defineProperty(to, key, desc);
    }
  }
}

function walkAllPlainObjects(
  value: unknown,
  keyAliasPrefix: string,
  typenameAlias: string,
): unknown {
  if (Array.isArray(value)) {
    return value.map(entry => walkAllPlainObjects(entry, keyAliasPrefix, typenameAlias));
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
    cleaned[key] = walkAllPlainObjects(record[key], keyAliasPrefix, typenameAlias);
  }
  return cleaned;
}

function resolveConcreteTypename(value: unknown, typenameAlias: string): string | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (typeof record[typenameAlias] === 'string') {
    return record[typenameAlias] as string;
  }
  if (typeof record.__typename === 'string') {
    return record.__typename;
  }
  return undefined;
}

function asStripParent(type: unknown): StripParentType | null {
  if (type && (isObjectType(type) || isInterfaceType(type))) {
    return type as StripParentType;
  }
  return null;
}

/**
 * Selection-shaped cleanup. `parentType` may be null for a union value that
 * has no runtime typename: injected keys are still dropped, and typed inline
 * fragments / fragment spreads continue so nested publish aliases are removed
 * without walking opaque custom scalar leaves.
 *
 * `visitedFragments` is per response object so overlapping spreads do not
 * explode; each child object / list item starts a fresh set.
 */
function stripAlongSelection(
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
    cleaned[key] = record[key];
  }

  // Collect fields from the selection set and from fragments into one group map
  // so the same response key is cleaned once (direct field + fragment overlap).
  const runtimeTypename = resolveConcreteTypename(record, typenameAlias);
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
