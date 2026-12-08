import type {
  FragmentDefinitionNode,
  GraphQLOutputType,
  GraphQLSchema,
  SelectionNode,
} from 'graphql';
import {
  getNamedType,
  getNullableType,
  isAbstractType,
  isInterfaceType,
  isLeafType,
  isListType,
  isObjectType,
  Kind,
} from 'graphql';
import { decodePubSubPublishKeyAlias, mergePreferIncoming } from './aliases.js';

export type MaterializeInjectedPubSubKeysOptions = {
  /** When set with `outputType`, leaf/custom scalar values stay opaque. */
  schema?: GraphQLSchema;
  outputType?: GraphQLOutputType;
  /**
   * Client selection under this value. Response keys are resolved to schema
   * field names so aliases like `details: meta` keep JSON scalars opaque.
   */
  selections?: readonly SelectionNode[];
  fragments?: Record<string, FragmentDefinitionNode>;
};

type MaterializeCtx = {
  keyAliasPrefix: string;
  typenameAlias: string;
  fragments: Record<string, FragmentDefinitionNode>;
};

function fragmentAppliesToRuntime(
  schema: GraphQLSchema | undefined,
  typeCondName: string | undefined,
  runtimeTypename: string | undefined,
): boolean {
  if (!typeCondName) {
    return true;
  }
  if (!runtimeTypename || !schema) {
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

/**
 * Map response keys to schema field names from the active selection set
 * (including inline / named fragments at this level). When `runtimeTypename`
 * is known, skip fragments that do not apply so a later sibling cannot
 * overwrite the mapping for the concrete type.
 */
function responseKeyToFieldNameMap(
  selections: readonly SelectionNode[] | undefined,
  fragments: Record<string, FragmentDefinitionNode>,
  schema?: GraphQLSchema,
  runtimeTypename?: string,
  visitedFragments: Set<string> = new Set(),
): Map<string, string> | undefined {
  if (!selections?.length) {
    return undefined;
  }
  const map = new Map<string, string>();
  const visit = (sels: readonly SelectionNode[]) => {
    for (const sel of sels) {
      if (sel.kind === Kind.FIELD) {
        map.set(sel.alias?.value ?? sel.name.value, sel.name.value);
        continue;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
        const typeCond = sel.typeCondition?.name.value;
        if (!fragmentAppliesToRuntime(schema, typeCond, runtimeTypename)) {
          continue;
        }
        visit(sel.selectionSet.selections);
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const name = sel.name.value;
        if (visitedFragments.has(name)) {
          continue;
        }
        const frag = fragments[name];
        if (!frag?.selectionSet) {
          continue;
        }
        const typeCond = frag.typeCondition?.name.value;
        if (!fragmentAppliesToRuntime(schema, typeCond, runtimeTypename)) {
          continue;
        }
        visitedFragments.add(name);
        visit(frag.selectionSet.selections);
      }
    }
  };
  visit(selections);
  return map;
}

function childSelectionsForResponseKey(
  selections: readonly SelectionNode[] | undefined,
  responseKey: string,
  fragments: Record<string, FragmentDefinitionNode>,
  schema?: GraphQLSchema,
  runtimeTypename?: string,
  visitedFragments: Set<string> = new Set(),
): SelectionNode[] | undefined {
  if (!selections?.length) {
    return undefined;
  }
  const child: SelectionNode[] = [];
  const visit = (sels: readonly SelectionNode[]) => {
    for (const sel of sels) {
      if (sel.kind === Kind.FIELD) {
        const key = sel.alias?.value ?? sel.name.value;
        if (key === responseKey && sel.selectionSet) {
          child.push(...sel.selectionSet.selections);
        }
        continue;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
        const typeCond = sel.typeCondition?.name.value;
        if (!fragmentAppliesToRuntime(schema, typeCond, runtimeTypename)) {
          continue;
        }
        visit(sel.selectionSet.selections);
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const name = sel.name.value;
        if (visitedFragments.has(name)) {
          continue;
        }
        const frag = fragments[name];
        if (!frag?.selectionSet) {
          continue;
        }
        const typeCond = frag.typeCondition?.name.value;
        if (!fragmentAppliesToRuntime(schema, typeCond, runtimeTypename)) {
          continue;
        }
        visitedFragments.add(name);
        visit(frag.selectionSet.selections);
      }
    }
  };
  visit(selections);
  return child.length ? child : undefined;
}

/**
 * Copy injected aliased key fields onto their GraphQL field names so publish
 * projection / JSONSelection can read them as normal leaves.
 *
 * With `schema` + `outputType`, custom scalar / enum / leaf values are opaque:
 * nested lookalike keys are not decoded. Without them, only plain objects that
 * already carry inject aliases are walked (legacy callers / unit fixtures).
 */
export function materializeInjectedPubSubKeys(
  value: unknown,
  keyAliasPrefix: string,
  typenameAlias: string,
  options?: MaterializeInjectedPubSubKeysOptions,
): unknown {
  if (options?.schema && options.outputType) {
    return materializeAlongOutputType(
      value,
      options.schema,
      options.outputType,
      {
        keyAliasPrefix,
        typenameAlias,
        fragments: options.fragments ?? Object.create(null),
      },
      options.selections,
    );
  }
  return materializePlainObjectsWithInjects(value, keyAliasPrefix, typenameAlias);
}

function materializeAlongOutputType(
  value: unknown,
  schema: GraphQLSchema,
  outputType: GraphQLOutputType,
  ctx: MaterializeCtx,
  selections?: readonly SelectionNode[],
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
      materializeAlongOutputType(entry, schema, nullable.ofType, ctx, selections),
    );
  }
  if (isLeafType(nullable)) {
    // Custom scalars / enums stay opaque (no deep alias decode).
    return value;
  }
  if (isAbstractType(nullable)) {
    if (typeof value !== 'object' || value == null) {
      return value;
    }
    const record = value as Record<string, unknown>;
    const fromAlias = record[ctx.typenameAlias];
    const fromTypename = record.__typename;
    const typename =
      typeof fromAlias === 'string'
        ? fromAlias
        : typeof fromTypename === 'string'
          ? fromTypename
          : undefined;
    const concrete = typename ? schema.getType(typename) : null;
    if (!concrete || !isObjectType(concrete)) {
      return materializeObjectRecord(record, null, schema, ctx, selections);
    }
    return materializeObjectRecord(record, concrete, schema, ctx, selections);
  }
  if (isObjectType(nullable)) {
    if (typeof value !== 'object' || value == null) {
      return value;
    }
    return materializeObjectRecord(
      value as Record<string, unknown>,
      nullable,
      schema,
      ctx,
      selections,
    );
  }
  return value;
}

