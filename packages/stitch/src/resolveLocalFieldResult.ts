import {
  getNamedType,
  isAbstractType,
  isObjectType,
  Kind,
  print,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
  type ValueNode,
} from 'graphql';
import {
  getVariableValues,
  isExternalObject as isExternalObjectImport,
  type StitchingInfo,
  type Subschema,
} from '@graphql-tools/delegate';
import { mergeDeep, shouldIncludeNode, type VariableValues } from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import { getStitchingInfo } from './getStitchingInfo.js';

// Capture live ESM bindings once (vitest / Vite module-runner export-getter tax).
const isExternalObject = isExternalObjectImport;

// presence-based only: values are not type-checked, a null leaf counts as
// satisfied while a null object with a requested sub-selection does not
function valueSatisfiesSelectionSet(value: unknown, selectionSet: SelectionSetNode): boolean {
  if (Array.isArray(value)) {
    return value.every(item => valueSatisfiesSelectionSet(item, selectionSet));
  }
  if (value == null || typeof value !== 'object') {
    return false;
  }
  const objectValue = value as Record<string, unknown>;
  return selectionSet.selections.every(selection => {
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      return valueSatisfiesSelectionSet(value, selection.selectionSet);
    }
    if (selection.kind !== Kind.FIELD) {
      return false;
    }
    const responseKey = selection.alias?.value || selection.name.value;
    return (
      objectValue[responseKey] !== undefined &&
      (selection.selectionSet == null ||
        valueSatisfiesSelectionSet(objectValue[responseKey], selection.selectionSet))
    );
  });
}

/**
 * Takes a plain object produced by a local resolver and resolves it through
 * type merging when needed:
 *
 * - If the object already satisfies the requested selection set, it is
 *   returned as-is and no delegation happens. This is the fast path for
 *   resolvers that return complete values.
 * - If requested fields are missing but the object satisfies a merge key of
 *   the return type, only the missing fields are delegated to the owning
 *   subschema. The merge key is only the entry ticket; fields the object
 *   already carries are kept as-is and never fetched from the subschema, and
 *   the merged result keeps merging nested fields through the usual
 *   stitching flow.
 * - Payloads are raw resolver results keyed by literal field name, so
 *   aliased requests are matched by field name and aliased fields already in
 *   the payload are not fetched again. Hydrated results carry only literal
 *   field names; stitch `defaultMergedResolver` falls back to the field name
 *   when the aliased response key is absent, so incoming query aliases resolve
 *   with plain graphql-js semantics.
 * - When merge keys of several subschemas are satisfied, a subschema without
 *   computed field dependencies starts the delegation. Type merging stays
 *   enabled so the stitching planner resolves fields owned by other subschemas.
 * - Fields listed in `providedFields` (fields that have their own resolver on
 *   the stitched schema) are excluded from the required selection, because
 *   they are resolved locally anyway. When the remaining selection is already
 *   satisfied by the object, no delegation happens at all.
 * - Objects that satisfy no merge key, are already external, or are not
 *   objects at all are returned untouched, so missing non-nullable fields
 *   error downstream exactly as they would without this helper.
 */
export function resolveLocalFieldResult<TContext extends Record<string, any> = Record<string, any>>(
  result: any,
  context: TContext,
  info: GraphQLResolveInfo,
  stitchingInfo = getStitchingInfo<TContext>(info.schema),
  providedFields?: ReadonlySet<string> | ReadonlyMap<string, ReadonlySet<string>>,
  fieldNodesByField?: Record<string, Record<string, FieldNode[]>>,
): any {
  if (stitchingInfo == null || result == null) {
    return result;
  }
  return resolveOne(result, context, info, stitchingInfo, providedFields, fieldNodesByField);
}

