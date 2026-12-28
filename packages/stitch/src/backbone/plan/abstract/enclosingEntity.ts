import {
  getNamedType,
  isInterfaceType,
  isObjectType,
  Kind,
  type FieldNode,
  type GraphQLNamedType,
  type SelectionNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { isLocalField } from '../../localFields.js';
import { keySelectionSetsForSubschema } from '../optimize/dependsOnHelpers.js';
import { fieldAvailableOnSubschema } from '../ownership.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { concretesOnSubschema } from './expandHelpers.js';

/**
 * True when `subschema` returns `typeName` but some of `selections` can only be
 * loaded again through the entity around it. In `part { depot { zone } }`,
 * `Depot` has no key, so `zone` needs the key of `Part`.
 *
 * An entity that can be loaded by its own key answers false: its fetch reads
 * that key, not the one of the object around it.
 */
export function needsEnclosingEntityKey(
  planCtx: PlanCtx,
  subschema: Subschema,
  typeName: string,
  selections: readonly SelectionNode[],
): boolean {
  return selections.some(selection => {
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      return needsEnclosingEntityKey(
        planCtx,
        subschema,
        selection.typeCondition?.name.value ?? typeName,
        selection.selectionSet.selections,
      );
    }
    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      const fragment = planCtx.fragments[selection.name.value];
      return (
        fragment != null &&
        needsEnclosingEntityKey(
          planCtx,
          subschema,
          fragment.typeCondition.name.value,
          fragment.selectionSet.selections,
        )
      );
    }
    const fieldName = selection.name.value;
    if (
      fieldName === '__typename' ||
      isLocalField(planCtx.stitchingInfo.localFields, typeName, fieldName)
    ) {
      return false;
    }
    if (
      fieldAvailableOnSubschema(subschema, typeName, fieldName) &&
      !fieldNeedsEnclosingEntityKey(planCtx, subschema, typeName, selection)
    ) {
      return false;
    }
    if (hasOwnRouteToField(planCtx, subschema, typeName, fieldName)) {
      return false;
    }
    // The key of an interface can live on its possible types only.
    const concretes = isInterfaceType(planCtx.schema.getType(typeName))
      ? concretesOnSubschema(subschema, typeName, planCtx.schema)
      : [];
    return (
      !concretes.length ||
      concretes.some(concrete =>
        needsEnclosingEntityKey(planCtx, subschema, concrete.name, [selection]),
      )
    );
  });
}

/** True when the object `field` returns needs the key of the entity `parentTypeName`. */
export function fieldNeedsEnclosingEntityKey(
  planCtx: PlanCtx,
  subschema: Subschema,
  parentTypeName: string,
  field: FieldNode,
): boolean {
  const nestedTypeName =
    field.selectionSet && fieldTypeName(planCtx.schema.getType(parentTypeName), field.name.value);
  return (
    nestedTypeName != null &&
    needsEnclosingEntityKey(planCtx, subschema, nestedTypeName, field.selectionSet!.selections)
  );
}

/** Another subschema has the field and loads the type by key, and a key is available here. */
function hasOwnRouteToField(
  planCtx: PlanCtx,
  subschema: Subschema,
  typeName: string,
  fieldName: string,
): boolean {
  const mergedTypeInfo = planCtx.stitchingInfo.mergedTypes[typeName];
  const targets = mergedTypeInfo?.targetSubschemas?.get(subschema);
  return (
    targets != null &&
    targets.some(target => fieldAvailableOnSubschema(target, typeName, fieldName)) &&
    targets.some(target => {
      const keys = keySelectionSetsForSubschema(mergedTypeInfo, target);
      return (
        keys.length === 0 ||
        keys.some(key =>
          key.selections.every(
            field =>
              field.kind !== Kind.FIELD ||
              fieldAvailableOnSubschema(subschema, typeName, field.name.value),
          ),
        )
      );
    })
  );
}

function fieldTypeName(
  parentType: GraphQLNamedType | undefined,
  fieldName: string,
): string | undefined {
  if (!isObjectType(parentType) && !isInterfaceType(parentType)) {
    return undefined;
  }
  const field = parentType.getFields()[fieldName];
  return field && getNamedType(field.type).name;
}
