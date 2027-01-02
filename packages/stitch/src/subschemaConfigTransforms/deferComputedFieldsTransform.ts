import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  TypeInfo,
  visit,
  visitWithTypeInfo,
  type DocumentNode,
  type FieldNode,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import {
  getVariableValues,
  type DelegationContext,
  type SubschemaConfig,
  type Transform,
} from '@graphql-tools/delegate';
import { collectFields, parseSelectionSet, type ExecutionRequest } from '@graphql-tools/utils';
import { markPlannerStitchKeyInject, mergeKeyResponseName } from '../backbone/stitchKeyAlias.js';

function hasConditionalDirectives(field: FieldNode): boolean {
  return (
    field.directives?.some(
      directive => directive.name.value === 'skip' || directive.name.value === 'include',
    ) === true
  );
}

/** True when every field in the selection (recursively) is unconditional. */
function isUnconditionalSelection(selection: SelectionNode): boolean {
  if (selection.kind === Kind.FIELD) {
    if (hasConditionalDirectives(selection)) {
      return false;
    }
    if (selection.selectionSet) {
      return selection.selectionSet.selections.every(isUnconditionalSelection);
    }
    return true;
  }
  if (selection.kind === Kind.INLINE_FRAGMENT) {
    return selection.selectionSet.selections.every(isUnconditionalSelection);
  }
  return false;
}

/**
 * Computed-field deferral: keep computed fields on the single
 * subschema schema (so merge nodes can select them), but strip them from
 * outbound requests that are not an internal merge node. Internal merge nodes
 * set `skipTypeMerging` and use a merge entry `fieldName`; a client query that
 * happens to call the same root field still goes through deferral.
 *
 * Shared merge entries such as federation `_entities` are used for every
 * entity type. On those nodes, still strip computed fields nested under a
 * different entity than the one being merged (e.g. Product.acceptsNewReviews
 * under a User `_entities` selection). Only the entity type(s) in this node's
 * representations / top-level fragments may keep their computed fields.
 *
 * When a computed field is stripped, inject the type's merge-key fields
 * (`@key` / `selectionSet`) so the parent still carries identity for later
 * leftover nodes. Nested key selections are preserved as parsed field nodes
 * and merged into already-selected parent fields when needed.
 */
export class DeferComputedFieldsTransform<TContext = Record<string, any>> implements Transform<
  Record<string, any>,
  TContext
> {
  private readonly computedByType: Map<string, Set<string>>;
  private readonly keyFieldsByType: Map<string, FieldNode[]>;
  private readonly mergeEntryFieldNames: Set<string>;
  private readonly mergeEntryFieldToTypes: Map<string, Set<string>>;
  private readonly schema: GraphQLSchema;

  constructor(
    schema: GraphQLSchema,
    computedByType: Map<string, Set<string>>,
    keyFieldsByType: Map<string, FieldNode[]>,
    mergeEntryFieldNames: Set<string>,
    mergeEntryFieldToTypes: Map<string, Set<string>>,
  ) {
    this.schema = schema;
    this.computedByType = computedByType;
    this.keyFieldsByType = keyFieldsByType;
    this.mergeEntryFieldNames = mergeEntryFieldNames;
    this.mergeEntryFieldToTypes = mergeEntryFieldToTypes;
  }

  transformRequest(
    originalRequest: ExecutionRequest,
    delegationContext: DelegationContext<TContext>,
  ): ExecutionRequest {
    const isMergeNode =
      delegationContext.skipTypeMerging === true &&
      this.mergeEntryFieldNames.has(delegationContext.fieldName);

    if (isMergeNode) {
      const preserveComputedOnTypes = entityTypesBeingMerged(
        originalRequest,
        delegationContext,
        this.mergeEntryFieldToTypes,
        this.schema,
      );
      // Dedicated merge entries (e.g. `_products` for Product only) preserve
      // computed fields on that type. Shared `_entities` nodes only preserve
      // the type(s) actually represented in this request.
      return {
        ...originalRequest,
        document: stripComputedFields(
          originalRequest.document,
          this.schema,
          this.computedByType,
          this.keyFieldsByType,
          preserveComputedOnTypes,
        ),
      };
    }

    return {
      ...originalRequest,
      document: stripComputedFields(
        originalRequest.document,
        this.schema,
        this.computedByType,
        this.keyFieldsByType,
      ),
    };
  }
}

