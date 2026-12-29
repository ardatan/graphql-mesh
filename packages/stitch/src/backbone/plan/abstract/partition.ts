import {
  doTypesOverlap,
  getNamedType,
  isAbstractType,
  isCompositeType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  Kind,
  print,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type InlineFragmentNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { handleOverrideByDelegation } from '@graphql-tools/delegate';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { EMPTY_FRAGMENTS } from '../../types.js';
import { directivesIdentity } from '../optimize/fetchKeys.js';
import { fieldAvailableOnSubschema } from '../ownership.js';
import { fieldNamesFromProvidesSelectionSet, fieldsProvidedDifferently } from '../provides.js';
import {
  fieldFetchableOnSubschema,
  getNestedProvidesSelectionSet,
  getProvidedFieldNames,
  memberPresentOnAllCandidates,
  memberPresentUnderParentOnSubschema,
  refinePathCandidates,
} from '../providesAndAvailability.js';
import type { ProvidesOrigin } from '../providesAndAvailability.js';
import { isolateResolveToDepAgainstSelection, planFieldNodesByField } from '../resolveTo/deps.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { fieldNodeKey } from '../selection/fieldNodeKey.js';
import { mergeFieldIntoMatchingGatedWrap } from '../selection/gatedWrapMerge.js';
import { mergeFieldNodes } from '../selection/mergeFieldNodes.js';
import {
  collectOccupiedResponseKeys,
  findFieldOccupyingResponseKey,
  findGatedWrapOccupyingResponseKey,
  isSkipOrIncludeDirective,
} from '../selection/mergeFieldsOccupancy.js';
import { wrapFieldWithSkipIncludeGates } from '../selection/mergeKeyInject.js';
import { ensureTypename, selectionSetOf } from '../selection/setBasics.js';
import { expandsTypenameOnlyArms, skipIncludeDirectives } from '../selection/wrapSkipInclude.js';
import { typePresentOnSubschema } from './availability.js';
import { expandAbstractSelectionsForSubschema } from './expand.js';
import { canSpreadOnSubschema, concretesOnSubschema } from './expandHelpers.js';
import { implementingTypeKeySelections } from './implementingTypeKeys.js';
import { providesSplitMatters } from './providesSplit.js';

/**
 * Nested response keys under sibling occurrences along a response-key path.
 * A single-segment path (`['book']`) matches the prior direct-child contract.
 * Longer paths (`['book', 'child']`) follow every same-key parent occurrence
 * then collect the leaf field's direct keys, so nested `ensureTypename` sees
 * reservations from sibling `book { child { … } }` occurrences.
 *
 * Walks inline fragments and named spreads so reservation crosses fragment
 * boundaries in the parent selection.
 *
 * Canonical meta `__typename` is omitted: it merges with a plain
 * `ensureTypename` inject. Reserving it would force private aliases on common
 * queries (clients select `__typename` everywhere) and blow plan time via
 * `stampStitchTypenameInjects`. Client-owned `__typename` keys (e.g.
 * `__typename: id`) are still reserved so gated siblings alias correctly.
 */
function siblingOccurrenceNestedResponseKeys(
  available: readonly SelectionNode[],
  responsePath: string | readonly string[],
  fragments: Record<string, FragmentDefinitionNode>,
): Set<string> {
  const path = typeof responsePath === 'string' ? [responsePath] : responsePath;
  const keys = new Set<string>();
  if (path.length === 0) {
    return keys;
  }
  const collectDirect = (ss: SelectionSetNode | undefined): void => {
    if (ss == null) {
      return;
    }
    for (const sel of ss.selections) {
      if (sel.kind === Kind.FIELD) {
        const key = sel.alias?.value ?? sel.name.value;
        // Skip canonical meta `__typename` — see function doc.
        if (
          key === '__typename' &&
          sel.name.value === '__typename' &&
          (sel.alias == null || sel.alias.value === '__typename')
        ) {
          continue;
        }
        keys.add(key);
        continue;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        collectDirect(sel.selectionSet);
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const frag = fragments[sel.name.value];
        if (frag) {
          collectDirect(frag.selectionSet);
        }
      }
    }
  };
  const visitAtPath = (
    selections: readonly SelectionNode[],
    remaining: readonly string[],
    seenSpreads: Set<string>,
  ): void => {
    const [head, ...rest] = remaining;
    if (head == null) {
      return;
    }
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        if ((sel.alias?.value ?? sel.name.value) === head) {
          if (rest.length === 0) {
            collectDirect(sel.selectionSet);
          } else if (sel.selectionSet) {
            visitAtPath(sel.selectionSet.selections, rest, new Set());
          }
        }
        continue;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        visitAtPath(sel.selectionSet.selections, remaining, seenSpreads);
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        if (seenSpreads.has(sel.name.value)) {
          continue;
        }
        seenSpreads.add(sel.name.value);
        const frag = fragments[sel.name.value];
        if (frag) {
          visitAtPath(frag.selectionSet.selections, remaining, seenSpreads);
        }
      }
    }
  };
  visitAtPath(available, path, new Set());
  return keys;
}

function emitConcretePartitionFragments(
  available: SelectionNode[],
  unavailable: SelectionNode[],
  concreteName: string,
  directives: readonly DirectiveNode[] | undefined,
  nested: { available: SelectionNode[]; unavailable: SelectionNode[] },
): void {
  if (nested.available.length) {
    available.push({
      kind: Kind.INLINE_FRAGMENT,
      typeCondition: {
        kind: Kind.NAMED_TYPE,
        name: { kind: Kind.NAME, value: concreteName },
      },
      directives,
      selectionSet: selectionSetOf(nested.available),
    });
  }
  if (nested.unavailable.length) {
    unavailable.push({
      kind: Kind.INLINE_FRAGMENT,
      typeCondition: {
        kind: Kind.NAMED_TYPE,
        name: { kind: Kind.NAME, value: concreteName },
      },
      directives,
      selectionSet: selectionSetOf(nested.unavailable),
    });
  }
}

/** Whether this subgraph has both types but cannot spread `condition` under `parent`. */
function cannotSpreadHere(
  subschema: Subschema,
  parent: GraphQLNamedType | null | undefined,
  condition: GraphQLNamedType | null | undefined,
): boolean {
  return (
    isAbstractType(condition) &&
    isCompositeType(parent) &&
    parent !== condition &&
    subschema.transformedSchema.getType(parent.name) === parent &&
    subschema.transformedSchema.getType(condition.name) === condition &&
    !doTypesOverlap(subschema.transformedSchema, parent, condition)
  );
}