function fragmentTypeApplies(
  info: GraphQLResolveInfo,
  typeConditionName: string | undefined,
  typeName: string,
): boolean {
  if (typeConditionName == null || typeConditionName === typeName) {
    return true;
  }
  const schema = info.schema;
  if (schema == null) {
    return true;
  }
  const condType = schema.getType(typeConditionName);
  const targetType = schema.getType(typeName);
  if (condType == null || targetType == null) {
    return false;
  }
  if (isAbstractType(condType)) {
    return !isAbstractType(targetType) ? schema.isSubType(condType, targetType as any) : true;
  }
  return condType === targetType;
}

function compareName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalizeValueNode(value: ValueNode): ValueNode {
  if (value.kind === Kind.OBJECT) {
    return {
      ...value,
      fields: [...value.fields]
        .sort((a, b) => compareName(a.name.value, b.name.value))
        .map(f => ({ ...f, value: canonicalizeValueNode(f.value) })),
    };
  }
  if (value.kind === Kind.LIST) {
    return {
      ...value,
      values: value.values.map(canonicalizeValueNode),
    };
  }
  return value;
}

function fieldArgsSignature(field: FieldNode): string {
  if (!field.arguments?.length) {
    return '';
  }
  return [...field.arguments]
    .sort((a, b) => compareName(a.name.value, b.name.value))
    .map(a => `${a.name.value}:${print(canonicalizeValueNode(a.value))}`)
    .join(',');
}

/**
 * True when `depSelections` includes an argued field whose response key matches
 * a client field with a different argument signature (recursively). Used so
 * canonical root args cannot hide nested arg mismatches after canonicalize.
 *
 * Repeated client selections that share a response key are all compared (for
 * example two `profile(...)` fields under the same parent), not only the first.
 */
type ScopedClientField = {
  field: FieldNode;
  /** Enclosing fragment type condition; null when unconditional. */
  typeCondition: string | null;
};

/**
 * True when two fragment type conditions can apply to the same runtime object.
 * Unconditional overlaps everything; interface/object pairs overlap when one
 * is a subtype of the other; disjoint concrete types do not.
 */
function typeConditionsOverlap(
  schema: GraphQLSchema | undefined,
  a: string | null,
  b: string | null,
): boolean {
  if (a == null || b == null || a === b) {
    return true;
  }
  if (schema == null) {
    return false;
  }
  const typeA = schema.getType(a);
  const typeB = schema.getType(b);
  if (typeA == null || typeB == null) {
    return false;
  }
  if (isAbstractType(typeA) && isObjectType(typeB)) {
    return schema.isSubType(typeA, typeB);
  }
  if (isAbstractType(typeB) && isObjectType(typeA)) {
    return schema.isSubType(typeB, typeA);
  }
  if (isAbstractType(typeA) && isAbstractType(typeB)) {
    return schema
      .getPossibleTypes(typeA)
      .some(candidate => schema.isSubType(typeB, candidate) || schema.isSubType(typeA, candidate));
  }
  return false;
}