/**
 * Expand abstract registered merge types to their possible concretes. A
 * dedicated `_products` entry may register only `Product` while selections use
 * `... on Book { price }` and Book inherits Product's computed config.
 */
function expandWithPossibleTypes(types: Set<string>, schema: GraphQLSchema): Set<string> {
  const out = new Set(types);
  for (const name of types) {
    const t = schema.getType(name);
    if (t && isAbstractType(t)) {
      for (const pt of schema.getPossibleTypes(t)) {
        out.add(pt.name);
      }
    }
  }
  return out;
}

/**
 * Expand concrete represented types with interfaces they implement. A Book
 * representation must also preserve `... on Product { price }` when Book
 * implements Product — stripComputedFields keys off the parent type name.
 */
function expandWithImplementedInterfaces(types: Set<string>, schema: GraphQLSchema): Set<string> {
  const out = new Set(types);
  for (const name of types) {
    const t = schema.getType(name);
    if (t && isObjectType(t)) {
      for (const iface of t.getInterfaces()) {
        out.add(iface.name);
      }
    }
  }
  return out;
}

/**
 * Entity type names this merge node is fetching. Prefer `__typename` on the
 * representations / keys argument; fall back to top-level inline fragments
 * under the merge field; finally fall back to every type that uses this merge
 * entry. Dedicated merge entries always preserve their registered type so
 * unrelated array args (e.g. filters with foreign __typename) cannot strip
 * that type's computed fields from its own node.
 */
function entityTypesBeingMerged(
  request: ExecutionRequest,
  delegationContext: DelegationContext<any>,
  mergeEntryFieldToTypes: Map<string, Set<string>>,
  schema: GraphQLSchema,
): Set<string> | undefined {
  const registered = mergeEntryFieldToTypes.get(delegationContext.fieldName);

  // Dedicated merge entry (_products -> Product): always preserve that type
  // and concretes that inherit the interface merge entry.
  if (registered?.size === 1) {
    return expandWithPossibleTypes(registered, schema);
  }

  const fromReps = typenamesFromRepresentationArgs(delegationContext.args, request.variables);
  if (fromReps?.size) {
    if (registered?.size) {
      const expandedRegistered = expandWithPossibleTypes(registered, schema);
      const filtered = new Set([...fromReps].filter(t => expandedRegistered.has(t)));
      if (filtered.size) {
        return expandWithImplementedInterfaces(filtered, schema);
      }
    } else {
      return expandWithImplementedInterfaces(fromReps, schema);
    }
  }

  const fromDoc = typenamesFromMergeFieldFragments(request.document, delegationContext.fieldName);
  if (fromDoc?.size) {
    return expandWithImplementedInterfaces(fromDoc, schema);
  }

  return registered ? expandWithPossibleTypes(registered, schema) : registered;
}

/** Argument / variable names that carry batched entity keys or representations. */
const REPRESENTATION_ARG_NAMES = new Set(['representations', 'keys']);

/**
 * Collect `__typename` only from representation/key arrays. Do not scan every
 * array arg or variable (unrelated filters can carry foreign typenames).
 */
function typenamesFromRepresentationArgs(
  args: Record<string, any> | undefined,
  variables: Record<string, any> | undefined,
): Set<string> | undefined {
  const types = new Set<string>();
  const scan = (record: Record<string, any> | undefined) => {
    if (!record) {
      return;
    }
    for (const name of REPRESENTATION_ARG_NAMES) {
      const value = record[name];
      if (!Array.isArray(value)) {
        continue;
      }
      for (const item of value) {
        if (
          item != null &&
          typeof item === 'object' &&
          typeof (item as { __typename?: unknown }).__typename === 'string'
        ) {
          types.add((item as { __typename: string }).__typename);
        }
      }
    }
  };
  scan(args);
  scan(variables);
  return types.size ? types : undefined;
}

