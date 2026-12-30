import {
  doTypesOverlap,
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isNullableType,
  isObjectType,
  isUnionType,
  Kind,
  print,
  visit,
  type DirectiveNode,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
  type VariableDefinitionNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import { buildEntityListDocument } from './entityListDocument.js';
import {
  buildBatchedMergeDocument,
  getBatchedMergeEntry,
  inferMergeArgName,
} from './mergeEntry.js';
import { assignEntityLists } from './plan/optimize/entityLists.js';
import { getReusedResponseNames } from './plan/optimize/reusedResponseNames.js';
import { knownRequestSelection, memoRequestSelection } from './plan/planCaches.js';
import { fieldNamesFromProvidesSelectionSet } from './plan/provides.js';
import { getNestedProvidesSelectionSet } from './plan/providesAndAvailability.js';
import { planFieldNodesByField } from './plan/resolveTo/deps.js';
import type { PlanCtx } from './plan/resolveTo/deps.js';
import { fieldGateKey, flattenSameTypeSelections } from './plan/selection/setBasics.js';
import {
  fragmentFilterCache,
  nextFilteredFragmentName,
  sharesFragments,
  withReferencedFragments,
} from './referencedFragments.js';
import { asRunIfDnf, isNeverRunIf, runIfKey } from './runIf.js';
import type { PlanDraftNode, StitchBatchAlias, StitchRunIf, StitchRunIfClause } from './types.js';

const TYPENAME_FIELD: FieldNode = {
  kind: Kind.FIELD,
  name: { kind: Kind.NAME, value: '__typename' },
};

function isSkipIncludeDirective(name: string): boolean {
  return name === 'include' || name === 'skip';
}

function pushOrMergeField(next: SelectionNode[], seen: Map<string, number>, sel: FieldNode): void {
  const responseKey = sel.alias?.value ?? sel.name.value;
  // Keep independently gated same-key fields (name @include($a) vs name @include($b)).
  // Ungated fields keep the bare response key (master sticky plan path).
  const key =
    sel.directives != null && sel.directives.length > 0
      ? `${responseKey}\0${fieldGateKey(sel)}`
      : responseKey;
  const idx = seen.get(key);
  if (idx != null) {
    const prev = next[idx];
    if (prev?.kind === Kind.FIELD && (sel.selectionSet || prev.selectionSet)) {
      const sels = [
        ...(prev.selectionSet?.selections ?? []),
        ...(sel.selectionSet?.selections ?? []),
      ];
      next[idx] = {
        ...prev,
        selectionSet: sels.length ? { kind: Kind.SELECTION_SET, selections: sels } : undefined,
      };
    }
    return;
  }
  seen.set(key, next.length);
  next.push(sel);
}

/** True when any direct child field carries @include/@skip. */
function childFieldsAreGated(selectionSet: SelectionSetNode): boolean {
  return selectionSet.selections.some(s => {
    if (s.kind !== Kind.FIELD || s.directives == null || s.directives.length === 0) {
      return false;
    }
    return s.directives.some(d => isSkipIncludeDirective(d.name.value));
  });
}

/**
 * True when a fragment type condition can apply under `parentType` on the
 * target schema (same rule as GraphQL execution: types must overlap).
 */
function fragmentTypeOverlapsParent(
  schema: GraphQLSchema,
  parentType: GraphQLNamedType,
  typeConditionName: string,
): boolean {
  const condType = schema.getType(typeConditionName);
  if (!condType || !(isObjectType(condType) || isAbstractType(condType))) {
    return false;
  }
  if (!(isObjectType(parentType) || isAbstractType(parentType))) {
    return false;
  }
  return doTypesOverlap(schema, parentType, condType);
}

/**
 * True when every nested field in `selectionSet` exists on the target type
 * (recursively). Used before injecting key deps so incomplete composite keys
 * (warehouse { code } when target lacks code) are dropped rather than sent.
 */
function nestedDepsExistOnTarget(
  selectionSet: SelectionSetNode,
  typeName: string,
  schema: GraphQLSchema,
  fragments: Record<
    string,
    {
      typeCondition: { name: { value: string } };
      selectionSet: SelectionSetNode;
      directives?: readonly DirectiveNode[];
    }
  >,
): boolean {
  const type = schema.getType(typeName);
  if (!type) {
    return false;
  }
  if (isUnionType(type)) {
    for (const sel of selectionSet.selections) {
      if (sel.kind === Kind.FIELD) {
        if (sel.name.value === '__typename') {
          continue;
        }
        return false;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const on = sel.typeCondition?.name.value ?? typeName;
        if (
          (sel.typeCondition && !fragmentTypeOverlapsParent(schema, type, on)) ||
          !nestedDepsExistOnTarget(sel.selectionSet, on, schema, fragments)
        ) {
          return false;
        }
      } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const frag = fragments[sel.name.value];
        if (
          !frag ||
          !fragmentTypeOverlapsParent(schema, type, frag.typeCondition.name.value) ||
          !nestedDepsExistOnTarget(
            frag.selectionSet,
            frag.typeCondition.name.value,
            schema,
            fragments,
          )
        ) {
          return false;
        }
      }
    }
    return true;
  }
  if (!('getFields' in type)) {
    return false;
  }
  const fields = (type as { getFields(): Record<string, { type: any }> }).getFields();
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      const field = fields[sel.name.value];
      if (!field) {
        return false;
      }
      if (
        sel.selectionSet &&
        !nestedDepsExistOnTarget(
          sel.selectionSet,
          (getNamedType(field.type as any) as unknown as { name: string }).name,
          schema,
          fragments,
        )
      ) {
        return false;
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      const on = sel.typeCondition?.name.value ?? typeName;
      if (
        (sel.typeCondition && !fragmentTypeOverlapsParent(schema, type, on)) ||
        !nestedDepsExistOnTarget(sel.selectionSet, on, schema, fragments)
      ) {
        return false;
      }
    } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const frag = fragments[sel.name.value];
      if (
        !frag ||
        !fragmentTypeOverlapsParent(schema, type, frag.typeCondition.name.value) ||
        !nestedDepsExistOnTarget(
          frag.selectionSet,
          frag.typeCondition.name.value,
          schema,
          fragments,
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Filter an injected key-dependency field against the target subgraph.
 * Drops the dep when the field is absent or a required nested child is missing
 * on the target; otherwise returns the dep with nested selections filtered.
 */
function filterInjectedDepField(
  dep: FieldNode,
  fields: Record<string, { type: any }>,
  schema: GraphQLSchema,
  fragments: Record<
    string,
    {
      typeCondition: { name: { value: string } };
      selectionSet: SelectionSetNode;
      directives?: readonly DirectiveNode[];
    }
  >,
  fieldNodesByField?: Record<string, Record<string, FieldNode[]>>,
): FieldNode | null {
  if (dep.name.value === '__typename') {
    return null;
  }
  const field = fields[dep.name.value];
  if (!field) {
    return null;
  }
  if (!dep.selectionSet?.selections.length) {
    return dep;
  }
  const childTypeName = (getNamedType(field.type as any) as unknown as { name: string }).name;
  if (!nestedDepsExistOnTarget(dep.selectionSet, childTypeName, schema, fragments)) {
    return null;
  }
  return {
    ...dep,
    selectionSet: filterSelectionSetForSubschema(
      dep.selectionSet,
      childTypeName,
      schema,
      fragments,
      fieldNodesByField,
    ),
  };
}

/**
 * What `@provides` lets a subgraph return in the selection set being filtered,
 * even when the type does not declare it (external on that subgraph). It holds
 * inside fragments too, so pass it on to them unchanged.
 */
export interface ProvidedLeafFilter {
  has: (typeName: string, fieldName: string) => boolean;
  /** The filter for the selection set of `parentTypeName.fieldName`. */
  below: (parentTypeName: string, fieldName: string) => ProvidedLeafFilter;
}

function providedLeafFilterFor(
  subschema: Subschema,
  stitchingInfo: StitchingInfo | undefined,
  gatewaySchema: GraphQLSchema | undefined,
): ProvidedLeafFilter | undefined {
  if (!stitchingInfo) {
    return undefined;
  }
  const schema = targetSchema(subschema);
  const known = new Map<string, ProvidedLeafFilter>();
  const ids = new Map<ProvidedLeafFilter, number>();
  // Equal filters are one object, and each remembers its answers. The filters
  // below a recursive interface share most of their parts, so without this the
  // work doubles with every level of the query.
  const filterOf = (
    key: string,
    has: ProvidedLeafFilter['has'],
    below: ProvidedLeafFilter['below'],
  ): ProvidedLeafFilter => {
    let filter = known.get(key);
    if (!filter) {
      filter = { has: memoizeByNames(has), below: memoizeByNames(below) };
      known.set(key, filter);
      ids.set(filter, ids.size);
    }
    return filter;
  };
  const nothing: ProvidedLeafFilter = { has: () => false, below: () => nothing };
  const listed = (selectionSet: SelectionSetNode | undefined): ProvidedLeafFilter => {
    if (!selectionSet) {
      return nothing;
    }
    const namesByType = new Map<string, Set<string>>();
    return filterOf(
      print(selectionSet),
      (typeName, fieldName) => {
        let names = namesByType.get(typeName);
        if (!names) {
          names = fieldNamesFromProvidesSelectionSet(selectionSet, typeName, gatewaySchema);
          namesByType.set(typeName, names);
        }
        return names.has(fieldName);
      },
      (typeName, fieldName) =>
        listed(
          getNestedProvidesSelectionSet(
            { providedSelectionSet: selectionSet },
            fieldName,
            typeName,
            gatewaySchema,
          ),
        ),
    );
  };
  const combine = (
    operator: '&' | '|',
    filters: readonly ProvidedLeafFilter[],
  ): ProvidedLeafFilter => {
    const parts = [...new Set(filters)];
    if (parts.length === 1) {
      return parts[0]!;
    }
    return filterOf(
      operator + parts.map(part => ids.get(part)).join(operator),
      (typeName, fieldName) =>
        operator === '&'
          ? parts.every(part => part.has(typeName, fieldName))
          : parts.some(part => part.has(typeName, fieldName)),
      (typeName, fieldName) =>
        (operator === '&' ? allOf : anyOf)(parts.map(part => part.below(typeName, fieldName))),
    );
  };
  const allOf = (filters: readonly ProvidedLeafFilter[]) =>
    !filters.length || filters.includes(nothing) ? nothing : combine('&', filters);
  const anyOf = (filters: readonly ProvidedLeafFilter[]) => {
    const some = filters.filter(filter => filter !== nothing);
    return some.length ? combine('|', some) : nothing;
  };
  const selected = (inherited: ProvidedLeafFilter): ProvidedLeafFilter => ({
    has: inherited.has,
    below: memoizeByNames((parentTypeName, fieldName) => {
      const parentType = schema.getType(parentTypeName);
      const parentTypeNames = isInterfaceType(parentType)
        ? schema.getPossibleTypes(parentType).map(({ name }) => name)
        : [parentTypeName];
      // A field on an interface is requested for all of its types at once, and
      // each of them can provide something else below it. A leaf counts as
      // provided only when all of them have it.
      return selected(
        allOf(
          parentTypeNames.map(name =>
            anyOf([
              listed(
                stitchingInfo.mergedTypes[name]?.providedSelectionsByField?.get(subschema)?.[
                  fieldName
                ],
              ),
              inherited.below(name, fieldName),
            ]),
          ),
        ),
      );
    }),
  });
  return selected(nothing);
}

function memoizeByNames<T>(
  getValue: (typeName: string, fieldName: string) => T,
): (typeName: string, fieldName: string) => T {
  const values = new Map<string, T>();
  return (typeName, fieldName) => {
    const key = `${typeName}.${fieldName}`;
    let value = values.get(key);
    if (value === undefined) {
      value = getValue(typeName, fieldName);
      values.set(key, value);
    }
    return value;
  };
}

/**
 * Hive QP strips selections to what the target subgraph can resolve - at plan
 * time. Recurse into nested selections; inject `__typename` only under abstract
 * parents (concrete types rely on gateway stamp). Same-type fragment spreads /
 * untyped inlines expand in place instead of nested `... on Type` wrappers.
 *
 * When a field is absent from the subgraph but `fieldNodesByField` lists key
 * deps that *are* present (e.g. Book.author @resolveTo -> authorId), those deps
 * are injected so nested Islands can read their keys.
 *
 * Union types have no fields - only fragment selections are kept (never collapse
 * the whole set to bare `__typename`, which emptied union root fetches).
 */
export function filterSelectionSetForSubschema(
  selectionSet: SelectionSetNode,
  typeName: string,
  schema: GraphQLSchema,
  fragments: Record<
    string,
    {
      typeCondition: { name: { value: string } };
      selectionSet: SelectionSetNode;
      directives?: readonly DirectiveNode[];
    }
  >,
  fieldNodesByField?: Record<string, Record<string, FieldNode[]>>,
  provided?: ProvidedLeafFilter,
): SelectionSetNode {
  const type = schema.getType(typeName);
  if (!type) {
    return { kind: Kind.SELECTION_SET, selections: [TYPENAME_FIELD] };
  }

  if (isUnionType(type)) {
    const next: SelectionNode[] = [];
    let hasTypename = false;
    const members = new Set(type.getTypes().map(t => t.name));
    const pushFiltered = (filtered: SelectionSetNode) => {
      for (const s of filtered.selections) {
        if (s.kind === Kind.FIELD && s.name.value === '__typename') {
          hasTypename = true;
        }
        next.push(s);
      }
    };
    for (const sel of selectionSet.selections) {
      if (sel.kind === Kind.FIELD) {
        if (sel.name.value === '__typename') {
          hasTypename = true;
          next.push(sel);
        }
        continue;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const on = sel.typeCondition?.name.value;
        // Fragment/inline on the union itself (`... on PublisherType`): expand
        // in place so nested member fragments survive filtering.
        if (!on || on === typeName) {
          const filtered = filterSelectionSetForSubschema(
            sel.selectionSet,
            typeName,
            schema,
            fragments,
            fieldNodesByField,
            provided,
          );
          // Keep @include/@skip (etc.) on the union wrapper so expansion does
          // not force subgraph work when the directive would skip the fragment.
          if (sel.directives?.length) {
            if (filtered.selections.length) {
              next.push({
                kind: Kind.INLINE_FRAGMENT,
                directives: sel.directives,
                selectionSet: filtered,
              });
            }
          } else {
            pushFiltered(filtered);
          }
          continue;
        }
        if (!schema.getType(on)) {
          continue;
        }
        if (members.has(on)) {
          const filtered = filterSelectionSetForSubschema(
            sel.selectionSet,
            on,
            schema,
            fragments,
            fieldNodesByField,
            provided,
          );
          if (filtered.selections.length) {
            next.push({ ...sel, selectionSet: filtered });
          }
          continue;
        }
        // Overlapping interface (e.g. Named on union members): expand onto each
        // overlapping concrete — same rule as nestedDepsExistOnTarget.
        if (!fragmentTypeOverlapsParent(schema, type, on)) {
          continue;
        }
        for (const memberName of members) {
          const memberType = schema.getType(memberName);
          if (!memberType || !fragmentTypeOverlapsParent(schema, memberType, on)) {
            continue;
          }
          const filtered = filterSelectionSetForSubschema(
            sel.selectionSet,
            memberName,
            schema,
            fragments,
            fieldNodesByField,
            provided,
          );
          if (filtered.selections.length) {
            next.push({
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: {
                kind: Kind.NAMED_TYPE,
                name: { kind: Kind.NAME, value: memberName },
              },
              directives: sel.directives,
              selectionSet: filtered,
            });
          }
        }
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const frag = fragments[sel.name.value];
        if (!frag) {
          continue;
        }
        const on = frag.typeCondition.name.value;
        if (!schema.getType(on)) {
          continue;
        }
        // `fragment Publisher on PublisherType` — not a union member; expand.
        if (on === typeName) {
          const filtered = filterSelectionSetForSubschema(
            frag.selectionSet,
            typeName,
            schema,
            fragments,
            fieldNodesByField,
            provided,
          );
          const directives = [...(frag.directives ?? []), ...(sel.directives ?? [])];
          if (directives.length) {
            if (filtered.selections.length) {
              next.push({
                kind: Kind.INLINE_FRAGMENT,
                directives,
                selectionSet: filtered,
              });
            }
          } else {
            pushFiltered(filtered);
          }
          continue;
        }
        if (!members.has(on)) {
          // Overlapping interface spread: expand onto concrete members.
          if (!fragmentTypeOverlapsParent(schema, type, on)) {
            continue;
          }
          const directives = [...(frag.directives ?? []), ...(sel.directives ?? [])];
          for (const memberName of members) {
            const memberType = schema.getType(memberName);
            if (!memberType || !fragmentTypeOverlapsParent(schema, memberType, on)) {
              continue;
            }
            const filtered = filterSelectionSetForSubschema(
              frag.selectionSet,
              memberName,
              schema,
              fragments,
              fieldNodesByField,
              provided,
            );
            if (filtered.selections.length) {
              next.push({
                kind: Kind.INLINE_FRAGMENT,
                typeCondition: {
                  kind: Kind.NAMED_TYPE,
                  name: { kind: Kind.NAME, value: memberName },
                },
                directives: directives.length ? directives : undefined,
                selectionSet: filtered,
              });
            }
          }
          continue;
        }
        const filtered = filterSelectionSetForSubschema(
          frag.selectionSet,
          on,
          schema,
          fragments,
          fieldNodesByField,
          provided,
        );
        if (filtered.selections.length) {
          const directives = [...(frag.directives ?? []), ...(sel.directives ?? [])];
          next.push({
            kind: Kind.INLINE_FRAGMENT,
            typeCondition: {
              kind: Kind.NAMED_TYPE,
              name: { kind: Kind.NAME, value: on },
            },
            directives: directives.length ? directives : undefined,
            selectionSet: filtered,
          });
        }
      }
    }
    if (!hasTypename) {
      next.unshift(TYPENAME_FIELD);
    }
    return { kind: Kind.SELECTION_SET, selections: next };
  }

  if (!('getFields' in type)) {
    return { kind: Kind.SELECTION_SET, selections: [TYPENAME_FIELD] };
  }
  const fields = (type as { getFields(): Record<string, { type: any }> }).getFields();
  const next: SelectionNode[] = [];
  let hasTypename = false;
  const seen = new Map<string, number>();
  const pushField = (sel: FieldNode) => pushOrMergeField(next, seen, sel);
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      const name = sel.name.value;
      if (name === '__typename') {
        hasTypename = true;
        pushField(sel);
        continue;
      }
      const field = fields[name];
      if (!field && !sel.selectionSet && provided) {
        if (!isInterfaceType(type)) {
          if (provided.has(typeName, name)) {
            // Federation @provides: this subgraph returns the (external) leaf here.
            pushField(sel);
            continue;
          }
        } else {
          // The interface does not declare the leaf, and it can be provided on
          // some of its types only, so ask for it on each of those.
          const owners = schema.getPossibleTypes(type).filter(t => provided.has(t.name, name));
          for (const owner of owners) {
            next.push({
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: {
                kind: Kind.NAMED_TYPE,
                name: { kind: Kind.NAME, value: owner.name },
              },
              selectionSet: { kind: Kind.SELECTION_SET, selections: [sel] },
            });
          }
        }
      }
      if (!field) {
        // Field absent on this subgraph - still pull key deps (authorId for
        // Book.author; Book.sku → id) so nested entity nodes can resolve.
        // fieldNodesByField is keyed by concrete types; under an abstract
        // parent (Product.sku) also consult each possible concrete.
        const pushDeps = (deps: readonly FieldNode[] | undefined) => {
          if (!deps?.length) {
            return;
          }
          for (const dep of deps) {
            // `fields` is already the target subgraph schema's field map.
            // Filter nested children; drop dep if a required nested is missing.
            const filtered = filterInjectedDepField(
              dep,
              fields,
              schema,
              fragments,
              fieldNodesByField,
            );
            if (filtered) {
              pushField(filtered);
            }
          }
        };
        pushDeps(fieldNodesByField?.[typeName]?.[name]);
        // Parent here always has getFields (object/interface). Unions are
        // filtered out above — only interfaces need concrete key-dep lookup
        // (e.g. Product.sku → id on each implementing type). Emit those deps
        // inside `... on Concrete` so type-conditioned @requires (WorkAddress
        // only) are not satisfied by bare interface keys on HomeAddress too.
        if (isInterfaceType(type) && fieldNodesByField) {
          for (const concrete of schema.getPossibleTypes(type)) {
            const deps = fieldNodesByField[concrete.name]?.[name];
            if (!deps?.length) {
              continue;
            }
            const concreteFields = concrete.getFields();
            const inner: FieldNode[] = [];
            for (const dep of deps) {
              // Prefer concrete field map; fall back to interface fields.
              const targetFields = concreteFields[dep.name.value]
                ? concreteFields
                : fields[dep.name.value]
                  ? fields
                  : null;
              if (!targetFields) {
                continue;
              }
              const filtered = filterInjectedDepField(
                dep,
                targetFields,
                schema,
                fragments,
                fieldNodesByField,
              );
              if (filtered) {
                inner.push(filtered);
              }
            }
            if (inner.length) {
              next.push({
                kind: Kind.INLINE_FRAGMENT,
                typeCondition: {
                  kind: Kind.NAMED_TYPE,
                  name: { kind: Kind.NAME, value: concrete.name },
                },
                selectionSet: { kind: Kind.SELECTION_SET, selections: inner },
              });
            }
          }
        }
        continue;
      }
      if (!sel.selectionSet) {
        pushField(sel);
        continue;
      }
      const childTypeName = (getNamedType(field.type as any) as unknown as { name: string }).name;
      pushField({
        ...sel,
        selectionSet: filterSelectionSetForSubschema(
          sel.selectionSet,
          childTypeName,
          schema,
          fragments,
          fieldNodesByField,
          provided?.below(typeName, name),
        ),
      });
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const on = sel.typeCondition?.name.value ?? typeName;
      if (sel.typeCondition && !schema.getType(on)) {
        continue;
      }
      if (
        sel.typeCondition &&
        isObjectType(type) &&
        on !== type.name &&
        isObjectType(schema.getType(on))
      ) {
        continue;
      }
      const filtered = filterSelectionSetForSubschema(
        sel.selectionSet,
        on,
        schema,
        fragments,
        fieldNodesByField,
        provided,
      );
      if (!filtered.selections.length) {
        continue;
      }
      // Same-type / untyped inline with no directives: expand in place so we
      // do not emit nested `... on Review { ... }` under an already-Review parent
      // (Router keeps shared fragments / flat fields instead). Keep the wrapper
      // when child fields carry independent @include/@skip so pushOrMergeField
      // cannot drop a second gated same-key occurrence.
      if (
        (!sel.typeCondition || on === typeName) &&
        !(sel.directives && sel.directives.length) &&
        !childFieldsAreGated(filtered)
      ) {
        for (const s of filtered.selections) {
          if (s.kind === Kind.FIELD) {
            if (s.name.value === '__typename') {
              hasTypename = true;
            }
            pushField(s);
          } else {
            next.push(s);
          }
        }
      } else {
        next.push({ ...sel, selectionSet: filtered });
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const frag = fragments[sel.name.value];
      if (!frag) {
        continue;
      }
      const on = frag.typeCondition.name.value;
      if (!schema.getType(on)) {
        continue;
      }
      // Only a fragment graph that would grow too large when expanded stays shared.
      if (on === typeName && sharesFragments(fragments)) {
        const fragmentMemo = fragmentFilterCache(fragments, schema, provided);
        const memoKey = `${sel.name.value}\0${typeName}`;
        let filteredName = fragmentMemo.get(memoKey);
        if (filteredName === undefined) {
          filteredName = nextFilteredFragmentName(fragments);
          fragmentMemo.set(memoKey, filteredName);
          const filtered = filterSelectionSetForSubschema(
            frag.selectionSet,
            on,
            schema,
            fragments,
            fieldNodesByField,
            provided,
          );
          if (!filtered.selections.length) {
            fragmentMemo.set(memoKey, null);
            continue;
          }
          (fragments as Record<string, FragmentDefinitionNode>)[filteredName] = {
            kind: Kind.FRAGMENT_DEFINITION,
            name: { kind: Kind.NAME, value: filteredName },
            typeCondition: {
              kind: Kind.NAMED_TYPE,
              name: { kind: Kind.NAME, value: on },
            },
            directives: frag.directives,
            selectionSet: filtered,
          };
        }
        if (filteredName != null) {
          next.push({ ...sel, name: { kind: Kind.NAME, value: filteredName } });
        }
        continue;
      }
      const filtered = filterSelectionSetForSubschema(
        frag.selectionSet,
        on,
        schema,
        fragments,
        fieldNodesByField,
        provided,
      );
      if (!filtered.selections.length) {
        continue;
      }
      const directives = [...(frag.directives ?? []), ...(sel.directives ?? [])];
      // Same-type spread with no directives: expand in place (avoids rewriting
      // `...Review` as `... on Review { ... }` under Review). Keep the wrapper
      // when child fields are independently gated.
      if (on === typeName && directives.length === 0 && !childFieldsAreGated(filtered)) {
        for (const s of filtered.selections) {
          if (s.kind === Kind.FIELD) {
            if (s.name.value === '__typename') {
              hasTypename = true;
            }
            pushField(s);
          } else {
            next.push(s);
          }
        }
      } else {
        next.push({
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: {
            kind: Kind.NAMED_TYPE,
            name: { kind: Kind.NAME, value: on },
          },
          directives: directives.length ? directives : undefined,
          selectionSet: filtered,
        });
      }
    }
  }
  // Concrete object parents already have a known runtime type (typed entity
  // arm or field return). Auto-injecting `__typename` on every nested object
  // bloats subgraph docs (~20 typenames vs Router ~3 on this fixture). Abstract
  // parents still need it for discrimination; gateway merge stamps concrete
  // typenames when the subgraph omits them.
  if (!hasTypename && !isObjectType(type)) {
    next.unshift(TYPENAME_FIELD);
  }
  return { kind: Kind.SELECTION_SET, selections: next };
}

function targetSchema(subschema: Subschema): GraphQLSchema {
  return subschema.schema;
}

function collectUsedVariableNames(node: SelectionNode): Set<string> {
  const used = new Set<string>();
  visit(node, {
    Variable(v) {
      used.add(v.name.value);
    },
  });
  return used;
}

function filterVariableDefinitions(
  defs: readonly VariableDefinitionNode[] | undefined,
  used: Set<string>,
): VariableDefinitionNode[] | undefined {
  if (!defs?.length) {
    return undefined;
  }
  const filtered = defs.filter(d => used.has(d.variable.name.value));
  return filtered.length ? filtered : undefined;
}

/** Same as execute rewriteNullabilityConflicts - plan-time for root docs. */
function rewriteNullabilityConflicts(
  selectionSet: SelectionSetNode,
  schema: GraphQLSchema,
): SelectionSetNode {
  const seenNonNullable = new Set<string>();
  const seenNullable = new Set<string>();
  const selections = selectionSet.selections.map(sel => {
    if (sel.kind !== Kind.INLINE_FRAGMENT || !sel.typeCondition) {
      if (sel.kind === Kind.FIELD && sel.selectionSet) {
        return {
          ...sel,
          selectionSet: rewriteNullabilityConflicts(sel.selectionSet, schema),
        };
      }
      return sel;
    }
    const type = schema.getType(sel.typeCondition.name.value);
    if (!type || !('getFields' in type) || !sel.selectionSet) {
      return sel;
    }
    const fields = (type as GraphQLObjectType).getFields();
    const nextSels = sel.selectionSet.selections.map(sub => {
      if (sub.kind !== Kind.FIELD || sub.alias) {
        if (sub.kind === Kind.FIELD && sub.selectionSet) {
          return {
            ...sub,
            selectionSet: rewriteNullabilityConflicts(sub.selectionSet, schema),
          };
        }
        return sub;
      }
      const field = fields[sub.name.value];
      if (!field) {
        return sub;
      }
      const nullable = isNullableType(field.type);
      if (nullable) {
        seenNullable.add(sub.name.value);
      } else {
        seenNonNullable.add(sub.name.value);
      }
      if (seenNullable.has(sub.name.value) && seenNonNullable.has(sub.name.value)) {
        return {
          ...sub,
          alias: {
            kind: Kind.NAME,
            value: nullable ? `_nullable_${sub.name.value}` : `_nonNullable_${sub.name.value}`,
          },
          selectionSet: sub.selectionSet
            ? rewriteNullabilityConflicts(sub.selectionSet, schema)
            : undefined,
        };
      }
      return sub.selectionSet
        ? {
            ...sub,
            selectionSet: rewriteNullabilityConflicts(sub.selectionSet, schema),
          }
        : sub;
    });
    return {
      ...sel,
      selectionSet: {
        ...sel.selectionSet,
        selections: nextSels as readonly SelectionNode[],
      },
    };
  });
  return { ...selectionSet, selections: selections as readonly SelectionNode[] };
}

function buildRootFetchDocument(
  operation: OperationDefinitionNode,
  fieldNode: FieldNode,
  subgraphSchema: GraphQLSchema,
  operationType: OperationDefinitionNode['operation'] = operation.operation,
): { document: DocumentNode; variableNames: readonly string[] | undefined } {
  // Keep nested @skip/@include for subgraph evaluation (provides-scope /
  // Condition). Root Condition nodes strip only the root field's own
  // directives before planning.
  //
  // Do NOT run filterSelectionSetForSubschema here: the planner already
  // partitioned available (+ @provides) selections onto this rootField.
  // Re-filtering against the raw subgraph SDL strips @provides fields
  // (Book.title, Product.categories, User.name) that federation still
  // resolves on the providing root. Gateway-only merge keys (Product.pid)
  // are kept out earlier via raw-schema dep checks in partition/inject.
  //
  // Do flatten same-type inline fragments + dedupe response keys so hop docs
  // match Router QP flat shape (`users{__typename id…}` not
  // `users{...on User{id…}__typename id}`).
  let cleaned = fieldNode;
  if (cleaned.selectionSet) {
    let selectionSet = rewriteNullabilityConflicts(cleaned.selectionSet, subgraphSchema);
    try {
      const rootType = getDefinedRootType(subgraphSchema, operationType);
      const fieldType = rootType.getFields()[cleaned.name.value]?.type;
      const named = fieldType != null ? getNamedType(fieldType) : undefined;
      selectionSet =
        named != null && isObjectType(named)
          ? flattenSameTypeSelections(selectionSet, named.name)
          : flattenSameTypeSelections(selectionSet);
    } catch {
      selectionSet = flattenSameTypeSelections(selectionSet);
    }
    cleaned = {
      ...cleaned,
      selectionSet,
    };
  }
  const usedVars = collectUsedVariableNames(cleaned);
  const variableNames = usedVars.size === 0 ? undefined : [...usedVars];
  const filteredDefs = filterVariableDefinitions(operation.variableDefinitions, usedVars);
  return {
    document: {
      kind: Kind.DOCUMENT,
      definitions: [
        {
          kind: Kind.OPERATION_DEFINITION,
          operation: operationType,
          name: operation.name,
          variableDefinitions: filteredDefs,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: [cleaned],
          },
        },
      ],
    },
    variableNames,
  };
}

function buildMultiRootFetchDocument(
  operation: OperationDefinitionNode,
  fields: readonly FieldNode[],
  subgraphSchema: GraphQLSchema,
  operationType: OperationDefinitionNode['operation'] = operation.operation,
): { document: DocumentNode; variableNames: readonly string[] | undefined } {
  const docs = fields.map(field =>
    buildRootFetchDocument(operation, field, subgraphSchema, operationType),
  );
  const selections = docs.flatMap(doc => {
    const definition = doc.document.definitions[0];
    return definition?.kind === Kind.OPERATION_DEFINITION
      ? [...definition.selectionSet.selections]
      : [];
  });
  const variableNames = [
    ...new Set(docs.flatMap(doc => (doc.variableNames ? [...doc.variableNames] : []))),
  ];
  const first = docs[0]!.document.definitions[0];
  const variableDefinitions =
    first?.kind === Kind.OPERATION_DEFINITION
      ? filterVariableDefinitions(operation.variableDefinitions, new Set(variableNames))
      : undefined;
  return {
    document: {
      kind: Kind.DOCUMENT,
      definitions: [
        {
          kind: Kind.OPERATION_DEFINITION,
          operation: operationType,
          name: operation.name,
          variableDefinitions,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections,
          },
        },
      ],
    },
    variableNames: variableNames.length ? variableNames : undefined,
  };
}