function nestedSelectionArgsConflict(
  depSelections: readonly SelectionNode[],
  clientSelections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode> = {},
  varsForDirectives?: VariableValues,
  depTypeCondition: string | null = null,
  schema?: GraphQLSchema,
): boolean {
  const clientFieldsByKey = new Map<string, ScopedClientField[]>();
  const collectClientFields = (
    selections: readonly SelectionNode[],
    typeCondition: string | null,
  ): void => {
    for (const selection of selections) {
      if (varsForDirectives != null && !shouldIncludeNode(varsForDirectives, selection)) {
        continue;
      }
      if (selection.kind === Kind.FIELD) {
        const key = selection.alias?.value ?? selection.name.value;
        const list = clientFieldsByKey.get(key);
        const scoped = { field: selection, typeCondition };
        if (list) {
          list.push(scoped);
        } else {
          clientFieldsByKey.set(key, [scoped]);
        }
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        collectClientFields(
          selection.selectionSet.selections,
          selection.typeCondition?.name.value ?? typeCondition,
        );
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments[selection.name.value];
        if (fragment) {
          collectClientFields(fragment.selectionSet.selections, fragment.typeCondition.name.value);
        }
      }
    }
  };
  collectClientFields(clientSelections, null);
  for (const selection of depSelections) {
    if (varsForDirectives != null && !shouldIncludeNode(varsForDirectives, selection)) {
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      if (
        nestedSelectionArgsConflict(
          selection.selectionSet.selections,
          clientSelections,
          fragments,
          varsForDirectives,
          selection.typeCondition?.name.value ?? depTypeCondition,
          schema,
        )
      ) {
        return true;
      }
      continue;
    }
    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments[selection.name.value];
      if (
        fragment &&
        nestedSelectionArgsConflict(
          fragment.selectionSet.selections,
          clientSelections,
          fragments,
          varsForDirectives,
          fragment.typeCondition.name.value,
          schema,
        )
      ) {
        return true;
      }
      continue;
    }
    const key = selection.alias?.value ?? selection.name.value;
    const clientFields = clientFieldsByKey.get(key);
    if (clientFields == null || !clientFields.length) {
      continue;
    }
    // Compare branches that can apply to the same runtime object (unconditional
    // or overlapping type conditions), not only equal condition names.
    const applicable = clientFields.filter(scoped =>
      typeConditionsOverlap(schema, scoped.typeCondition, depTypeCondition),
    );
    if (!applicable.length) {
      continue;
    }
    const depArgsSig = fieldArgsSignature(selection);
    for (const { field: clientField } of applicable) {
      if (depArgsSig && depArgsSig !== fieldArgsSignature(clientField)) {
        return true;
      }
    }
    if (selection.selectionSet != null) {
      const nestedClientSelections = applicable.flatMap(
        ({ field: cf }) => cf.selectionSet?.selections ?? [],
      );
      if (
        nestedClientSelections.length &&
        nestedSelectionArgsConflict(
          selection.selectionSet.selections,
          nestedClientSelections,
          fragments,
          varsForDirectives,
          // Field descent enters a new object: parent fragment scope does not
          // describe the child's type conditions (User vs Details).
          null,
          schema,
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

// selections the value does not cover, so only those get delegated;
// the payload is a raw resolver result keyed by field name (aliases are a
// client-side concern); null composites are missing, null leaves are not
function getMissingSelections(
  value: unknown,
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode> = {},
  info?: GraphQLResolveInfo,
  typeName?: string,
  varsForDirectives?: VariableValues<Record<string, unknown>>,
  useResponseKey = false,
): SelectionNode[] {
  if (value == null || typeof value !== 'object') {
    return [...selections];
  }
  const objectValue = value as Record<string, unknown>;
  const missing: SelectionNode[] = [];
  for (const selection of selections) {
    if (varsForDirectives != null && !shouldIncludeNode(varsForDirectives, selection)) {
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      if (
        info != null &&
        typeName != null &&
        !fragmentTypeApplies(info, selection.typeCondition?.name.value, typeName)
      ) {
        continue;
      }
      const sub = getMissingSelections(
        value,
        selection.selectionSet.selections,
        fragments,
        info,
        typeName,
        varsForDirectives,
        useResponseKey,
      );
      if (sub.length) {
        missing.push({
          ...selection,
          selectionSet: { kind: Kind.SELECTION_SET, selections: sub },
        });
      }
      continue;
    }
    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments[selection.name.value];
      if (fragment == null) {
        missing.push(selection);
        continue;
      }
      if (
        info != null &&
        typeName != null &&
        !fragmentTypeApplies(info, fragment.typeCondition.name.value, typeName)
      ) {
        continue;
      }
      const sub = getMissingSelections(
        value,
        fragment.selectionSet.selections,
        fragments,
        info,
        typeName,
        varsForDirectives,
        useResponseKey,
      );
      if (sub.length) {
        missing.push({
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: fragment.typeCondition,
          directives: [...(fragment.directives ?? []), ...(selection.directives ?? [])],
          selectionSet: { kind: Kind.SELECTION_SET, selections: sub },
        });
      }
      continue;
    }
    const lookupKey = useResponseKey
      ? (selection.alias?.value ?? selection.name.value)
      : selection.name.value;
    const fieldValue = objectValue[lookupKey];
    if (fieldValue === undefined || (fieldValue === null && selection.selectionSet != null)) {
      missing.push(selection);
      continue;
    }
    if (selection.selectionSet != null) {
      if (Array.isArray(fieldValue)) {
        // ponytail: any incomplete item keeps the whole sub-selection, per-item
        // diffs are not worth it for list payloads
        const anyMissing = fieldValue.some(
          item =>
            getMissingSelections(
              item,
              selection.selectionSet!.selections,
              fragments,
              undefined,
              undefined,
              varsForDirectives,
              useResponseKey,
            ).length > 0,
        );
        if (anyMissing) {
          missing.push(selection);
        }
      } else {
        const sub = getMissingSelections(
          fieldValue,
          selection.selectionSet.selections,
          fragments,
          undefined,
          undefined,
          varsForDirectives,
          useResponseKey,
        );
        if (sub.length) {
          missing.push({
            ...selection,
            selectionSet: { kind: Kind.SELECTION_SET, selections: sub },
          });
        }
      }
    }
  }
  return missing;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function mergeLocalWithDelegated(local: unknown, resolved: unknown): unknown {
  if (Array.isArray(local) && Array.isArray(resolved)) {
    // Do not concatenate via mergeDeep. Merge by index when lengths match;
    // otherwise the delegated list is authoritative.
    if (local.length !== resolved.length) {
      return resolved;
    }
    return local.map((item, index) => mergeLocalWithDelegated(item, resolved[index]));
  }
  if (isPlainObject(local) && isPlainObject(resolved)) {
    // Merge both sources so non-enumerable ExternalObject symbols from the
    // delegated result survive. Nested type merging (e.g. Review.content after
    // a Product stub from @resolveTo) depends on those annotations; starting
    // from `local` alone strips them and leaves nested fields unresolved.
    const out = mergeDeep([local, resolved], false, false, false, true) as Record<string, unknown>;
    // Re-walk overlapping composite keys for list-aware merges (mergeDeep
    // concatenates equal-length arrays by default).
    for (const key of Object.keys(local)) {
      if (!Object.prototype.hasOwnProperty.call(resolved, key)) {
        continue;
      }
      const localVal = local[key];
      const resolvedVal = resolved[key];
      if (
        (Array.isArray(localVal) && Array.isArray(resolvedVal)) ||
        (isPlainObject(localVal) && isPlainObject(resolvedVal))
      ) {
        out[key] = mergeLocalWithDelegated(localVal, resolvedVal);
      }
    }
    return out;
  }
  // Delegated value wins on scalar / mismatched-shape overlaps.
  return resolved !== undefined ? resolved : local;
}

function resolveOne<TContext extends Record<string, any>>(
  value: unknown,
  context: TContext,
  info: GraphQLResolveInfo,
  stitchingInfo: StitchingInfo<TContext>,
  providedFields?: ReadonlySet<string> | ReadonlyMap<string, ReadonlySet<string>>,
  fieldNodesByField?: Record<string, Record<string, FieldNode[]>>,
): any {
  if (Array.isArray(value)) {
    return value.map(item =>
      handleMaybePromise(
        () => item,
        resolvedItem =>
          resolveOne(resolvedItem, context, info, stitchingInfo, providedFields, fieldNodesByField),
      ),
    );
  }
  if (
    value == null ||
    typeof value !== 'object' ||
    value instanceof Error ||
    isExternalObject(value)
  ) {
    return value;
  }
  const objectValue = value as Record<string, unknown>;
  const returnType = getNamedType(info.returnType);
  const typeName =
    typeof objectValue.__typename === 'string' ? objectValue.__typename : returnType.name;
  const mergedTypeInfo = stitchingInfo.mergedTypes[typeName];
  if (mergedTypeInfo == null) {
    return value;
  }
  let selections = info.fieldNodes.flatMap(fieldNode => fieldNode.selectionSet?.selections ?? []);
  const varsForDirectives = getVariableValues(info.variableValues);
  let skippedTypenameDep = false;
  const dependencyMissing: SelectionNode[] = [];
  const effectiveProvided =
    providedFields instanceof Map ? providedFields.get(typeName) : providedFields;
  if (effectiveProvided?.size) {
    // Local field resolvers are excluded from the required selection, but
    // their declared selectionSet dependencies (fieldNodesByField) must still
    // be hydrated when absent from the parent. Skip `__typename` - merge always
    // stamps it on the payload, and injecting it as a "missing" dep spuriously
    // delegates when the payload + local resolvers already cover the request.
    // Also skip deps already present on the value (e.g. merge-key `id`).
    const rawDependencies: FieldNode[] = [];
    const clientFields: FieldNode[] = [];
    const fieldDeps = fieldNodesByField?.[typeName] ?? stitchingInfo.fieldNodesByField?.[typeName];
    const filterSelections = (nodes: readonly SelectionNode[]): SelectionNode[] => {
      const kept: SelectionNode[] = [];
      for (const selection of nodes) {
        if (!shouldIncludeNode(varsForDirectives, selection)) {
          continue;
        }
        if (selection.kind === Kind.FIELD) {
          if (!effectiveProvided.has(selection.name.value)) {
            kept.push(selection);
            clientFields.push(selection);
            continue;
          }
          const deps = fieldDeps?.[selection.name.value];
          if (deps?.length) {
            for (const dep of deps) {
              if (dep.name.value === '__typename') {
                skippedTypenameDep = true;
                continue;
              }
              rawDependencies.push(dep);
            }
          }
          continue;
        }
        if (selection.kind === Kind.INLINE_FRAGMENT) {
          if (!fragmentTypeApplies(info, selection.typeCondition?.name.value, typeName)) {
            continue;
          }
          const sub = filterSelections(selection.selectionSet.selections);
          if (sub.length) {
            kept.push({
              ...selection,
              selectionSet: { kind: Kind.SELECTION_SET, selections: sub },
            });
          }
          continue;
        }
        const fragment = info.fragments?.[selection.name.value];
        if (fragment == null) {
          kept.push(selection);
          continue;
        }
        if (!fragmentTypeApplies(info, fragment.typeCondition.name.value, typeName)) {
          continue;
        }
        const sub = filterSelections(fragment.selectionSet.selections);
        if (sub.length) {
          kept.push({
            kind: Kind.INLINE_FRAGMENT,
            typeCondition: fragment.typeCondition,
            directives: [...(fragment.directives ?? []), ...(selection.directives ?? [])],
            selectionSet: { kind: Kind.SELECTION_SET, selections: sub },
          });
        }
      }
      return kept;
    };
    selections = filterSelections(selections);
    for (const dep of rawDependencies) {
      if (!shouldIncludeNode(varsForDirectives, dep)) {
        continue;
      }
      const depKey = dep.alias?.value ?? dep.name.value;
      const depArgsSig = fieldArgsSignature(dep);
      // An argued dependency (e.g. `profile(lang: "tr") { id }`) cannot be
      // satisfied by a payload property populated for a client field with
      // different arguments (e.g. `profile(lang: "en")`), and isolated
      // `__mesh_rss_*` aliases must be checked by response key rather than
      // schema field name.
      if (depArgsSig) {
        const conflictingClientField = clientFields.some(
          cf =>
            (cf.alias?.value ?? cf.name.value) === depKey &&
            (cf.name.value !== dep.name.value || fieldArgsSignature(cf) !== depArgsSig),
        );
        if (conflictingClientField) {
          dependencyMissing.push(dep);
          continue;
        }
      }
      // Root args can match after canonicalize while nested argued fields
      // differ (friends(limit:10) vs friends(limit:1)). Compare every repeated
      // client selection that shares the dependency response key.
      if (dep.selectionSet != null) {
        const matchingClients = clientFields.filter(
          cf => (cf.alias?.value ?? cf.name.value) === depKey && cf.name.value === dep.name.value,
        );
        const nestedClientSelections = matchingClients.flatMap(
          cf => cf.selectionSet?.selections ?? [],
        );
        if (
          nestedClientSelections.length &&
          nestedSelectionArgsConflict(
            dep.selectionSet.selections,
            nestedClientSelections,
            info.fragments,
            varsForDirectives,
            null,
            info.schema,
          )
        ) {
          dependencyMissing.push(dep);
          continue;
        }
      }
      // Skip only when the dependency selection is fully present at its
      // response key. Own properties set to undefined and partial nested
      // objects (e.g. `seller: { id }` while deps need `seller { name }`) still
      // hydrate.
      const depMissing = getMissingSelections(
        objectValue,
        [dep],
        info.fragments,
        info,
        typeName,
        varsForDirectives,
        true,
      );
      if (depMissing.length) {
        dependencyMissing.push(...depMissing);
      }
    }
  }
  const clientMissing = getMissingSelections(
    value,
    selections,
    info.fragments,
    info,
    typeName,
    varsForDirectives,
  );
  const missingSelections = dependencyMissing.length
    ? [...clientMissing, ...dependencyMissing]
    : clientMissing;
  if (!missingSelections.length) {
    // No-fetch path: when we skipped a `__typename` dependency, stamp it on a
    // copy (do not invent one for abstract return types).
    if (
      skippedTypenameDep &&
      objectValue.__typename == null &&
      !isAbstractType(returnType) &&
      typeof typeName === 'string'
    ) {
      return { ...objectValue, __typename: typeName };
    }
    return value;
  }
  const selectionSet: SelectionSetNode = {
    kind: Kind.SELECTION_SET,
    selections: missingSelections,
  };
  // Single-key selectionSets and multi-entryPoint key sets must compete in one
  // list. Otherwise a computed-only owner (e.g. inventory `@requires`) that
  // shares `{ id }` wins before the real Product owner living only in
  // entryPointSelectionSets.
  const candidates: Array<[Subschema<any, any, any, TContext>, SelectionSetNode[]]> = [];
  for (const [subschema, keySelectionSet] of mergedTypeInfo.selectionSets) {
    candidates.push([subschema, [keySelectionSet]]);
  }
  if (mergedTypeInfo.entryPointSelectionSets) {
    for (const [subschema, keySelectionSets] of mergedTypeInfo.entryPointSelectionSets) {
      candidates.push([subschema, keySelectionSets]);
    }
  }
  candidates.sort(
    ([a], [b]) =>
      Number(Boolean(a.merge?.[typeName]?.fields)) - Number(Boolean(b.merge?.[typeName]?.fields)),
  );
  for (const [subschema, keySelectionSets] of candidates) {
    if (!keySelectionSets.some(ks => valueSatisfiesSelectionSet(value, ks))) {
      continue;
    }
    const resolver = mergedTypeInfo.resolvers.get(subschema);
    if (resolver == null) {
      continue;
    }
    // Add __typename on a separate payload so the resolver's returned object
    // is not mutated.
    const mergePayload =
      objectValue.__typename == null && !isAbstractType(returnType)
        ? { ...objectValue, __typename: typeName }
        : objectValue;
    return handleMaybePromise(
      () =>
        resolver(
          mergePayload,
          context,
          info,
          subschema,
          selectionSet,
          undefined,
          returnType,
          false,
        ),
      // mergePayload comes first so the delegation result wins on overlaps, while
      // payload fields outside the delegated selection (like the key) survive;
      // respectNonEnumerableSymbols keeps the external object annotation intact
      resolved => mergeLocalWithDelegated(mergePayload, resolved),
    );
  }
  return value;
}
