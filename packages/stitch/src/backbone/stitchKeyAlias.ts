import {
  isObjectType,
  isTypeSubTypeOf,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';

/**
 * Planner-injected merge-key aliases use `__stitch_key_<field>_<n>` when the
 * natural response key is taken by a different client field (`upc: tag`).
 * Values are stamped onto this Symbol so execute never treats a *client*
 * alias of the same shape as an injected identity key.
 */
export const STITCH_KEY_VALUES = Symbol.for('@graphql-tools/stitch.stitchKeyValues');

/**
 * Set on FieldNodes created by planner/transform key injection. Naming alone
 * is not enough: a client can select `__stitch_key_price_0: price(currency:
 * "EUR")` while the required key uses different arguments.
 */
export const PLANNER_STITCH_KEY_INJECT = Symbol.for('@graphql-tools/stitch.plannerStitchKeyInject');

/** `__stitch_key_upc_0` → `upc` */
const STITCH_KEY_ALIAS_RE = /^__stitch_key_(.+)_(\d+)$/;

export function stitchKeyFieldNameFromAlias(alias: string): string | undefined {
  const m = STITCH_KEY_ALIAS_RE.exec(alias);
  return m?.[1];
}

/**
 * True when alias shape parses to the GraphQL field name. Prefer
 * {@link isMarkedPlannerStitchKeyInject} for stamping — this alone accepts a
 * same-named client field with different arguments.
 */
export function isPlannerStitchKeyField(alias: string | undefined, fieldName: string): boolean {
  return alias != null && stitchKeyFieldNameFromAlias(alias) === fieldName;
}

/** Mark a FieldNode as a planner-allocated `__stitch_key_*` inject. */
export function markPlannerStitchKeyInject(field: FieldNode): FieldNode {
  (field as FieldNode & { [PLANNER_STITCH_KEY_INJECT]?: true })[PLANNER_STITCH_KEY_INJECT] = true;
  return field;
}

export function isMarkedPlannerStitchKeyInject(field: FieldNode): boolean {
  return (
    (field as FieldNode & { [PLANNER_STITCH_KEY_INJECT]?: true })[PLANNER_STITCH_KEY_INJECT] ===
    true
  );
}

type StitchKeyMap = Record<string, unknown>;

function stitchKeyMapOf(obj: object): StitchKeyMap {
  const record = obj as Record<PropertyKey, unknown>;
  let map = record[STITCH_KEY_VALUES] as StitchKeyMap | undefined;
  if (map == null) {
    map = Object.create(null) as StitchKeyMap;
    record[STITCH_KEY_VALUES] = map;
  }
  return map;
}

/**
 * Whether a typed fragment applies to this result object. Untyped fragments
 * always apply. Without `__typename` or schema we cannot gate (same as
 * leafResponseKeysFromSelection) and visit all selections.
 */
function fragmentAppliesToObject(
  schema: GraphQLSchema | undefined,
  typeConditionName: string | undefined,
  obj: Record<string, any>,
): boolean {
  if (typeConditionName == null) {
    return true;
  }
  const runtimeTypeName = typeof obj.__typename === 'string' ? obj.__typename : undefined;
  if (runtimeTypeName == null || schema == null) {
    return true;
  }
  if (runtimeTypeName === typeConditionName) {
    return true;
  }
  const runtime = schema.getType(runtimeTypeName);
  const condition = schema.getType(typeConditionName);
  return (
    runtime != null &&
    condition != null &&
    isObjectType(runtime) &&
    isTypeSubTypeOf(schema, runtime, condition)
  );
}

const selectionHasPlannerStitchKey = new WeakMap<SelectionSetNode, boolean>();

/**
 * True when this selection (or a reachable fragment) contains a planner-marked
 * `__stitch_key_*` inject. Cached on the selection set — federation nodes with
 * no injects skip the stamp walk entirely.
 */
export function selectionSetHasPlannerStitchKeyInject(
  selectionSet: SelectionSetNode,
  fragments?: Record<string, FragmentDefinitionNode>,
): boolean {
  const cached = selectionHasPlannerStitchKey.get(selectionSet);
  if (cached != null) {
    return cached;
  }
  const seen = new Set<string>();
  const walk = (ss: SelectionSetNode): boolean => {
    for (const sel of ss.selections) {
      if (sel.kind === Kind.FIELD) {
        if (isMarkedPlannerStitchKeyInject(sel)) {
          return true;
        }
        if (sel.selectionSet != null && walk(sel.selectionSet)) {
          return true;
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        if (walk(sel.selectionSet)) {
          return true;
        }
      } else if (sel.kind === Kind.FRAGMENT_SPREAD && fragments) {
        const name = sel.name.value;
        if (seen.has(name)) {
          continue;
        }
        seen.add(name);
        const frag = fragments[name];
        if (frag != null && walk(frag.selectionSet)) {
          return true;
        }
      }
    }
    return false;
  };
  const has = walk(selectionSet);
  selectionHasPlannerStitchKey.set(selectionSet, has);
  return has;
}

/**
 * Walk result data parallel to the node selectionSet and record planner-injected
 * `__stitch_key_*` values under {@link STITCH_KEY_VALUES}.
 */
export function stampStitchKeyAliases(
  value: unknown,
  selectionSet: SelectionSetNode | undefined,
  fragments?: Record<string, FragmentDefinitionNode>,
  schema?: GraphQLSchema,
  seenSpreads?: Set<string>,
): void {
  if (value == null || selectionSet == null) {
    return;
  }
  if (seenSpreads == null && !selectionSetHasPlannerStitchKeyInject(selectionSet, fragments)) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      stampStitchKeyAliases(item, selectionSet, fragments, schema, seenSpreads);
    }
    return;
  }
  if (typeof value !== 'object') {
    return;
  }
  const obj = value as Record<string | symbol, any>;
  const seen = seenSpreads ?? new Set<string>();
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      const responseKey = sel.alias?.value ?? sel.name.value;
      // Only planner-marked injects — never infer from `__stitch_key_*` shape alone
      // (client may reuse that alias on the same field name with different args).
      if (isMarkedPlannerStitchKeyInject(sel) && responseKey in obj) {
        stitchKeyMapOf(obj)[sel.name.value] = obj[responseKey];
      }
      if (sel.selectionSet != null && obj[responseKey] != null) {
        stampStitchKeyAliases(obj[responseKey], sel.selectionSet, fragments, schema, seen);
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (!fragmentAppliesToObject(schema, sel.typeCondition?.name.value, obj)) {
        continue;
      }
      stampStitchKeyAliases(obj, sel.selectionSet, fragments, schema, seen);
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD && fragments) {
      const name = sel.name.value;
      if (seen.has(name)) {
        continue;
      }
      const frag = fragments[name];
      if (!frag) {
        continue;
      }
      if (!fragmentAppliesToObject(schema, frag.typeCondition.name.value, obj)) {
        continue;
      }
      seen.add(name);
      stampStitchKeyAliases(obj, frag.selectionSet, fragments, schema, seen);
    }
  }
}

