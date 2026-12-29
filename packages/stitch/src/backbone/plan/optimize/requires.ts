import {
  getNamedType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  Kind,
  type FieldNode,
  type GraphQLObjectType,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { fieldAvailableOnSubschema } from '../ownership.js';
import { findRequiresMergeFieldConfig } from '../planCaches.js';
import type { PlanCtx } from '../resolveTo/deps.js';

/** Locate merge field config on this subschema (or same-name entry splits). */
export function findMergeFieldConfig(
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  typeName: string,
  fieldName: string,
  planCtx?: PlanCtx,
) {
  if (planCtx) {
    return findRequiresMergeFieldConfig(planCtx, subschema, typeName, fieldName);
  }
  const direct = subschema.merge?.[typeName]?.fields?.[fieldName];
  if (direct?.selectionSet || direct?.computed || direct?.contextArguments?.length) {
    return direct;
  }
  for (const s of stitchingInfo.subschemaMap.values()) {
    if (subschema.name && s.name !== subschema.name) {
      continue;
    }
    const field = s.merge?.[typeName]?.fields?.[fieldName];
    if (field?.selectionSet || field?.computed || field?.contextArguments?.length) {
      return field;
    }
  }
  return direct;
}

/**
 * True when a @requires dep tree selects nested fields this subschema cannot
 * resolve (e.g. `comments { authorId }` on D where authorId is external).
 * Those need a follow-up entity node before the requiring field can run.
 */
export function requiresTreeNeedsExternalFollowUp(
  subschema: Subschema,
  parentTypeName: string,
  dep: FieldNode,
): boolean {
  if (!dep.selectionSet) {
    return false;
  }
  const parentType =
    subschema.transformedSchema.getType(parentTypeName) ?? subschema.schema.getType(parentTypeName);
  if (!parentType || !('getFields' in parentType)) {
    return false;
  }
  const field = (parentType as GraphQLObjectType).getFields()[dep.name.value];
  if (!field) {
    // Dep field itself missing here - treat as needing follow-up.
    return true;
  }
  const namedReturn = getNamedType(field.type);
  const walk = (typeName: string, ss: SelectionSetNode): boolean => {
    for (const sel of ss.selections) {
      if (sel.kind === Kind.FIELD) {
        if (sel.name.value === '__typename') {
          continue;
        }
        if (!fieldAvailableOnSubschema(subschema, typeName, sel.name.value)) {
          return true;
        }
        if (sel.selectionSet) {
          const t =
            subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
          if (t && 'getFields' in t) {
            const childField = (t as GraphQLObjectType).getFields()[sel.name.value];
            if (childField) {
              const childNamed = getNamedType(childField.type);
              if (
                (isObjectType(childNamed) || isInterfaceType(childNamed)) &&
                walk(childNamed.name, sel.selectionSet)
              ) {
                return true;
              }
            }
          }
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
        const on = sel.typeCondition?.name.value ?? typeName;
        if (walk(on, sel.selectionSet)) {
          return true;
        }
      }
    }
    return false;
  };
  const startType =
    isObjectType(namedReturn) || isInterfaceType(namedReturn) || isUnionType(namedReturn)
      ? namedReturn.name
      : parentTypeName;
  return walk(startType, dep.selectionSet);
}

export function collectSelectedFieldNames(selectionSet: SelectionSetNode): Set<string> {
  const names = collectTopLevelFieldNames(selectionSet);
  for (const sel of selectionSet.selections) {
    // Fragments without a type condition hold extra `@skip` and `@include` conditions.
    if (sel.kind === Kind.INLINE_FRAGMENT && sel.typeCondition == null) {
      for (const name of collectSelectedFieldNames(sel.selectionSet)) {
        names.add(name);
      }
    }
  }
  return names;
}

export function collectTopLevelFieldNames(selectionSet: SelectionSetNode): Set<string> {
  const names = new Set<string>();
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      names.add(sel.name.value);
    }
  }
  return names;
}