export interface PreparePlanDocumentsOptions {
  operation: OperationDefinitionNode;
  fragments: Record<string, any>;
  /** Used to inject key deps for gateway-local fields stripped from subgraph docs. */
  fieldNodesByField?: Record<string, Record<string, FieldNode[]>>;
  /** Keeps `@provides` external leaves under providing fields (Review.author). */
  stitchingInfo?: StitchingInfo;
  gatewaySchema?: GraphQLSchema;
  reusedResponseNames: () => ReadonlySet<string>;
  /** Reuses request selections that earlier stages built. */
  planCtx?: PlanCtx;
}

function prepareOptionsFor(planCtx: PlanCtx): PreparePlanDocumentsOptions {
  return {
    operation: planCtx.operation,
    fragments: planCtx.fragments,
    fieldNodesByField: planFieldNodesByField(planCtx),
    stitchingInfo: planCtx.stitchingInfo,
    gatewaySchema: planCtx.schema,
    reusedResponseNames: () => getReusedResponseNames(planCtx),
  };
}

/** `selectionSet` in one fragment for each group of conditions that turns it on. */
function gateSelection(
  selectionSet: SelectionSetNode,
  runIf: StitchRunIf | undefined,
): SelectionSetNode {
  const groups = asRunIfDnf(runIf);
  if (!groups) {
    return selectionSet;
  }
  return {
    kind: Kind.SELECTION_SET,
    selections: groups.flatMap(clauses => clauses.reduce(gateByClause, selectionSet).selections),
  };
}