export function partitionSelectionsForSubschema(
  subschema: Subschema,
  typeName: string,
  selectionSet: SelectionSetNode,
  planCtx: PlanCtx,
  providedFieldNames?: ReadonlySet<string>,
  providesOrigin?: ProvidesOrigin,
  pathCandidates?: readonly Subschema[],
  /**
   * Parent selection used to reserve nested response keys across sibling
   * occurrences. Fragment/spread recursion keeps the caller's root so a
   * `book` outside `... on Viewer` still reserves against the fragment's
   * nested `book`. Nested field partitions keep this root and extend
   * {@link siblingReservationPath}.
   */
  siblingReservationRoot?: readonly SelectionNode[],
  /**
   * Response-key path from {@link siblingReservationRoot} to this selection
   * set. Nested field partitions append the parent field key so reservations
   * follow `book` → `child` across every same-key `book` occurrence.
   */
  siblingReservationPath?: readonly string[],
): { available: SelectionNode[]; unavailable: SelectionNode[] } {
  const fragments = planCtx.fragments;
  const stitchingInfo = planCtx.stitchingInfo;
  const gatewaySchema = planCtx.schema;
  const reservationScope = siblingReservationRoot ?? selectionSet.selections;
  const reservationPath = siblingReservationPath ?? [];
  // Memoize sibling reservation walks — large operations call ensureTypename
  // for many nested fields against the same parent scope.
  const siblingReservedByKey = new Map<string, Set<string>>();
  const reservedSiblingKeys = (responseKey: string): Set<string> => {
    const memoKey = reservationPath.length
      ? `${reservationPath.join('\0')}\0${responseKey}`
      : responseKey;
    let keys = siblingReservedByKey.get(memoKey);
    if (keys == null) {
      keys = siblingOccurrenceNestedResponseKeys(
        reservationScope,
        [...reservationPath, responseKey],
        fragments,
      );
      // Keep client reservations and also reserve keys on this local selection.
      // Nested partitions that received a foreign reservation root must still
      // see sibling `__typename: id` keys that the client path does not visit.
      if (siblingReservationRoot != null) {
        const localKeys = siblingOccurrenceNestedResponseKeys(
          selectionSet.selections,
          responseKey,
          fragments,
        );
        for (const key of localKeys) {
          keys.add(key);
        }
      }
      siblingReservedByKey.set(memoKey, keys);
    }
    return keys;
  };
  // Fragment stubs have no response key of their own. Reserve keys on this
  // selection set, including sibling occurrences, so a stub `__typename`
  // does not collide with a client-owned `__typename` alias.
  const reservedKeysAtCurrentScope = (): Set<string> => {
    const keys = new Set<string>();
    const collect = (selections: readonly SelectionNode[]): void => {
      for (const sel of selections) {
        if (sel.kind === Kind.FIELD) {
          const key = sel.alias?.value ?? sel.name.value;
          if (
            key === '__typename' &&
            sel.name.value === '__typename' &&
            (sel.alias == null || sel.alias.value === '__typename')
          ) {
            continue;
          }
          keys.add(key);
          continue;
        }
        if (sel.kind === Kind.INLINE_FRAGMENT) {
          collect(sel.selectionSet.selections);
          continue;
        }
        if (sel.kind === Kind.FRAGMENT_SPREAD) {
          const frag = fragments[sel.name.value];
          if (frag) {
            collect(frag.selectionSet.selections);
          }
        }
      }
    };
    collect(selectionSet.selections);
    if (reservationPath.length) {
      for (const key of siblingOccurrenceNestedResponseKeys(
        reservationScope,
        reservationPath,
        fragments,
      )) {
        keys.add(key);
      }
    } else if (siblingReservationRoot != null) {
      collect(siblingReservationRoot);
    }
    return keys;
  };
  const stubTypenameSelectionSet = (reserved: ReadonlySet<string>): SelectionSetNode =>
    ensureTypename(selectionSetOf([]), reserved);
  const available: SelectionNode[] = [];
  const unavailable: SelectionNode[] = [];
  const candidates: readonly Subschema[] =
    pathCandidates && pathCandidates.length ? pathCandidates : [subschema];
  const multiCandidate = candidates.length > 1;
  // Resolve the provides selection set for this origin (root lookup or nested subtree).
  const originSelectionSet =
    providesOrigin?.providedSelectionSet ??
    (stitchingInfo && providesOrigin
      ? stitchingInfo.mergedTypes[providesOrigin.parentTypeName]?.providedSelectionsByField?.get(
          subschema,
        )?.[providesOrigin.parentFieldName]
      : undefined);
  // Merge type-conditioned provides (e.g. `... on Book { title }`) for this typeName.
  let effectiveProvided = providedFieldNames;
  if (originSelectionSet) {
    const typed = fieldNamesFromProvidesSelectionSet(originSelectionSet, typeName, gatewaySchema);
    if (typed.size) {
      effectiveProvided = new Set([...(providedFieldNames ?? []), ...typed]);
    }
  }
  const fetchable = (fieldName: string) => {
    const ok = stitchingInfo
      ? fieldFetchableOnSubschema(stitchingInfo, subschema, typeName, fieldName, effectiveProvided)
      : fieldAvailableOnSubschema(subschema, typeName, fieldName, effectiveProvided);
    if (!ok) {
      return false;
    }
    // Progressive override: when this subschema's override handler says the
    // field is not active, treat it as unavailable (entity node / other owner).
    if (planCtx.context != null && fieldName !== '__typename') {
      const overrideHandler = subschema.merge?.[typeName]?.fields?.[fieldName]?.override;
      if (overrideHandler != null) {
        const info = {
          schema: gatewaySchema,
          parentType: gatewaySchema?.getType(typeName),
          fieldName,
          fieldNodes: [],
          fragments: EMPTY_FRAGMENTS,
          variableValues: {},
          path: { key: fieldName, typename: typeName, prev: undefined },
        } as any;
        if (!handleOverrideByDelegation(info, planCtx.context, overrideHandler)) {
          return false;
        }
      }
    }
    return true;
  };

  const availableNames = new Map<string, number>();
  /** Fields injected as requiredSelectionSet / key deps (not client selections). */
  const depOriginFields = new WeakSet<FieldNode>();
  /**
   * After isolate merges every same-key owner's nested children, drop fields
   * this subschema cannot fetch (e.g. Profile.foreignChild) so the aliased
   * selection stays valid for the outbound root document.
   */
  const refineMergedDepForReturnType = (merged: FieldNode, returnTypeName: string): FieldNode => {
    if (!merged.selectionSet) {
      return merged;
    }
    const nested = partitionSelectionsForSubschema(
      subschema,
      returnTypeName,
      merged.selectionSet,
      planCtx,
      providedFieldNames,
      undefined,
      [subschema],
    );
    if (!nested.available.length) {
      return { ...merged, selectionSet: undefined };
    }
    return {
      ...merged,
      selectionSet: ensureTypename(
        selectionSetOf(nested.available),
        collectOccupiedResponseKeys(available, availableNames),
      ),
    };
  };
  const refineMergedDepField = (merged: FieldNode): FieldNode => {
    if (!merged.selectionSet) {
      return merged;
    }
    const rawParent = subschema.schema.getType(typeName);
    const rawField =
      rawParent && 'getFields' in rawParent
        ? (rawParent as GraphQLObjectType).getFields()[merged.name.value]
        : undefined;
    if (!rawField) {
      return merged;
    }
    const ret = getNamedType(rawField.type);
    if (!ret || (!isObjectType(ret) && !isAbstractType(ret))) {
      return merged;
    }
    return refineMergedDepForReturnType(merged, ret.name);
  };
  const pushAvailable = (sel: SelectionNode, asDep = false) => {
    if (sel.kind === Kind.FIELD) {
      const key = sel.alias?.value ?? sel.name.value;
      const idx = availableNames.get(key);
      if (idx != null) {
        const prev = available[idx];
        if (prev?.kind === Kind.FIELD) {
          // Same response key / different identity (e.g. required
          // profile(lang:"tr") inserted before client profile(lang:"en")):
          // isolate the earlier field under __mesh_rss_* and keep the new
          // selection as the client-facing key. Merging by response key alone
          // would retain the dependency's args.
          if (stitchingInfo && fieldNodeKey(prev) !== fieldNodeKey(sel)) {
            const occupied = collectOccupiedResponseKeys(available, availableNames);
            const isolated = isolateResolveToDepAgainstSelection(
              planCtx,
              typeName,
              prev,
              occupied,
              refineMergedDepField,
            );
            available[idx] = sel;
            if (asDep) {
              depOriginFields.add(sel);
            }
            const aliasKey = isolated.alias?.value ?? isolated.name.value;
            availableNames.set(aliasKey, available.length);
            available.push(isolated);
            depOriginFields.add(isolated);
            return;
          }
          // Independently gated leaves (`@include($a)` vs `@include($b)`):
          // wrap each so they coexist as gated scopes (OR). Merging into one
          // field would strip gates and execute when both are false.
          // Drop the plain key from availableNames so a later wrap can land,
          // but collectOccupiedResponseKeys still sees the nested fields so a
          // requiredSelectionSet dep with different args isolates under
          // __mesh_rss_* instead of reclaiming `profile`.
          const prevGates = (prev.directives ?? []).filter(isSkipOrIncludeDirective);
          const selGates = (sel.directives ?? []).filter(isSkipOrIncludeDirective);
          if (
            directivesIdentity(prevGates) !== directivesIdentity(selGates) &&
            (prevGates.length > 0 || selGates.length > 0)
          ) {
            availableNames.delete(key);
            available[idx] = wrapFieldWithSkipIncludeGates(prev, typeName);
            available.push(wrapFieldWithSkipIncludeGates(sel, typeName));
            return;
          }
          // Dep inserted first (author before action): a later client selection
          // that only has exclusive typename stubs must not merge into the dep
          // and retain OnlyA.tag on the client-facing key — isolate the dep.
          if (
            stitchingInfo &&
            !asDep &&
            depOriginFields.has(prev) &&
            expandsTypenameOnlyArms(sel, prev)
          ) {
            const occupied = collectOccupiedResponseKeys(available, availableNames);
            const isolated = isolateResolveToDepAgainstSelection(
              planCtx,
              typeName,
              prev,
              occupied,
              refineMergedDepField,
            );
            available[idx] = sel;
            const aliasKey = isolated.alias?.value ?? isolated.name.value;
            availableNames.set(aliasKey, available.length);
            available.push(isolated);
            depOriginFields.add(isolated);
            return;
          }
          const merged = mergeFieldNodes(prev, sel);
          available[idx] = merged;
          if (asDep || depOriginFields.has(prev)) {
            depOriginFields.add(merged);
          }
        }
        return;
      }
      // Plain key absent from availableNames, but gated wraps may still claim
      // it (after independently gated leaves were rewritten). Isolate deps with
      // different args; keep a later occurrence with the same field identity
      // but a different gate (`$a`/`$b` wraps must not drop `$c`).
      const wrapOcc = findGatedWrapOccupyingResponseKey(available, key);
      const wrapField = wrapOcc?.field ?? findFieldOccupyingResponseKey(available, key);
      if (wrapField) {
        if (stitchingInfo && fieldNodeKey(wrapField) !== fieldNodeKey(sel)) {
          const occupied = collectOccupiedResponseKeys(available, availableNames);
          const isolated = isolateResolveToDepAgainstSelection(
            planCtx,
            typeName,
            sel,
            occupied,
            refineMergedDepField,
          );
          const aliasKey = isolated.alias?.value ?? isolated.name.value;
          availableNames.set(aliasKey, available.length);
          available.push(isolated);
          if (asDep) {
            depOriginFields.add(isolated);
          }
          return;
        }
        if (fieldNodeKey(wrapField) === fieldNodeKey(sel)) {
          // Same gate already wrapped: merge children (`{ id }` + `{ lang }`),
          // but not into a narrower type condition than this partition.
          if (mergeFieldIntoMatchingGatedWrap(available, sel, typeName)) {
            return;
          }
          const selGates = (sel.directives ?? []).filter(isSkipOrIncludeDirective);
          if (selGates.length) {
            available.push(wrapFieldWithSkipIncludeGates(sel, typeName));
            return;
          }
          // Ungated occurrence after gated wraps: keep it (and its child
          // selections) so both-false still fetches — OR with an always-on arm.
          availableNames.set(key, available.length);
          available.push(sel);
          if (asDep) {
            depOriginFields.add(sel);
          }
          return;
        }
      }
      availableNames.set(key, available.length);
    }
    available.push(sel);
    if (asDep && sel.kind === Kind.FIELD) {
      depOriginFields.add(sel);
    }
  };

  // A field that only some types of an interface provide is planned for each
  // type, so that the other types load it from its owner.
  const implementingTypes =
    originSelectionSet &&
    gatewaySchema &&
    isInterfaceType(subschema.transformedSchema.getType(typeName))
      ? concretesOnSubschema(subschema, typeName, gatewaySchema).map(({ name }) => name)
      : [];
  const splitFields =
    originSelectionSet && gatewaySchema && implementingTypes.length > 1
      ? fieldsProvidedDifferently(originSelectionSet, implementingTypes, gatewaySchema)
      : undefined;
  // Callers can pass the fields of every type at once, and each of these types
  // reads its own from `providesOrigin`.
  const inheritedProvided =
    splitFields?.size && providedFieldNames
      ? new Set([...providedFieldNames].filter(name => !splitFields.has(name)))
      : providedFieldNames;

  const interfaceFieldsOwnedElsewhere: FieldNode[] = [];
  /**
   * Plans a fragment on a type that this subgraph cannot use here, such as an
   * interface that only another subgraph has, on the object types that it
   * covers. Returns false when there are none.
   */
  const partitionOnLocalTypes = (
    condition: string,
    fragmentSelections: SelectionSetNode,
    directives: readonly DirectiveNode[] | undefined,
  ): boolean => {
    const conditionType = gatewaySchema?.getType(condition);
    const parent =
      subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
    if (!gatewaySchema || !isAbstractType(conditionType) || !parent) {
      return false;
    }
    const local = isObjectType(parent)
      ? [parent]
      : isAbstractType(parent)
        ? concretesOnSubschema(subschema, typeName, gatewaySchema)
        : [];
    const covered = new Set(gatewaySchema.getPossibleTypes(conditionType).map(({ name }) => name));
    const types = local.filter(({ name }) => covered.has(name));
    for (const { name } of types) {
      const nested = partitionSelectionsForSubschema(
        subschema,
        name,
        fragmentSelections,
        planCtx,
        name === typeName ? providedFieldNames : inheritedProvided,
        providesOrigin,
        candidates,
        reservationScope,
        reservationPath,
      );
      if (name === typeName && !directives?.length) {
        for (const selection of nested.available) {
          pushAvailable(selection);
        }
        unavailable.push(...nested.unavailable);
      } else {
        emitConcretePartitionFragments(available, unavailable, name, directives, nested);
      }
    }
    return types.length > 0;
  };

  let splitSelections: Set<SelectionNode> | undefined;
  if (splitFields?.size && originSelectionSet) {
    for (const selection of selectionSet.selections) {
      if (
        selection.kind === Kind.FIELD &&
        splitFields.has(selection.name.value) &&
        providesSplitMatters(subschema, implementingTypes, selection, originSelectionSet, planCtx)
      ) {
        (splitSelections ??= new Set()).add(selection);
      }
    }
  }
  const isSplitField = (selection: SelectionNode) => splitSelections?.has(selection) === true;
  const visit = (selections: readonly SelectionNode[]) => {
    if (splitSelections) {
      const fields = selectionSetOf([...splitSelections]);
      const parts = implementingTypes.map(name =>
        partitionSelectionsForSubschema(
          subschema,
          name,
          fields,
          planCtx,
          inheritedProvided,
          providesOrigin,
          candidates,
          reservationScope,
          reservationPath,
        ),
      );
      const [first, ...rest] = parts;
      const same = (a: SelectionNode[], b: SelectionNode[]) =>
        a.length === b.length && a.every((selection, i) => print(selection) === print(b[i]!));
      const onInterface = (selections: SelectionNode[], schema: GraphQLSchema | undefined) => {
        const parent = schema?.getType(typeName);
        return (
          isInterfaceType(parent) &&
          selections.every(
            selection =>
              selection.kind === Kind.FIELD &&
              (selection.name.value === '__typename' ||
                parent.getFields()[selection.name.value] != null),
          )
        );
      };
      if (
        first &&
        onInterface(first.available, subschema.transformedSchema) &&
        onInterface(first.unavailable, gatewaySchema) &&
        rest.every(
          part =>
            same(first.available, part.available) && same(first.unavailable, part.unavailable),
        )
      ) {
        for (const selection of first.available) {
          pushAvailable(selection);
        }
        unavailable.push(...first.unavailable);
      } else {
        implementingTypes.forEach((name, i) =>
          emitConcretePartitionFragments(available, unavailable, name, undefined, parts[i]!),
        );
      }
    }
    for (const selection of selections) {
      if (selection.kind === Kind.FIELD) {
        if (isSplitField(selection)) {
          continue;
        }
        if (!fetchable(selection.name.value)) {
          // Interface/union field missing on the abstract type but present on a
          // concrete (ProductOffering.name on storefronts lives only on
          // ProductDeal). Expand onto that concrete instead of dropping the
          // field and leaving a non-null resolver with null.
          // Only when the field is absent from the abstract type itself.
          // !fetchable can also mean an existing abstract field failed an
          // override or dependency check, and expanding would put a rejected
          // provider back onto a concrete arm.
          const subParent =
            subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
          const abstractHasField =
            subParent != null &&
            'getFields' in subParent &&
            (subParent as GraphQLObjectType).getFields()[selection.name.value] != null;
          const concreteOwnsField =
            gatewaySchema != null &&
            concretesOnSubschema(subschema, typeName, gatewaySchema).some(concrete =>
              fieldAvailableOnSubschema(subschema, concrete.name, selection.name.value),
            );
          if (isInterfaceType(subParent)) {
            interfaceFieldsOwnedElsewhere.push(selection);
          }
          if (
            stitchingInfo &&
            gatewaySchema &&
            !abstractHasField &&
            concreteOwnsField &&
            selection.name.value !== '__typename' &&
            (isInterfaceType(subParent) || isUnionType(subParent))
          ) {
            const expanded = expandAbstractSelectionsForSubschema(
              subschema,
              typeName,
              selectionSetOf([selection]),
              planCtx,
              effectiveProvided,
              providesOrigin,
            );
            for (const picked of expanded.available) {
              available.push(picked);
            }
            for (const missed of expanded.unavailable) {
              unavailable.push(missed);
            }
            // Do not push the bare abstract field as unavailable: concretes
            // already carry available / unavailable arms. Still fall through
            // to inject interface-level key deps so unavailable arms can node.
          } else {
            unavailable.push(selection);
          }
          // Gateway-local / foreign field: still pull key deps that *are*
          // fetchable here (Book.author -> authorId) so nested Islands can run.
          // Require the dep on the *raw* subgraph schema so cross-key links
          // that only exist on the gateway view (Product.pid on PRODUCTS)
          // are not injected into outbound queries.
          const deps = planFieldNodesByField(planCtx)?.[typeName]?.[selection.name.value];
          if (deps?.length) {
            const rawParent = subschema.schema.getType(typeName);
            const rawFields =
              rawParent && 'getFields' in rawParent
                ? (rawParent as GraphQLObjectType).getFields()
                : undefined;
            for (const dep of deps) {
              if (
                dep.name.value === '__typename' ||
                !fetchable(dep.name.value) ||
                rawFields?.[dep.name.value] == null
              ) {
                continue;
              }
              // Dep FieldNodes can carry nested selections from other
              // subgraphs (ProductList.first -> products{id,pid}). Only keep
              // nested fields this subschema can actually query.
              if (!dep.selectionSet) {
                const responseKey = dep.alias?.value ?? dep.name.value;
                const idx = availableNames.get(responseKey);
                const prev = idx != null ? available[idx] : undefined;
                const occupying =
                  prev?.kind === Kind.FIELD && !prev.selectionSet
                    ? prev
                    : findFieldOccupyingResponseKey(available, responseKey);
                if (
                  stitchingInfo &&
                  occupying != null &&
                  !occupying.selectionSet &&
                  fieldNodeKey(occupying) !== fieldNodeKey(dep)
                ) {
                  const occupied = collectOccupiedResponseKeys(available, availableNames);
                  pushAvailable(
                    isolateResolveToDepAgainstSelection(
                      planCtx,
                      typeName,
                      dep,
                      occupied,
                      refineMergedDepField,
                    ),
                    true,
                  );
                } else {
                  pushAvailable(dep, true);
                }
                continue;
              }
              const depField = rawFields[dep.name.value];
              if (!depField) {
                continue;
              }
              const depReturn = getNamedType(depField.type);
              if (!depReturn || (!isObjectType(depReturn) && !isAbstractType(depReturn))) {
                pushAvailable({ ...dep, selectionSet: undefined }, true);
                continue;
              }
              // Required dependency selections stay on this subschema alone —
              // do not refinePathCandidates / multi-candidate prune (would
              // strip exclusive OnlyA.tag to __typename while author still
              // needs the real field).
              const depKey = dep.alias?.value ?? dep.name.value;
              const nestedDep = partitionSelectionsForSubschema(
                subschema,
                depReturn.name,
                dep.selectionSet,
                planCtx,
                providedFieldNames,
                {
                  parentTypeName: typeName,
                  parentFieldName: dep.name.value,
                },
                [subschema],
                // Keep client sibling reservations through resolve-to deps so
                // nested ensureTypename still sees e.g. `profile → child`
                // client-owned `__typename` keys from the parent selection.
                reservationScope,
                [...reservationPath, depKey],
              );
              if (nestedDep.available.length) {
                const toPush: FieldNode = {
                  ...dep,
                  selectionSet: ensureTypename(
                    selectionSetOf(nestedDep.available),
                    // Full parent selection (not only already-pushed available).
                    reservedSiblingKeys(depKey),
                  ),
                };
                // Isolate under __mesh_rss_* when args differ, or when merging
                // would expand a client exclusive typename stub (OnlyA { __typename }
                // + dep OnlyA { tag }). Same-identity nests that only add ordinary
                // children (account { num }) still merge so {root.account.num} stays.
                const responseKey = toPush.alias?.value ?? toPush.name.value;
                const idx = availableNames.get(responseKey);
                const prev = idx != null ? available[idx] : undefined;
                const occupying =
                  prev?.kind === Kind.FIELD
                    ? prev
                    : findFieldOccupyingResponseKey(available, responseKey);
                if (
                  stitchingInfo &&
                  occupying != null &&
                  (fieldNodeKey(occupying) !== fieldNodeKey(toPush) ||
                    expandsTypenameOnlyArms(occupying, toPush))
                ) {
                  const occupied = collectOccupiedResponseKeys(available, availableNames);
                  const returnTypeName = depReturn.name;
                  pushAvailable(
                    isolateResolveToDepAgainstSelection(
                      planCtx,
                      typeName,
                      toPush,
                      occupied,
                      merged => refineMergedDepForReturnType(merged, returnTypeName),
                    ),
                    true,
                  );
                } else {
                  pushAvailable(toPush, true);
                }
              }
            }
          }
          continue;
        }
        if (!selection.selectionSet) {
          pushAvailable(selection);
          continue;
        }
        // Recurse into nested selections so union/interface fragments for
        // types absent from this subgraph are stripped (Movie on graph A).
        // Prefer the subgraph field type when present (Viewer.book -> Book on A
        // so `... on Song` is rejected); fall back to the gateway schema for
        // @provides fields absent from the subgraph SDL (Product.categories).
        const subParent =
          subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
        const gatewayParent = gatewaySchema?.getType(typeName);
        const subField =
          subParent && 'getFields' in subParent
            ? (subParent as GraphQLObjectType).getFields()[selection.name.value]
            : undefined;
        const gatewayField =
          gatewayParent && 'getFields' in gatewayParent
            ? (gatewayParent as GraphQLObjectType).getFields()[selection.name.value]
            : undefined;
        const nestedReturn = subField
          ? getNamedType(subField.type)
          : gatewayField
            ? getNamedType(gatewayField.type)
            : undefined;
        const nestedTypeName = nestedReturn?.name ?? typeName;
        // Nested @provides coverage: prefer a provides entry registered on this
        // field, else walk into the parent origin's selection under this field
        // (Query.products provides `categories { subCategories {…} }` → Category
        // sees subCategories as provided without an owner node).
        const directNestedProvided =
          stitchingInfo != null
            ? getProvidedFieldNames(stitchingInfo, typeName, selection.name.value, subschema)
            : undefined;
        // forTypeName scopes which enclosing fragment's subtree to read
        // (`... on Book { publisher { name } }` → Book), not the nested
        // field's return type (Publisher) — that would skip the Book arm.
        const nestedProvidesSs = getNestedProvidesSelectionSet(
          originSelectionSet
            ? {
                parentTypeName: providesOrigin?.parentTypeName ?? typeName,
                parentFieldName: providesOrigin?.parentFieldName ?? selection.name.value,
                providedSelectionSet: originSelectionSet,
              }
            : providesOrigin,
          selection.name.value,
          typeName,
          gatewaySchema,
        );
        const fromNestedOrigin = nestedProvidesSs
          ? fieldNamesFromProvidesSelectionSet(nestedProvidesSs, undefined, gatewaySchema)
          : undefined;
        const nestedProvided = new Set<string>([
          ...(directNestedProvided ?? []),
          ...(fromNestedOrigin ?? []),
        ]);
        const nestedOrigin: ProvidesOrigin | undefined = nestedProvidesSs
          ? {
              parentTypeName: typeName,
              parentFieldName: selection.name.value,
              providedSelectionSet: nestedProvidesSs,
            }
          : stitchingInfo
            ? {
                parentTypeName: typeName,
                parentFieldName: selection.name.value,
              }
            : undefined;
        const nestedCandidates =
          stitchingInfo != null
            ? refinePathCandidates(stitchingInfo, typeName, selection.name.value, candidates)
            : candidates;
        const responseKey = selection.alias?.value ?? selection.name.value;
        const nested = partitionSelectionsForSubschema(
          subschema,
          nestedTypeName,
          selection.selectionSet,
          planCtx,
          nestedProvided.size ? nestedProvided : undefined,
          nestedOrigin,
          nestedCandidates,
          // Keep the reservation root and extend the path so nested
          // ensureTypename sees sibling keys under this field across parents.
          reservationScope,
          [...reservationPath, responseKey],
        );
        if (nested.available.length) {
          // Nested entities need __typename so later Flatten/entity Fetches
          // can match parents (Hive: book{__typename upc}).
          // Reserve keys from every sibling occurrence of this response key in
          // the parent selection (including later gated ones), not only already
          // pushed `available` entries — otherwise an earlier inject can collide
          // with a later client `__stitch_typename` leaf.
          const reserved = reservedSiblingKeys(responseKey);
          const nestedSs =
            nestedReturn && (isObjectType(nestedReturn) || isAbstractType(nestedReturn))
              ? ensureTypename(selectionSetOf(nested.available), reserved)
              : selectionSetOf(nested.available);
          pushAvailable({
            ...selection,
            selectionSet: nestedSs,
          });
        } else if (nested.unavailable.length) {
          // Field exists here but no nested selection applies (e.g. aMedia
          // with only `... on Movie` on graph A) - keep a stub so the key
          // still appears as {} in the response.
          pushAvailable({
            ...selection,
            selectionSet: stubTypenameSelectionSet(reservedSiblingKeys(responseKey)),
          });
        } else if (
          nestedCandidates.length > 1 &&
          nestedReturn &&
          (isObjectType(nestedReturn) || isAbstractType(nestedReturn))
        ) {
          // Exclusive-only fragments under a multi-candidate shareable path
          // left nothing to fetch or node; keep a typename stub so the field
          // is not projected away as null.
          pushAvailable({
            ...selection,
            selectionSet: stubTypenameSelectionSet(reservedSiblingKeys(responseKey)),
          });
        }
        // Always surface unavailable nested selections for later entity nodes —
        // even when *all* nested selections are foreign (Major stubs with only
        // `... on MajorSuccess` / `... on MajorError`). Requiring
        // `nested.available.length` dropped those nodes and left `major: {}`.
        if (nested.unavailable.length) {
          unavailable.push({
            ...selection,
            selectionSet: selectionSetOf(nested.unavailable),
          });
        }
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        const typeCondition = selection.typeCondition?.name.value ?? typeName;
        // Must check the type exists on this subgraph - __typename is always
        // "available" and must not be used as a proxy for type presence.
        const condType =
          subschema.transformedSchema.getType(typeCondition) ??
          subschema.schema.getType(typeCondition);
        const parentType =
          subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
        const gwCond = gatewaySchema?.getType(typeCondition);
        // Gateway-only interface under a subgraph union (Vehicle + `... on Node`
        // when Node is added via stitch typeDefs): expand onto union members
        // that implement the interface on the gateway (Hive QP parity).
        if (
          condType == null &&
          isUnionType(parentType) &&
          isInterfaceType(gwCond) &&
          gatewaySchema != null
        ) {
          const impl = new Set(gatewaySchema.getPossibleTypes(gwCond).map(t => t.name));
          for (const concrete of parentType.getTypes()) {
            if (!isObjectType(concrete) || !impl.has(concrete.name)) {
              continue;
            }
            // Multi-candidate shareable path: exclusive members stay typename-only
            // even when reached via a gateway-only interface condition.
            if (
              multiCandidate &&
              !memberPresentOnAllCandidates(typeName, concrete.name, candidates)
            ) {
              if (typePresentOnSubschema(subschema, concrete.name)) {
                available.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  directives: selection.directives,
                  selectionSet: stubTypenameSelectionSet(reservedKeysAtCurrentScope()),
                });
              }
              continue;
            }
            const nested = partitionSelectionsForSubschema(
              subschema,
              concrete.name,
              selection.selectionSet,
              planCtx,
              providedFieldNames,
              providesOrigin,
              candidates,
              // Keep parent sibling scope and path across fragment boundaries.
              reservationScope,
              reservationPath,
            );
            if (nested.available.length) {
              available.push({
                kind: Kind.INLINE_FRAGMENT,
                typeCondition: {
                  kind: Kind.NAMED_TYPE,
                  name: { kind: Kind.NAME, value: concrete.name },
                },
                directives: selection.directives,
                selectionSet: selectionSetOf(nested.available),
              });
            }
            if (nested.unavailable.length) {
              unavailable.push({
                kind: Kind.INLINE_FRAGMENT,
                typeCondition: {
                  kind: Kind.NAMED_TYPE,
                  name: { kind: Kind.NAME, value: concrete.name },
                },
                directives: selection.directives,
                selectionSet: selectionSetOf(nested.unavailable),
              });
            }
          }
          continue;
        }
        let typeOnSubschema = typeCondition === typeName || condType != null;
        // Object parents cannot host fragments on a different object type
        // (book: Book cannot take `... on Song`).
        if (typeOnSubschema && isObjectType(parentType) && typeCondition !== typeName) {
          if (isObjectType(condType) && condType.name !== parentType.name) {
            typeOnSubschema = false;
          } else if (
            isInterfaceType(condType) &&
            !parentType.getInterfaces().some(i => i.name === condType.name)
          ) {
            typeOnSubschema = false;
          } else if (
            isUnionType(condType) &&
            !condType.getTypes().some(t => t.name === parentType.name)
          ) {
            typeOnSubschema = false;
          }
        }
        const gwParent = gatewaySchema?.getType(typeName);
        const parentIsUnion = isUnionType(parentType) || isUnionType(gwParent);
        const ifaceCond = isInterfaceType(condType)
          ? condType
          : isInterfaceType(gwCond)
            ? gwCond
            : null;
        // Multi-candidate shareable path: expand interface conditions onto
        // concrete union members so exclusion is per-member, not per-interface
        // (e.g. Named under Action must still select Common.label).
        if (multiCandidate && parentIsUnion && ifaceCond != null && typeCondition !== typeName) {
          const unionParent = isUnionType(parentType)
            ? parentType
            : isUnionType(gwParent)
              ? gwParent
              : null;
          if (unionParent != null) {
            const implNames = new Set<string>();
            const gwIface =
              gatewaySchema != null ? gatewaySchema.getType(ifaceCond.name) : undefined;
            if (gatewaySchema != null && isInterfaceType(gwIface)) {
              for (const t of gatewaySchema.getPossibleTypes(gwIface)) {
                implNames.add(t.name);
              }
            } else if (isInterfaceType(condType)) {
              for (const t of subschema.transformedSchema.getPossibleTypes(condType)) {
                implNames.add(t.name);
              }
            }
            for (const concrete of unionParent.getTypes()) {
              if (!isObjectType(concrete) || !implNames.has(concrete.name)) {
                continue;
              }
              const exclusive = !memberPresentOnAllCandidates(typeName, concrete.name, candidates);
              const onThis =
                typePresentOnSubschema(subschema, concrete.name) ||
                (isUnionType(parentType) &&
                  parentType.getTypes().some(t => t.name === concrete.name));
              if (exclusive) {
                if (onThis) {
                  available.push({
                    kind: Kind.INLINE_FRAGMENT,
                    typeCondition: {
                      kind: Kind.NAMED_TYPE,
                      name: { kind: Kind.NAME, value: concrete.name },
                    },
                    directives: selection.directives,
                    selectionSet: stubTypenameSelectionSet(reservedKeysAtCurrentScope()),
                  });
                }
                continue;
              }
              const nested = partitionSelectionsForSubschema(
                subschema,
                concrete.name,
                selection.selectionSet,
                planCtx,
                providedFieldNames,
                providesOrigin,
                candidates,
                // Keep parent sibling scope and path across fragment boundaries.
                reservationScope,
                reservationPath,
              );
              emitConcretePartitionFragments(
                available,
                unavailable,
                concrete.name,
                selection.directives,
                nested,
              );
            }
            continue;
          }
        }
        // Prefer the gateway union: subgraphs may define partial member lists
        // (A: Other=OnlyA, B: Other=Common) while the gateway merges both.
        const unionCond = isUnionType(gwCond) ? gwCond : isUnionType(condType) ? condType : null;
        // Multi-candidate shareable path: expand nested union conditions onto
        // object members shared with the parent union so nested intersection
        // selections (e.g. Other → Common.tag) are not dropped wholesale.
        if (multiCandidate && parentIsUnion && unionCond != null && typeCondition !== typeName) {
          const unionParent = isUnionType(parentType)
            ? parentType
            : isUnionType(gwParent)
              ? gwParent
              : null;
          if (unionParent != null) {
            const condMembers = new Set(unionCond.getTypes().map(t => t.name));
            for (const concrete of unionParent.getTypes()) {
              if (!isObjectType(concrete) || !condMembers.has(concrete.name)) {
                continue;
              }
              const exclusive = !memberPresentOnAllCandidates(typeName, concrete.name, candidates);
              const onThis = memberPresentUnderParentOnSubschema(
                subschema,
                typeName,
                concrete.name,
              );
              if (exclusive) {
                if (onThis) {
                  available.push({
                    kind: Kind.INLINE_FRAGMENT,
                    typeCondition: {
                      kind: Kind.NAMED_TYPE,
                      name: { kind: Kind.NAME, value: concrete.name },
                    },
                    directives: selection.directives,
                    selectionSet: stubTypenameSelectionSet(reservedKeysAtCurrentScope()),
                  });
                }
                continue;
              }
              const nested = partitionSelectionsForSubschema(
                subschema,
                concrete.name,
                selection.selectionSet,
                planCtx,
                providedFieldNames,
                providesOrigin,
                candidates,
                // Keep parent sibling scope and path across fragment boundaries.
                reservationScope,
                reservationPath,
              );
              emitConcretePartitionFragments(
                available,
                unavailable,
                concrete.name,
                selection.directives,
                nested,
              );
            }
            continue;
          }
        }
        // Multi-candidate shareable path: exclusive union members are not
        // guaranteed safe - keep __typename only.
        const exclusiveUnionMember =
          multiCandidate &&
          parentIsUnion &&
          typeCondition !== typeName &&
          ifaceCond == null &&
          unionCond == null &&
          !memberPresentOnAllCandidates(typeName, typeCondition, candidates);
        if (
          typeOnSubschema &&
          !exclusiveUnionMember &&
          cannotSpreadHere(subschema, parentType, condType) &&
          partitionOnLocalTypes(typeCondition, selection.selectionSet, selection.directives)
        ) {
          continue;
        }
        if (typeOnSubschema) {
          if (exclusiveUnionMember) {
            if (memberPresentUnderParentOnSubschema(subschema, typeName, typeCondition)) {
              available.push({
                ...selection,
                selectionSet: stubTypenameSelectionSet(reservedKeysAtCurrentScope()),
              });
            }
            continue;
          }
          const nested = partitionSelectionsForSubschema(
            subschema,
            typeCondition,
            selection.selectionSet,
            planCtx, // Keep parent provides origin so `... on Book { title }` applies.
            providedFieldNames,
            providesOrigin,
            candidates,
            // Keep parent sibling scope and path across fragment boundaries.
            reservationScope,
            reservationPath,
          );
          if (nested.available.length) {
            available.push({
              ...selection,
              selectionSet: selectionSetOf(nested.available),
            });
          }
          if (nested.unavailable.length) {
            unavailable.push({
              ...selection,
              selectionSet: selectionSetOf(nested.unavailable),
            });
          }
        } else if (exclusiveUnionMember) {
          // Other candidates may own this member; do not dependencies remnant nodes.
          continue;
        } else if (
          !partitionOnLocalTypes(typeCondition, selection.selectionSet, selection.directives)
        ) {
          unavailable.push(selection);
        }
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments[selection.name.value];
        if (!fragment) {
          unavailable.push(selection);
          continue;
        }
        const typeCondition = fragment.typeCondition.name.value;
        const condType =
          subschema.transformedSchema.getType(typeCondition) ??
          subschema.schema.getType(typeCondition);
        const parentType =
          subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
        const gwCond = gatewaySchema?.getType(typeCondition);
        // Same gateway-only interface expansion as inline fragments above.
        if (
          condType == null &&
          isUnionType(parentType) &&
          isInterfaceType(gwCond) &&
          gatewaySchema != null
        ) {
          const impl = new Set(gatewaySchema.getPossibleTypes(gwCond).map(t => t.name));
          const spreadDirsGw = skipIncludeDirectives(fragment.directives, selection.directives);
          for (const concrete of parentType.getTypes()) {
            if (!isObjectType(concrete) || !impl.has(concrete.name)) {
              continue;
            }
            // Multi-candidate shareable path: exclusive members stay typename-only
            // even when reached via a gateway-only interface spread.
            if (
              multiCandidate &&
              !memberPresentOnAllCandidates(typeName, concrete.name, candidates)
            ) {
              if (typePresentOnSubschema(subschema, concrete.name)) {
                available.push({
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: { kind: Kind.NAME, value: concrete.name },
                  },
                  directives: spreadDirsGw,
                  selectionSet: stubTypenameSelectionSet(reservedKeysAtCurrentScope()),
                });
              }
              continue;
            }
            const nested = partitionSelectionsForSubschema(
              subschema,
              concrete.name,
              fragment.selectionSet,
              planCtx,
              providedFieldNames,
              providesOrigin,
              candidates,
              // Keep parent sibling scope and path across fragment boundaries.
              reservationScope,
              reservationPath,
            );
            if (nested.available.length) {
              available.push({
                kind: Kind.INLINE_FRAGMENT,
                typeCondition: {
                  kind: Kind.NAMED_TYPE,
                  name: { kind: Kind.NAME, value: concrete.name },
                },
                directives: spreadDirsGw,
                selectionSet: selectionSetOf(nested.available),
              });
            }
            if (nested.unavailable.length) {
              unavailable.push({
                kind: Kind.INLINE_FRAGMENT,
                typeCondition: {
                  kind: Kind.NAMED_TYPE,
                  name: { kind: Kind.NAME, value: concrete.name },
                },
                directives: spreadDirsGw,
                selectionSet: selectionSetOf(nested.unavailable),
              });
            }
          }
          continue;
        }
        const gwParentSpread = gatewaySchema?.getType(typeName);
        const parentIsUnionSpread = isUnionType(parentType) || isUnionType(gwParentSpread);
        const ifaceCondSpread = isInterfaceType(condType)
          ? condType
          : isInterfaceType(gwCond)
            ? gwCond
            : null;
        // Only @skip/@include on rewritten inline fragments (spread-only
        // directives are not valid INLINE_FRAGMENT locations).
        const spreadDirs = skipIncludeDirectives(fragment.directives, selection.directives);
        // Multi-candidate shareable path: expand interface spreads onto
        // concrete union members so exclusion is per-member.
        if (
          multiCandidate &&
          parentIsUnionSpread &&
          ifaceCondSpread != null &&
          typeCondition !== typeName
        ) {
          const unionParent = isUnionType(parentType)
            ? parentType
            : isUnionType(gwParentSpread)
              ? gwParentSpread
              : null;
          if (unionParent != null) {
            const implNames = new Set<string>();
            const gwIface =
              gatewaySchema != null ? gatewaySchema.getType(ifaceCondSpread.name) : undefined;
            if (gatewaySchema != null && isInterfaceType(gwIface)) {
              for (const t of gatewaySchema.getPossibleTypes(gwIface)) {
                implNames.add(t.name);
              }
            } else if (isInterfaceType(condType)) {
              for (const t of subschema.transformedSchema.getPossibleTypes(condType)) {
                implNames.add(t.name);
              }
            }
            for (const concrete of unionParent.getTypes()) {
              if (!isObjectType(concrete) || !implNames.has(concrete.name)) {
                continue;
              }
              const exclusive = !memberPresentOnAllCandidates(typeName, concrete.name, candidates);
              const onThis =
                typePresentOnSubschema(subschema, concrete.name) ||
                (isUnionType(parentType) &&
                  parentType.getTypes().some(t => t.name === concrete.name));
              if (exclusive) {
                if (onThis) {
                  available.push({
                    kind: Kind.INLINE_FRAGMENT,
                    typeCondition: {
                      kind: Kind.NAMED_TYPE,
                      name: { kind: Kind.NAME, value: concrete.name },
                    },
                    directives: spreadDirs,
                    selectionSet: stubTypenameSelectionSet(reservedKeysAtCurrentScope()),
                  });
                }
                continue;
              }
              const nested = partitionSelectionsForSubschema(
                subschema,
                concrete.name,
                fragment.selectionSet,
                planCtx,
                providedFieldNames,
                providesOrigin,
                candidates,
                // Keep parent sibling scope and path across fragment boundaries.
                reservationScope,
                reservationPath,
              );
              emitConcretePartitionFragments(
                available,
                unavailable,
                concrete.name,
                spreadDirs,
                nested,
              );
            }
            continue;
          }
        }
        // Prefer the gateway union for condition membership (partial subgraph unions).
        const unionCondSpread = isUnionType(gwCond)
          ? gwCond
          : isUnionType(condType)
            ? condType
            : null;
        // Multi-candidate shareable path: expand nested union spreads onto
        // object members shared with the parent union.
        if (
          multiCandidate &&
          parentIsUnionSpread &&
          unionCondSpread != null &&
          typeCondition !== typeName
        ) {
          const unionParent = isUnionType(parentType)
            ? parentType
            : isUnionType(gwParentSpread)
              ? gwParentSpread
              : null;
          if (unionParent != null) {
            const condMembers = new Set(unionCondSpread.getTypes().map(t => t.name));
            for (const concrete of unionParent.getTypes()) {
              if (!isObjectType(concrete) || !condMembers.has(concrete.name)) {
                continue;
              }
              const exclusive = !memberPresentOnAllCandidates(typeName, concrete.name, candidates);
              const onThis = memberPresentUnderParentOnSubschema(
                subschema,
                typeName,
                concrete.name,
              );
              if (exclusive) {
                if (onThis) {
                  available.push({
                    kind: Kind.INLINE_FRAGMENT,
                    typeCondition: {
                      kind: Kind.NAMED_TYPE,
                      name: { kind: Kind.NAME, value: concrete.name },
                    },
                    directives: spreadDirs,
                    selectionSet: stubTypenameSelectionSet(reservedKeysAtCurrentScope()),
                  });
                }
                continue;
              }
              const nested = partitionSelectionsForSubschema(
                subschema,
                concrete.name,
                fragment.selectionSet,
                planCtx,
                providedFieldNames,
                providesOrigin,
                candidates,
                // Keep parent sibling scope and path across fragment boundaries.
                reservationScope,
                reservationPath,
              );
              emitConcretePartitionFragments(
                available,
                unavailable,
                concrete.name,
                spreadDirs,
                nested,
              );
            }
            continue;
          }
        }
        const exclusiveUnionMemberSpread =
          multiCandidate &&
          parentIsUnionSpread &&
          typeCondition !== typeName &&
          ifaceCondSpread == null &&
          unionCondSpread == null &&
          !memberPresentOnAllCandidates(typeName, typeCondition, candidates);
        if (
          exclusiveUnionMemberSpread &&
          memberPresentUnderParentOnSubschema(subschema, typeName, typeCondition)
        ) {
          available.push({
            kind: Kind.INLINE_FRAGMENT,
            typeCondition: fragment.typeCondition,
            directives: spreadDirs,
            selectionSet: stubTypenameSelectionSet(reservedKeysAtCurrentScope()),
          });
          continue;
        }
        if (exclusiveUnionMemberSpread) {
          continue;
        }
        if (condType == null && typeCondition !== typeName) {
          // As for inline fragments: this subgraph does not have the type.
          if (!partitionOnLocalTypes(typeCondition, fragment.selectionSet, spreadDirs)) {
            unavailable.push(selection);
          }
          continue;
        }
        if (
          cannotSpreadHere(subschema, parentType, condType) &&
          partitionOnLocalTypes(typeCondition, fragment.selectionSet, spreadDirs)
        ) {
          continue;
        }
        const nested = partitionSelectionsForSubschema(
          subschema,
          typeCondition,
          fragment.selectionSet,
          planCtx,
          providedFieldNames,
          providesOrigin,
          candidates,
          // Keep parent sibling scope and path across named spreads.
          reservationScope,
          reservationPath,
        );
        if (nested.available.length) {
          available.push({
            kind: Kind.INLINE_FRAGMENT,
            typeCondition: fragment.typeCondition,
            directives: spreadDirs,
            selectionSet: selectionSetOf(nested.available),
          });
        }
        if (nested.unavailable.length) {
          unavailable.push({
            kind: Kind.INLINE_FRAGMENT,
            typeCondition: fragment.typeCondition,
            directives: spreadDirs,
            selectionSet: selectionSetOf(nested.unavailable),
          });
        }
      }
    }
  };

  visit(selectionSet.selections);
  for (const keySelection of implementingTypeKeySelections(
    subschema,
    typeName,
    interfaceFieldsOwnedElsewhere,
    available,
    selectionSet,
    planCtx,
  )) {
    pushAvailable(keySelection, true);
  }
  return { available, unavailable };
}