function typenamesFromMergeFieldFragments(
  document: DocumentNode,
  mergeFieldName: string,
): Set<string> | undefined {
  const types = new Set<string>();
  for (const def of document.definitions) {
    if (def.kind !== Kind.OPERATION_DEFINITION) {
      continue;
    }
    for (const sel of def.selectionSet.selections) {
      if (sel.kind !== Kind.FIELD || sel.name.value !== mergeFieldName || !sel.selectionSet) {
        continue;
      }
      for (const inner of sel.selectionSet.selections) {
        if (inner.kind === Kind.INLINE_FRAGMENT && inner.typeCondition) {
          types.add(inner.typeCondition.name.value);
        }
      }
    }
  }
  return types.size ? types : undefined;
}

function stripComputedFields(
  document: DocumentNode,
  schema: GraphQLSchema,
  computedByType: Map<string, Set<string>>,
  keyFieldsByType: Map<string, FieldNode[]>,
  preserveComputedOnTypes?: Set<string>,
): DocumentNode {
  if (!computedByType.size) {
    return document;
  }

  const typeInfo = new TypeInfo(schema);
  return visit(
    document,
    visitWithTypeInfo(typeInfo, {
      [Kind.SELECTION_SET]: {
        leave(node) {
          const parentType = typeInfo.getParentType();
          if (parentType == null) {
            return node;
          }
          const typeName = getNamedType(parentType).name;
          if (preserveComputedOnTypes?.has(typeName)) {
            return node;
          }
          const computed = computedByType.get(typeName);
          if (!computed?.size) {
            return node;
          }
          const keys = keyFieldsByType.get(typeName);
          const usedResponseNames = collectResponseNames(node.selections);
          const selections = filterComputedSelections(
            node.selections,
            computed,
            keys,
            usedResponseNames,
          );
          if (selections === node.selections) {
            return node;
          }
          if (!selections.length) {
            return null;
          }
          return {
            kind: Kind.SELECTION_SET,
            selections,
          };
        },
      },
    }),
  );
}

/** Deep-merge `source` selection fields into `target` (by response name). */
function mergeSelectionSets(target: SelectionSetNode, source: SelectionSetNode): SelectionSetNode {
  const next: SelectionNode[] = [...target.selections];
  const indexByKey = new Map<string, number>();
  for (let i = 0; i < next.length; i++) {
    const sel = next[i]!;
    if (sel.kind === Kind.FIELD) {
      indexByKey.set(sel.alias?.value ?? sel.name.value, i);
    }
  }
  for (const sel of source.selections) {
    if (sel.kind !== Kind.FIELD) {
      next.push(sel);
      continue;
    }
    const key = sel.alias?.value ?? sel.name.value;
    const existingIdx = indexByKey.get(key);
    if (existingIdx == null) {
      indexByKey.set(key, next.length);
      next.push(sel);
      continue;
    }
    const existing = next[existingIdx]!;
    if (existing.kind === Kind.FIELD && existing.selectionSet != null && sel.selectionSet != null) {
      next[existingIdx] = {
        ...existing,
        selectionSet: mergeSelectionSets(existing.selectionSet, sel.selectionSet),
      };
    } else if (
      existing.kind === Kind.FIELD &&
      existing.selectionSet == null &&
      sel.selectionSet != null
    ) {
      next[existingIdx] = sel;
    }
  }
  return { kind: Kind.SELECTION_SET, selections: next };
}

function collectResponseNames(selections: readonly SelectionNode[]): Set<string> {
  const names = new Set<string>();
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      names.add(selection.alias?.value ?? selection.name.value);
    }
  }
  return names;
}

function allocateKeyResponseName(fieldName: string, usedResponseNames: Set<string>): string {
  if (!usedResponseNames.has(fieldName)) {
    usedResponseNames.add(fieldName);
    return fieldName;
  }
  let i = 0;
  let candidate: string;
  do {
    candidate = `__stitch_key_${fieldName}_${i++}`;
  } while (usedResponseNames.has(candidate));
  usedResponseNames.add(candidate);
  return candidate;
}