function gateByClause(
  selectionSet: SelectionSetNode,
  { variable, equals }: StitchRunIfClause,
): SelectionSetNode {
  return {
    kind: Kind.SELECTION_SET,
    selections: [
      {
        kind: Kind.INLINE_FRAGMENT,
        directives: [
          {
            kind: Kind.DIRECTIVE,
            name: { kind: Kind.NAME, value: equals ? 'include' : 'skip' },
            arguments: [
              {
                kind: Kind.ARGUMENT,
                name: { kind: Kind.NAME, value: 'if' },
                value: { kind: Kind.VARIABLE, name: { kind: Kind.NAME, value: variable } },
              },
            ],
          },
        ],
        selectionSet,
      },
    ],
  };
}

function requestedEntitySelection(
  subschema: Subschema,
  selectionSet: SelectionSetNode,
  entityTypeName: string,
  options: PreparePlanDocumentsOptions,
): SelectionSetNode {
  return flattenSameTypeSelections(
    filterSelectionSetForSubschema(
      selectionSet,
      entityTypeName,
      targetSchema(subschema),
      options.fragments,
      options.fieldNodesByField,
      providedLeafFilterFor(subschema, options.stitchingInfo, options.gatewaySchema),
    ),
    entityTypeName,
  );
}

/**
 * What an entity Fetch puts in its request. The planned selection can also name
 * fields the subgraph does not have, and leave out keys the request adds.
 */