export function readStitchedMergeKeyField(parent: Record<string, any>, fieldName: string): unknown {
  const map = (parent as Record<PropertyKey, unknown>)[STITCH_KEY_VALUES] as
    StitchKeyMap | undefined;
  if (map != null && Object.prototype.hasOwnProperty.call(map, fieldName)) {
    return map[fieldName];
  }
  return parent[fieldName];
}

export function parentHasStitchedMergeKeyField(
  parent: Record<string, any>,
  fieldName: string,
): boolean {
  const map = (parent as Record<PropertyKey, unknown>)[STITCH_KEY_VALUES] as
    StitchKeyMap | undefined;
  if (map != null && Object.prototype.hasOwnProperty.call(map, fieldName)) {
    return true;
  }
  return Object.prototype.hasOwnProperty.call(parent, fieldName);
}

type PathRemap = {
  remaps?: Record<string, string>;
  byType?: Record<string, Record<string, string>>;
};

/** Remap for one parent. Paths and concrete types can need different isolated aliases. */
export function remapsAtGatewayPath(
  remaps: Record<string, string> | undefined,
  byType: Record<string, Record<string, string>> | undefined,
  byPath: ReadonlyArray<readonly [ReadonlyArray<string | number>, PathRemap]> | undefined,
  gatewayPath: ReadonlyArray<string | number> | undefined,
  typeName: string | undefined,
): Record<string, string> | undefined {
  let chosen = remaps;
  let typed = byType;
  if (byPath?.length && gatewayPath) {
    const names = gatewayPath.filter(segment => typeof segment === 'string');
    const match = byPath.find(
      ([path]) => path.length === names.length && path.every((segment, i) => segment === names[i]),
    );
    if (match) {
      chosen = match[1].remaps;
      typed = match[1].byType ?? typed;
    }
  }
  if (typeName && typed?.[typeName]) {
    return { ...chosen, ...typed[typeName] };
  }
  return chosen;
}

/**
 * Prefer stamped planner inject values over a same-named response key that may
 * hold a different field. Proxy so classic merge resolvers still write onto
 * the real parent.
 */
export function parentWithStitchKeysAsFields(
  parent: Record<string, any>,
  remaps?: Record<string, string>,
): Record<string, any> {
  let map = (parent as Record<PropertyKey, unknown>)[STITCH_KEY_VALUES] as StitchKeyMap | undefined;
  if (remaps != null) {
    const remapped: StitchKeyMap = Object.assign(Object.create(null), map);
    for (const name in remaps) {
      const alias = remaps[name]!;
      if (parent[alias] !== undefined) {
        remapped[name] = parent[alias];
      }
    }
    map = remapped;
  }
  if (map == null) {
    return parent;
  }
  const fields = Object.keys(map);
  if (!fields.length) {
    return parent;
  }
  const values = map;
  return new Proxy(parent, {
    get(target, prop, receiver) {
      if (prop === STITCH_KEY_VALUES) {
        return values;
      }
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(values, prop)) {
        return values[prop];
      }
      return Reflect.get(target, prop, receiver);
    },
    has(target, prop) {
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(values, prop)) {
        return true;
      }
      return Reflect.has(target, prop);
    },
  });
}
