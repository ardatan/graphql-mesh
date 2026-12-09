import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  Kind,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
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
import { fieldNamesFromProvidesSelectionSet } from '../provides.js';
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
import { ensureTypename, selectionSetOf, TYPENAME_FIELD } from '../selection/setBasics.js';
import { expandsTypenameOnlyArms, skipIncludeDirectives } from '../selection/wrapSkipInclude.js';
import { typePresentOnSubschema } from './availability.js';
import { canSpreadOnSubschema, concretesOnSubschema } from './expandHelpers.js';
import { partitionSelectionsForSubschema } from './partition.js';

export function expandAbstractSelectionsForSubschema(
  subschema: Subschema,
  parentTypeName: string,
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
  planCtx: PlanCtx,
  stitchingInfo: StitchingInfo,
  gatewaySchema: GraphQLSchema,
  providedFieldNames?: ReadonlySet<string>,
  providesOrigin?: ProvidesOrigin,
  pathCandidates?: readonly Subschema[],
): { available: SelectionNode[]; unavailable: SelectionNode[] } {
  const available: SelectionNode[] = [];
  const unavailable: SelectionNode[] = [];
  const candidates: readonly Subschema[] =
    pathCandidates && pathCandidates.length ? pathCandidates : [subschema];
  const multiCandidate = candidates.length > 1;

  const providedForConcrete = (concreteName: string): Set<string> | undefined => {
    const originSS = providesOrigin?.providedSelectionSet;
    if (!originSS) {
      return providedFieldNames as Set<string> | undefined;
    }
    const typed = fieldNamesFromProvidesSelectionSet(originSS, concreteName, gatewaySchema);
    if (!typed.size && !providedFieldNames?.size) {
      return providedFieldNames as Set<string> | undefined;
    }
    return new Set([...(providedFieldNames ?? []), ...typed]);
  };

  const parentTypeForExclusive =
    subschema.transformedSchema.getType(parentTypeName) ??
    subschema.schema.getType(parentTypeName) ??
    gatewaySchema.getType(parentTypeName);
  const parentIsUnionForExclusive = isUnionType(parentTypeForExclusive);

  const pushConcreteFields = (
    concreteName: string,
    fieldSelections: readonly SelectionNode[],
    /** Preserve occurrence `@skip`/`@include` when expanding abstract parents. */
    gateDirectives?: readonly DirectiveNode[],
  ) => {
    // Multi-candidate shareable path: exclusive union members stay typename-only.
    // Interface parents are out of scope for this exclusion (partial-union only).
    if (
      multiCandidate &&
      parentIsUnionForExclusive &&
      !memberPresentOnAllCandidates(parentTypeName, concreteName, candidates) &&
      typePresentOnSubschema(subschema, concreteName)
    ) {
      const dirs = gateDirectives?.length ? [...gateDirectives] : undefined;
      available.push({
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: {
          kind: Kind.NAMED_TYPE,
          name: { kind: Kind.NAME, value: concreteName },
        },
        directives: dirs,
        selectionSet: selectionSetOf([TYPENAME_FIELD]),
      });
      return;
    }
    if (
      multiCandidate &&
      parentIsUnionForExclusive &&
      !memberPresentOnAllCandidates(parentTypeName, concreteName, candidates)
    ) {
      return;
    }
    const nested = partitionSelectionsForSubschema(
      subschema,
      concreteName,
      selectionSetOf(fieldSelections),
      fragments,
      planCtx,
      providedForConcrete(concreteName),
      stitchingInfo,
      gatewaySchema,
      providesOrigin,
      candidates,
    );
    const dirs = gateDirectives?.length ? [...gateDirectives] : undefined;
    if (nested.available.length) {
      available.push({
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: {
          kind: Kind.NAMED_TYPE,
          name: { kind: Kind.NAME, value: concreteName },
        },
        directives: dirs,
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
        directives: dirs,
        selectionSet: selectionSetOf(nested.unavailable),
      });
    }
  };

  /**
   * Re-apply fragment directives after flattening onto a concrete.
   * Keep ALL directives (include/skip and fragment-only) on a gated inline
   * fragment wrap — do not stamp include/skip onto fields. Independently
   * gated occurrences (`@include($a)` vs `@include($b)`) must stay separate
   * through concrete partitioning so GraphQL can OR them; stamping then
   * merging by response key either drops a gate or strips both.
   */
  const withFragmentGates = (
    nested: readonly SelectionNode[],
    gateDirectives: readonly DirectiveNode[] | undefined,
    concreteName: string,
  ): SelectionNode[] => {
    if (!gateDirectives?.length) {
      return [...nested];
    }
    return [
      {
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: {
          kind: Kind.NAMED_TYPE,
          name: { kind: Kind.NAME, value: concreteName },
        },
        directives: [...gateDirectives],
        selectionSet: selectionSetOf(nested),
      },
    ];
  };

  /** Flatten nested interface/union fragments onto a concrete (Toaster ← WithWarranty). */
  const flattenOntoConcrete = (
    concreteName: string,
    selections: readonly SelectionNode[],
  ): SelectionNode[] => {
    const out: SelectionNode[] = [];
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        out.push(sel);
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        const cond = sel.typeCondition?.name.value;
        const gates = sel.directives;
        if (!cond || cond === concreteName) {
          out.push(
            ...withFragmentGates(
              flattenOntoConcrete(concreteName, sel.selectionSet.selections),
              gates,
              concreteName,
            ),
          );
          continue;
        }
        const gwCond = gatewaySchema.getType(cond);
        const concrete = gatewaySchema.getType(concreteName);
        if (
          isInterfaceType(gwCond) &&
          isObjectType(concrete) &&
          concrete.getInterfaces().some(i => i.name === cond)
        ) {
          // Only keep if this concrete implements cond on the subgraph OR the
          // selected fields exist on the concrete locally (union+sibling iface).
          // Gateway-only interfaces are absent from the subgraph — do not call
          // getPossibleTypes(undefined) (throws and aborts the whole plan).
          const subConcrete = subschema.transformedSchema.getType(concreteName);
          const subCond = subschema.transformedSchema.getType(cond);
          if (
            isObjectType(subConcrete) &&
            ((isInterfaceType(subCond) &&
              subschema.transformedSchema
                .getPossibleTypes(subCond)
                .some(t => t.name === concreteName)) ||
              sel.selectionSet.selections.some(
                s =>
                  s.kind === Kind.FIELD &&
                  (s.name.value === '__typename' ||
                    fieldAvailableOnSubschema(subschema, concreteName, s.name.value)),
              ))
          ) {
            out.push(
              ...withFragmentGates(
                flattenOntoConcrete(concreteName, sel.selectionSet.selections),
                gates,
                concreteName,
              ),
            );
          }
        } else if (
          isUnionType(gwCond) &&
          isObjectType(concrete) &&
          gwCond.getTypes().some(t => t.name === concreteName)
        ) {
          // Nested union condition (e.g. Other under Tagged): keep when the
          // concrete is a gateway member of that union.
          out.push(
            ...withFragmentGates(
              flattenOntoConcrete(concreteName, sel.selectionSet.selections),
              gates,
              concreteName,
            ),
          );
        } else if (cond === parentTypeName) {
          out.push(
            ...withFragmentGates(
              flattenOntoConcrete(concreteName, sel.selectionSet.selections),
              gates,
              concreteName,
            ),
          );
        }
      } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments[sel.name.value];
        if (!fragment) {
          continue;
        }
        // Reuse inline-fragment condition handling so a spread on OnlyA does
        // not leak onto Common when flattening under a shared interface.
        // Only @skip/@include move onto the synthetic inline (spread-only
        // directives are illegal on INLINE_FRAGMENT).
        const gates = skipIncludeDirectives(fragment.directives, sel.directives);
        out.push(
          ...flattenOntoConcrete(concreteName, [
            {
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: fragment.typeCondition,
              directives: gates,
              selectionSet: fragment.selectionSet,
            },
          ]),
        );
      }
    }
    return out;
  };

  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        available.push(sel);
        continue;
      }
      // Hive QP: abstract fields are planned per concrete when ownership
      // differs across implementers (@override). When the field exists on the
      // abstract itself and every local concrete can fetch it, keep the plain
      // field — avoids unneeded `... on Movie_Type { title }` wraps.
      const concretes = concretesOnSubschema(subschema, parentTypeName, gatewaySchema);
      if (concretes.length) {
        const overrideAllows = (typeName: string): boolean => {
          if (planCtx.context == null || sel.name.value === '__typename') {
            return true;
          }
          const overrideHandler = subschema.merge?.[typeName]?.fields?.[sel.name.value]?.override;
          if (overrideHandler == null) {
            return true;
          }
          const info = {
            schema: gatewaySchema,
            parentType: gatewaySchema.getType(typeName),
            fieldName: sel.name.value,
            fieldNodes: [],
            fragments: EMPTY_FRAGMENTS,
            variableValues: {},
            path: { key: sel.name.value, typename: typeName, prev: undefined },
          } as any;
          return handleOverrideByDelegation(info, planCtx.context, overrideHandler);
        };
        const onAbstract =
          fieldFetchableOnSubschema(
            stitchingInfo,
            subschema,
            parentTypeName,
            sel.name.value,
            // Abstract parent: include concrete-arm provides (`... on Book`).
            providedForConcrete(parentTypeName) ?? providedFieldNames,
          ) && overrideAllows(parentTypeName);
        const concreteFetchable = concretes.map(
          concrete =>
            fieldFetchableOnSubschema(
              stitchingInfo,
              subschema,
              concrete.name,
              sel.name.value,
              providedForConcrete(concrete.name),
            ) && overrideAllows(concrete.name),
        );
        // Type-conditioned @provides only (`... on Book { publisher }`): do not
        // keep a plain abstract field — that drops concrete-arm nested leaves
        // (Media.publisher.name) and schedules an owner hop. Expand per concrete.
        const originSS = providesOrigin?.providedSelectionSet;
        const providedOnlyViaConcreteArms =
          originSS != null &&
          fieldNamesFromProvidesSelectionSet(originSS, parentTypeName, gatewaySchema).has(
            sel.name.value,
          ) &&
          !fieldNamesFromProvidesSelectionSet(originSS).has(sel.name.value);
        if (onAbstract && concreteFetchable.every(Boolean) && !providedOnlyViaConcreteArms) {
          available.push(sel);
          continue;
        }
        let anyLocal = false;
        for (let i = 0; i < concretes.length; i++) {
          const concrete = concretes[i]!;
          if (concreteFetchable[i]) {
            pushConcreteFields(concrete.name, [sel]);
            anyLocal = true;
          } else {
            unavailable.push({
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: {
                kind: Kind.NAMED_TYPE,
                name: { kind: Kind.NAME, value: concrete.name },
              },
              selectionSet: selectionSetOf([sel]),
            });
          }
        }
        if (!anyLocal) {
          // No local concrete can satisfy it - keep a typeless marker so
          // follow-up planning still sees the client field.
          unavailable.push(sel);
        }
        continue;
      }
      // Interface-object (no local concretes): fetch on the interface itself.
      if (
        fieldFetchableOnSubschema(
          stitchingInfo,
          subschema,
          parentTypeName,
          sel.name.value,
          providedFieldNames,
        )
      ) {
        available.push(sel);
      } else {
        unavailable.push(sel);
      }
      continue;
    }

    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const cond = sel.typeCondition?.name.value ?? parentTypeName;
      const gwCond = gatewaySchema.getType(cond);

      if (isObjectType(gwCond)) {
        if (canSpreadOnSubschema(subschema, parentTypeName, cond)) {
          pushConcreteFields(cond, sel.selectionSet.selections, sel.directives);
        } else if (
          // @interfaceObject: concrete absent / not spreadable, but the
          // interface parent is here - keep interface-owned fields on this hop.
          isInterfaceType(
            subschema.transformedSchema.getType(parentTypeName) ??
              subschema.schema.getType(parentTypeName),
          )
        ) {
          const nested = partitionSelectionsForSubschema(
            subschema,
            parentTypeName,
            sel.selectionSet,
            fragments,
            planCtx,
            providedFieldNames,
            stitchingInfo,
            gatewaySchema,
            providesOrigin,
            candidates,
          );
          for (const a of nested.available) {
            available.push(a);
          }
          if (nested.unavailable.length) {
            unavailable.push({
              ...sel,
              selectionSet: selectionSetOf(nested.unavailable),
            });
          } else if (nested.available.length) {
            // Typename probe so later hops can discriminate Admin vs User.
            unavailable.push({
              ...sel,
              selectionSet: selectionSetOf([TYPENAME_FIELD]),
            });
          }
        } else {
          unavailable.push(sel);
        }
        continue;
      }

      if (isInterfaceType(gwCond) || isUnionType(gwCond) || cond === parentTypeName) {
        // Expand to subgraph concretes under the parent (Hive FetchGraph style).
        const concretes = concretesOnSubschema(subschema, parentTypeName, gatewaySchema);
        // For a narrower interface condition (WithWarranty under Node), intersect
        // with gateway implementers that also exist in the concrete list.
        let targets = concretes;
        if (isInterfaceType(gwCond) && cond !== parentTypeName) {
          const impl = new Set(gatewaySchema.getPossibleTypes(gwCond).map(t => t.name));
          const parentSub =
            subschema.transformedSchema.getType(parentTypeName) ??
            subschema.schema.getType(parentTypeName);
          if (isUnionType(parentSub)) {
            // Under a union: concrete-expand gateway implementers that are union
            // members but do NOT implement the iface locally (Oven), then keep
            // `... on Node` for local implementers (Toaster). Order matches
            // classic prepareGatewayDocument (Oven before Node).
            const subCond = subschema.transformedSchema.getType(cond);
            const localImplNames = isInterfaceType(subCond)
              ? new Set(subschema.transformedSchema.getPossibleTypes(subCond).map(t => t.name))
              : new Set<string>();
            targets = concretes.filter(c => impl.has(c.name) && !localImplNames.has(c.name));
            for (const concrete of targets) {
              const flattened = flattenOntoConcrete(concrete.name, sel.selectionSet.selections);
              if (flattened.length) {
                pushConcreteFields(concrete.name, flattened, sel.directives);
              }
            }
            if (isInterfaceType(subCond)) {
              // Multi-candidate under a union: expand local implementers onto
              // concrete union members so exclusive arms stay typename-only.
              if (multiCandidate) {
                for (const concrete of subschema.transformedSchema.getPossibleTypes(subCond)) {
                  if (!parentSub.getTypes().some(t => t.name === concrete.name)) {
                    continue;
                  }
                  const flattened = flattenOntoConcrete(concrete.name, sel.selectionSet.selections);
                  if (flattened.length) {
                    pushConcreteFields(concrete.name, flattened, sel.directives);
                  }
                }
              } else {
                const nested = partitionSelectionsForSubschema(
                  subschema,
                  cond,
                  sel.selectionSet,
                  fragments,
                  planCtx,
                  providedFieldNames,
                  stitchingInfo,
                  gatewaySchema,
                  providesOrigin,
                  candidates,
                );
                if (nested.available.length) {
                  available.push({
                    ...sel,
                    selectionSet: selectionSetOf(nested.available),
                  });
                }
                for (const u of nested.unavailable) {
                  unavailable.push(u);
                }
              }
            } else if (!targets.length) {
              unavailable.push(sel);
            }
            continue;
          } else {
            // Under an interface parent, only local implementers are spreadable.
            const subCond = subschema.transformedSchema.getType(cond);
            if (isInterfaceType(subCond)) {
              const local = new Set(
                subschema.transformedSchema.getPossibleTypes(subCond).map(t => t.name),
              );
              targets = concretes.filter(c => local.has(c.name));
            } else {
              targets = concretes.filter(c => impl.has(c.name));
            }
          }
        }
        if (!targets.length) {
          unavailable.push(sel);
          continue;
        }
        for (const concrete of targets) {
          const flattened = flattenOntoConcrete(concrete.name, sel.selectionSet.selections);
          if (flattened.length) {
            pushConcreteFields(concrete.name, flattened, sel.directives);
          }
        }
        continue;
      }

      unavailable.push(sel);
      continue;
    }

    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = fragments[sel.name.value];
      if (!fragment) {
        unavailable.push(sel);
        continue;
      }
      // Keep the parent abstract in scope (union/interface) so named spreads
      // expand like equivalent inline fragments under that parent.
      // Only @skip/@include — FRAGMENT_SPREAD-only directives must not land on
      // INLINE_FRAGMENT (subgraph location validation).
      const syntheticInline: InlineFragmentNode = {
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: fragment.typeCondition,
        directives: skipIncludeDirectives(fragment.directives, sel.directives),
        selectionSet: fragment.selectionSet,
      };
      const expanded = expandAbstractSelectionsForSubschema(
        subschema,
        parentTypeName,
        selectionSetOf([syntheticInline]),
        fragments,
        planCtx,
        stitchingInfo,
        gatewaySchema,
        providedFieldNames,
        providesOrigin,
        candidates,
      );
      for (const a of expanded.available) {
        available.push(a);
      }
      for (const u of expanded.unavailable) {
        unavailable.push(u);
      }
    }
  }

  return { available, unavailable };
}