export function entityFetchRequestSelection(
  subschema: Subschema,
  selectionSet: SelectionSetNode,
  entityTypeName: string,
  planCtx: PlanCtx,
): SelectionSetNode {
  return memoRequestSelection(planCtx, selectionSet, subschema, entityTypeName, () =>
    requestedEntitySelection(subschema, selectionSet, entityTypeName, prepareOptionsFor(planCtx)),
  );
}

/**
 * Attach prebuilt subgraph documents (Hive QP model).
 * Original selectionSets stay intact for Transformer fallback on nested/abstract.
 * PlanTransform-shaped: reads operation/fragments from {@link PlanCtx}.
 */
export function preparePlanDocuments(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  return preparePlanDocumentsWithOptions(root, { ...prepareOptionsFor(planCtx), planCtx });
}

function documentSelection(
  subschema: Subschema,
  selectionSet: SelectionSetNode,
  entityTypeName: string,
  options: PreparePlanDocumentsOptions,
): SelectionSetNode {
  return (
    (options.planCtx &&
      knownRequestSelection(options.planCtx, selectionSet, subschema, entityTypeName)) ||
    requestedEntitySelection(subschema, selectionSet, entityTypeName, options)
  );
}

function preparePlanDocumentsWithOptions(
  root: PlanDraftNode,
  options: PreparePlanDocumentsOptions,
): PlanDraftNode {
  const { operation, fragments, stitchingInfo } = options;
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return {
      kind: root.kind,
      nodes: root.nodes.map(n => preparePlanDocumentsWithOptions(n, options)),
    };
  }
  if (root.kind === 'Condition') {
    // @skip/@include: prebuild both branches; execute only selects one.
    return {
      ...root,
      ifClause: root.ifClause ? preparePlanDocumentsWithOptions(root.ifClause, options) : undefined,
      elseClause: root.elseClause
        ? preparePlanDocumentsWithOptions(root.elseClause, options)
        : undefined,
    };
  }
  if (root.kind === 'Island' || root.kind === 'Subscription') {
    return root.continue
      ? {
          ...root,
          continue: preparePlanDocumentsWithOptions(root.continue, options),
        }
      : root;
  }
  if (root.kind === 'Fetch') {
    // Always prepare nested continue (resolveToWrite / merge follow-ups) even
    // when this Fetch builds its own document — otherwise entity descendants
    // lose planned batching and fall back to runtime merge delegation.
    const preparedContinue = root.continue
      ? preparePlanDocumentsWithOptions(root.continue, options)
      : undefined;
    if (root.rootField) {
      const fields = root.rootFields?.length ? root.rootFields : [root.rootField];
      const prepared =
        fields.length === 1
          ? buildRootFetchDocument(
              operation,
              fields[0]!,
              targetSchema(root.subschema),
              root.resolveToWrite?.operation ?? operation.operation,
            )
          : buildMultiRootFetchDocument(
              operation,
              fields,
              targetSchema(root.subschema),
              root.resolveToWrite?.operation ?? operation.operation,
            );
      return {
        ...root,
        ...withReferencedFragments(
          prepared.document,
          prepared.variableNames,
          fragments,
          operation.variableDefinitions,
        ),
        continue: preparedContinue,
      };
    }
    if (!root.entityTypeName) {
      return preparedContinue !== root.continue ? { ...root, continue: preparedContinue } : root;
    }
    // Contextual Fetches send the unfiltered selection after context-arg
    // rewrite. That document is stamped after coalesce, once node selection is final.
    if (root.contextArguments?.length) {
      return {
        ...root,
        document: undefined,
        variableNames: undefined,
        mergeVariableName: undefined,
        continue: preparedContinue,
      };
    }
    const schema = targetSchema(root.subschema);
    const filtered = documentSelection(
      root.subschema,
      root.selectionSet,
      root.entityTypeName,
      options,
    );
    const entry = getBatchedMergeEntry(root.subschema, root.entityTypeName);
    const built =
      entry != null
        ? buildBatchedMergeDocument(
            schema,
            entry,
            [
              {
                entityTypeName: root.entityTypeName,
                selectionSet: filtered,
              },
            ],
            operation.name,
            operation,
          )
        : null;
    return {
      ...root,
      ...(built
        ? withReferencedFragments(
            built.document,
            built.clientVariableNames,
            fragments,
            operation.variableDefinitions,
          )
        : { document: undefined, variableNames: undefined }),
      mergeVariableName: built?.mergeVariableName,
      continue: preparedContinue,
    };
  }
  if (root.kind === 'BatchFetch') {
    // `@resolveTo` batch nodes call a subgraph root field via resolveToBatch;
    // skip entity merge-document prep (no MergedTypeConfig for the parent).
    if (root.resolveToBatch) {
      return root.continue
        ? {
            ...root,
            continue: preparePlanDocumentsWithOptions(root.continue, options),
          }
        : root;
    }
    const schema = targetSchema(root.subschema);
    const filteredAliases = root.aliases.map(a => ({
      ...a,
      selectionSet: documentSelection(root.subschema, a.selectionSet, a.entityTypeName, options),
    }));
    // One prebuilt doc only when every alias shares the same merge field + arg.
    const entries = filteredAliases.map(a =>
      getBatchedMergeEntry(root.subschema, a.entityTypeName),
    );
    const first = entries[0];
    const argName = first != null ? inferMergeArgName(first.argsFromKeys) : null;
    const canBatchDoc =
      first != null &&
      argName != null &&
      entries.every(
        e =>
          e != null &&
          e.fieldName === first.fieldName &&
          inferMergeArgName(e.argsFromKeys) === argName,
      );
    const shared = sharesFragments(fragments) ? fragments : undefined;
    const listOf = canBatchDoc
      ? assignEntityLists(
          schema,
          stitchingInfo,
          root.subschema,
          filteredAliases,
          options.reusedResponseNames(),
          shared,
        )
      : undefined;
    if (listOf != null) {
      const joined = buildEntityListDocument(
        schema,
        first!,
        filteredAliases,
        listOf,
        operation,
        shared,
      );
      if (joined != null) {
        const attached = withReferencedFragments(
          joined.document,
          joined.variableNames,
          fragments,
          operation.variableDefinitions,
        );
        return {
          ...root,
          ...joined,
          document: attached.document,
          variableNames: attached.variableNames ?? joined.variableNames,
        };
      }
    }
    // Aliases with their own condition carry it in the document, so one request also serves the
    // others when it is off.
    const gated =
      root.aliases.some(a => a.runIf) && new Set(root.aliases.map(a => runIfKey(a.runIf))).size > 1;
    const documentHasRunIf = gated && root.aliases.every(a => !isNeverRunIf(a.runIf));
    const built = canBatchDoc
      ? buildBatchedMergeDocument(
          schema,
          first!,
          filteredAliases.map(a => ({
            alias: a.alias,
            entityTypeName: a.entityTypeName,
            selectionSet: documentHasRunIf
              ? gateSelection(a.selectionSet, a.runIf)
              : a.selectionSet,
          })),
          operation.name,
          operation,
          shared,
        )
      : null;
    const mergeVar = built?.mergeVariableName ?? (canBatchDoc ? argName! : undefined);
    const aliases: StitchBatchAlias[] = filteredAliases.map((a, i) => ({
      ...a,
      representationsVariable: mergeVar,
      ...(built?.fieldAliasRestores?.[i] ? { fieldAliasRestore: built.fieldAliasRestores[i] } : {}),
    }));
    return {
      ...root,
      aliases,
      ...(built && documentHasRunIf ? { documentHasRunIf } : {}),
      ...(built
        ? withReferencedFragments(
            built.document,
            built.clientVariableNames,
            fragments,
            operation.variableDefinitions,
          )
        : { document: undefined, variableNames: undefined }),
      mergeVariableName: built?.mergeVariableName,
    };
  }
  return root;
}