function materializeObjectRecord(
  record: Record<string, unknown>,
  objectType: ReturnType<GraphQLSchema['getType']> | null,
  schema: GraphQLSchema,
  ctx: MaterializeCtx,
  selections?: readonly SelectionNode[],
): Record<string, unknown> {
  const proto = Object.getPrototypeOf(record);
  if (proto != null && proto !== Object.prototype) {
    return record;
  }
  const fields =
    objectType && (isObjectType(objectType) || isInterfaceType(objectType))
      ? objectType.getFields()
      : null;
  const runtimeTypename =
    objectType && isObjectType(objectType)
      ? objectType.name
      : typeof record[ctx.typenameAlias] === 'string'
        ? (record[ctx.typenameAlias] as string)
        : typeof record.__typename === 'string'
          ? record.__typename
          : undefined;
  const keyToField = responseKeyToFieldNameMap(selections, ctx.fragments, schema, runtimeTypename);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (isInjectResponseKey(key, ctx.keyAliasPrefix, ctx.typenameAlias)) {
      // Decoded below onto the GraphQL field name.
      continue;
    }
    const child = record[key];
    // Prefer the schema field named by the client selection (handles aliases
    // like `details: meta` where the response key matches a different field).
    const schemaFieldName = keyToField?.get(key) ?? key;
    const fieldDef = fields?.[schemaFieldName];
    if (fieldDef) {
      const childSelections = childSelectionsForResponseKey(
        selections,
        key,
        ctx.fragments,
        schema,
        runtimeTypename,
      );
      out[key] = materializeAlongOutputType(child, schema, fieldDef.type, ctx, childSelections);
    } else {
      // Unknown response key: keep as-is (do not walk opaque bags).
      out[key] = child;
    }
  }
  if (typeof record[ctx.typenameAlias] === 'string') {
    out.__typename = record[ctx.typenameAlias];
  }
  for (const key of Object.keys(record)) {
    if (!key.startsWith(ctx.keyAliasPrefix)) {
      continue;
    }
    const fieldName = decodePubSubPublishKeyAlias(key, ctx.keyAliasPrefix);
    if (!fieldName) {
      continue;
    }
    const injectedValue = record[key];
    const fieldDef = fields?.[fieldName];
    const materializedInjected = fieldDef
      ? materializeAlongOutputType(injectedValue, schema, fieldDef.type, ctx, undefined)
      : injectedValue;
    // Leaf / custom scalar injects replace any client alias value (e.g. meta:
    // otherMeta) instead of deep-merging plain JSON objects.
    if (fieldDef && isLeafType(getNamedType(fieldDef.type))) {
      out[fieldName] = materializedInjected;
    } else {
      out[fieldName] =
        out[fieldName] === undefined
          ? materializedInjected
          : mergePreferIncoming(out[fieldName], materializedInjected);
    }
  }
  return out;
}

function isInjectResponseKey(key: string, keyAliasPrefix: string, typenameAlias: string): boolean {
  return key === typenameAlias || key.startsWith(keyAliasPrefix);
}

/**
 * Schema-free fallback: decode inject aliases on this object only. Non-inject
 * field values are copied as-is so custom-scalar JSON (including nested-style
 * lookalike keys) stays opaque. Inject alias values are materialized as their
 * own roots so composite key payloads still expand.
 */
function materializePlainObjectsWithInjects(
  value: unknown,
  keyAliasPrefix: string,
  typenameAlias: string,
): unknown {
  if (Array.isArray(value)) {
    return value.map(entry =>
      materializePlainObjectsWithInjects(entry, keyAliasPrefix, typenameAlias),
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
  const hasInject = Object.keys(record).some(k =>
    isInjectResponseKey(k, keyAliasPrefix, typenameAlias),
  );
  if (!hasInject) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (isInjectResponseKey(key, keyAliasPrefix, typenameAlias)) {
      continue;
    }
    out[key] = record[key];
  }
  if (typeof record[typenameAlias] === 'string') {
    out.__typename = record[typenameAlias];
  }
  for (const key of Object.keys(record)) {
    if (!key.startsWith(keyAliasPrefix)) {
      continue;
    }
    const fieldName = decodePubSubPublishKeyAlias(key, keyAliasPrefix);
    if (!fieldName) {
      continue;
    }
    const next = materializePlainObjectsWithInjects(record[key], keyAliasPrefix, typenameAlias);
    out[fieldName] =
      out[fieldName] === undefined ? next : mergePreferIncoming(out[fieldName], next);
  }
  return out;
}