function filterComputedSelections(
  selections: readonly SelectionNode[],
  computed: Set<string>,
  keyFields: FieldNode[] | undefined,
  usedResponseNames: Set<string>,
): SelectionNode[] {
  let strippedComputed = false;
  // Only unconditional fields under the key's response name satisfy merge-key
  // identity. Other aliases or @skip/@include-guarded fields must not suppress it.
  const presentUnconditional = new Map<string, number>();
  const next: SelectionNode[] = [];
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      if (computed.has(selection.name.value)) {
        strippedComputed = true;
        continue;
      }
      if (isUnconditionalSelection(selection)) {
        presentUnconditional.set(mergeKeyResponseName(selection), next.length);
      }
    }
    next.push(selection);
  }
  if (!strippedComputed) {
    return selections as SelectionNode[];
  }
  // The computed field stays on the schema so prepareGatewayDocument does not
  // inject key + __typename deps for it, restore identity fields here when a
  // computed leaf was the only pick.
  if (!presentUnconditional.has('__typename')) {
    next.unshift({
      kind: Kind.FIELD,
      name: { kind: Kind.NAME, value: '__typename' },
    });
    for (const [name, idx] of presentUnconditional) {
      presentUnconditional.set(name, idx + 1);
    }
    presentUnconditional.set('__typename', 0);
    usedResponseNames.add('__typename');
  }
  if (keyFields) {
    for (const keyField of keyFields) {
      if (computed.has(keyField.name.value)) {
        continue;
      }
      const keyName = mergeKeyResponseName(keyField);
      const presentIdx = presentUnconditional.get(keyName);
      const present = presentIdx == null ? undefined : next[presentIdx];
      const existingIdx =
        present?.kind === Kind.FIELD && present.name.value === keyField.name.value
          ? presentIdx
          : undefined;
      if (existingIdx == null) {
        const responseName = allocateKeyResponseName(keyName, usedResponseNames);
        const injected: FieldNode =
          responseName === keyName
            ? keyField
            : markPlannerStitchKeyInject(
                {
                  ...keyField,
                  alias: { kind: Kind.NAME, value: responseName },
                },
                keyName,
              );
        presentUnconditional.set(keyName, next.length);
        next.push(injected);
        continue;
      }
      // Parent already selected (e.g. `organization { name }`) while the merge
      // key needs nested identity (`organization { id }`). Merge children.
      const existing = next[existingIdx];
      if (
        existing?.kind === Kind.FIELD &&
        keyField.selectionSet != null &&
        existing.selectionSet != null
      ) {
        next[existingIdx] = {
          ...existing,
          selectionSet: mergeSelectionSets(existing.selectionSet, keyField.selectionSet),
        };
      } else if (
        existing?.kind === Kind.FIELD &&
        keyField.selectionSet != null &&
        existing.selectionSet == null
      ) {
        next[existingIdx] = keyField;
      }
    }
  }
  return next;
}

/** Top-level FieldNodes from a merge key selectionSet (nested children kept). */
function collectKeyFieldNodes(
  schema: GraphQLSchema,
  typeName: string,
  selectionSetStr: string | undefined,
): FieldNode[] {
  if (!selectionSetStr) {
    return [];
  }
  const type = schema.getType(typeName);
  if (!type || !isObjectType(type)) {
    return [];
  }
  const parsed = parseSelectionSet(selectionSetStr, { noLocation: true });
  const collected = collectFields(schema, {}, getVariableValues(undefined), type, parsed);
  const fields: FieldNode[] = [];
  for (const [, nodes] of collected.fields) {
    const first = nodes[0];
    if (first != null) {
      fields.push(first);
    }
  }
  return fields;
}

function mergeKeyFieldNodes(into: Map<string, FieldNode>, nodes: FieldNode[]) {
  for (const node of nodes) {
    const key = mergeKeyResponseName(node);
    const existing = into.get(key);
    if (existing == null) {
      into.set(key, node);
      continue;
    }
    // Prefer the selection that carries nested children when both exist;
    // when both have children, merge so nested key fields from every entry
    // point are preserved (e.g. organization { id } ∪ organization { slug }).
    if (node.selectionSet != null && existing.selectionSet != null) {
      into.set(key, {
        ...existing,
        selectionSet: mergeSelectionSets(existing.selectionSet, node.selectionSet),
      });
    } else if (node.selectionSet != null && existing.selectionSet == null) {
      into.set(key, node);
    }
  }
}

/**
 * Single-subschema request deferral for computed fields (`computed: true` + `selectionSet`).
 */
export function deferComputedFieldsTransformer(
  subschemaConfig: SubschemaConfig,
): Array<SubschemaConfig> {
  if (subschemaConfig.merge == null) {
    return [subschemaConfig];
  }

  const computedByType = new Map<string, Set<string>>();
  const keyFieldsByType = new Map<string, FieldNode[]>();
  const mergeEntryFieldNames = new Set<string>();
  const mergeEntryFieldToTypes = new Map<string, Set<string>>();
  const schema = subschemaConfig.schema;

  const addMergeEntry = (fieldName: string | undefined, typeName: string) => {
    if (!fieldName) {
      return;
    }
    mergeEntryFieldNames.add(fieldName);
    let types = mergeEntryFieldToTypes.get(fieldName);
    if (!types) {
      types = new Set();
      mergeEntryFieldToTypes.set(fieldName, types);
    }
    types.add(typeName);
  };

  for (const typeName in subschemaConfig.merge) {
    const mergedTypeConfig = subschemaConfig.merge[typeName]!;
    addMergeEntry(mergedTypeConfig.fieldName, typeName);
    for (const entry of mergedTypeConfig.entryPoints ?? []) {
      addMergeEntry(entry.fieldName, typeName);
    }

    const keys = new Map<string, FieldNode>();
    mergeKeyFieldNodes(keys, collectKeyFieldNodes(schema, typeName, mergedTypeConfig.selectionSet));
    for (const entry of mergedTypeConfig.entryPoints ?? []) {
      mergeKeyFieldNodes(keys, collectKeyFieldNodes(schema, typeName, entry.selectionSet));
    }
    if (keys.size) {
      keyFieldsByType.set(typeName, [...keys.values()]);
    }

    if (!mergedTypeConfig.fields) {
      continue;
    }
    let computed: Set<string> | undefined;
    for (const fieldName in mergedTypeConfig.fields) {
      const fieldConfig = mergedTypeConfig.fields[fieldName];
      if (fieldConfig?.computed && fieldConfig.selectionSet) {
        computed ||= new Set();
        computed.add(fieldName);
      }
    }
    if (computed?.size) {
      computedByType.set(typeName, computed);
    }
  }

  // Concrete types inherit computed-field / key config from implemented
  // interfaces (and other supported supertypes) when they have no explicit
  // merge config of their own for those fields.
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isObjectType(type)) {
      continue;
    }
    const explicitComputed = computedByType.get(type.name);
    const explicitKeys = keyFieldsByType.get(type.name);
    let inheritedComputed: Set<string> | undefined;
    const inheritedKeys = new Map<string, FieldNode>();
    for (const iface of type.getInterfaces()) {
      if (!isInterfaceType(iface)) {
        continue;
      }
      const ifaceComputed = computedByType.get(iface.name);
      if (ifaceComputed?.size) {
        inheritedComputed ||= new Set();
        for (const fieldName of ifaceComputed) {
          // Preserve explicit concrete-type config when present.
          if (!explicitComputed?.has(fieldName)) {
            inheritedComputed.add(fieldName);
          }
        }
      }
      const ifaceKeys = keyFieldsByType.get(iface.name);
      if (ifaceKeys?.length && !explicitKeys?.length) {
        mergeKeyFieldNodes(inheritedKeys, ifaceKeys);
      }
    }
    if (inheritedComputed?.size) {
      const merged = new Set(explicitComputed);
      for (const fieldName of inheritedComputed) {
        merged.add(fieldName);
      }
      computedByType.set(type.name, merged);
    }
    if (inheritedKeys.size && !explicitKeys?.length) {
      keyFieldsByType.set(type.name, [...inheritedKeys.values()]);
    }
  }

  if (!computedByType.size) {
    return [subschemaConfig];
  }

  const transform = new DeferComputedFieldsTransform(
    schema,
    computedByType,
    keyFieldsByType,
    mergeEntryFieldNames,
    mergeEntryFieldToTypes,
  );
  return [
    {
      ...subschemaConfig,
      transforms: [transform, ...(subschemaConfig.transforms ?? [])],
    },
  ];
}
