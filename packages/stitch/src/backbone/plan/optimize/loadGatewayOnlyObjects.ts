import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  type FieldNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import { fieldAvailableOnSubschema } from '../ownership.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import {
  existenceSelectionForGatewayOnlyFields,
  type TypedField,
} from '../selection/gatewayOnly.js';
import { selectionSetOf } from '../selection/setBasics.js';
import { forEachExecutableFetchOccurrence } from './fetchWalk.js';

type TypedSelectionSet = { selectionSet: SelectionSetNode; typeName: string };

/**
 * Loads nested objects on which the client selects only gateway fields. An entity
 * request has nothing to select on such an object and leaves it out, so the
 * client would get `null` for it.
 *
 * Runs on the whole plan, because one object can be selected in several places
 * (`extra { v } ... on Part { extra { bare } }`) that become separate requests at
 * first. An object that another selection already loads is left as it is.
 */
export function loadGatewayOnlyObjects(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const { schema, fragments, operation, stitchingInfo } = planCtx;
  const { localFields } = stitchingInfo;
  if (!localFields?.size) {
    return root;
  }

  const fieldTypeName = ({ field, typeName }: TypedField): string | undefined => {
    const type = schema.getType(typeName);
    const definition =
      isObjectType(type) || isInterfaceType(type) ? type.getFields()[field.name.value] : undefined;
    return definition && getNamedType(definition.type).name;
  };

  const isSubtype = (typeName: string, superTypeName: string): boolean => {
    const type = schema.getType(typeName);
    const superType = schema.getType(superTypeName);
    return (
      typeName === superTypeName ||
      (isAbstractType(superType) &&
        (isObjectType(type) || isInterfaceType(type)) &&
        schema.isSubType(superType, type))
    );
  };

  const fragmentOf = (sel: SelectionNode, typeName: string): TypedSelectionSet | undefined => {
    if (sel.kind === Kind.FIELD) {
      return undefined;
    }
    const fragment = sel.kind === Kind.INLINE_FRAGMENT ? sel : fragments[sel.name.value];
    const condition = fragment?.typeCondition?.name.value ?? typeName;
    return (
      fragment && {
        selectionSet: fragment.selectionSet,
        typeName: isSubtype(typeName, condition) ? typeName : condition,
      }
    );
  };

  const typedFields = ({ selectionSet, typeName }: TypedSelectionSet): TypedField[] =>
    selectionSet.selections.flatMap(sel => {
      if (sel.kind === Kind.FIELD) {
        return { field: sel, typeName };
      }
      const fragment = fragmentOf(sel, typeName);
      return fragment ? typedFields(fragment) : [];
    });

  /**
   * Delegation can add keys, field dependencies or `__typename` to a selection
   * that names only gateway fields, and then the request already has the object.
   */
  const delegationAddsFields = (
    selectionSet: SelectionSetNode,
    typeName: string,
    subschema: Subschema,
  ): boolean => {
    const fields = typedFields({ selectionSet, typeName });
    if (!fields.length) {
      return false;
    }
    if (
      stitchingInfo.fieldNodesByType[typeName]?.length ||
      fields.some(
        ({ field: { name } }) =>
          stitchingInfo.fieldNodesByField[typeName]?.[name.value]?.length ||
          stitchingInfo.dynamicSelectionSetsByField[typeName]?.[name.value]?.length,
      )
    ) {
      return true;
    }
    const type = schema.getType(typeName);
    return (
      isObjectType(type) &&
      Object.values(schema.getTypeMap()).some(abstractType => {
        if (!isAbstractType(abstractType) || !schema.isSubType(abstractType, type)) {
          return false;
        }
        const ownType = subschema.transformedSchema.getType(abstractType.name);
        return isInterfaceType(abstractType) && isInterfaceType(ownType)
          ? Object.keys(abstractType.getFields()).some(name => !ownType.getFields()[name])
          : !isAbstractType(ownType);
      })
    );
  };

  const isSent = ({ field, typeName }: TypedField, subschema: Subschema): boolean => {
    if (!fieldAvailableOnSubschema(subschema, typeName, field.name.value)) {
      return false;
    }
    const childTypeName = fieldTypeName({ field, typeName });
    return (
      !field.selectionSet ||
      childTypeName == null ||
      typedFields({ selectionSet: field.selectionSet, typeName: childTypeName }).some(child =>
        isSent(child, subschema),
      ) ||
      delegationAddsFields(field.selectionSet, childTypeName, subschema)
    );
  };

  const operationRoot: TypedSelectionSet = {
    selectionSet: operation.selectionSet,
    typeName: getDefinedRootType(schema, operation.operation).name,
  };

  const requestedObjects = (path: readonly PathSegment[]): TypedSelectionSet[] =>
    path.reduce<TypedSelectionSet[]>(
      (parents, responseKey) =>
        parents.flatMap(typedFields).flatMap(({ field, typeName }) => {
          const childTypeName = fieldTypeName({ field, typeName });
          return childTypeName != null && field.selectionSet && responseKeyOf(field) === responseKey
            ? { selectionSet: field.selectionSet, typeName: childTypeName }
            : [];
        }),
      [operationRoot],
    );

  // Response path -> parent types for which some request loads the object there.
  let loadedObjects: Map<string, string[]> | undefined;
  const isLoaded = (path: readonly PathSegment[], parentTypeName: string): boolean => {
    if (!loadedObjects) {
      const loaded = (loadedObjects = new Map<string, string[]>());
      const collect = (
        parent: TypedSelectionSet,
        parentPath: readonly PathSegment[],
        subschema: Subschema,
      ) => {
        for (const selected of typedFields(parent)) {
          const { selectionSet } = selected.field;
          const typeName = fieldTypeName(selected);
          if (!selectionSet || typeName == null || !isSent(selected, subschema)) {
            continue;
          }
          const objectPath = [...parentPath, responseKeyOf(selected.field)];
          const key = objectPath.join('\0');
          loaded.set(key, [...(loaded.get(key) ?? []), selected.typeName]);
          collect({ selectionSet, typeName }, objectPath, subschema);
        }
      };
      forEachExecutableFetchOccurrence(root, occurrence => {
        const node = occurrence.kind === 'Fetch' ? occurrence.node : occurrence.synthetic;
        if (node.entityTypeName != null) {
          for (const path of node.flattenPaths ?? []) {
            collect(
              { selectionSet: node.selectionSet, typeName: node.entityTypeName },
              path,
              node.subschema,
            );
          }
        } else if (node.rootField && !node.resolveToWrite) {
          collect(
            {
              selectionSet: selectionSetOf(node.rootFields ?? [node.rootField]),
              typeName: operationRoot.typeName,
            },
            [],
            node.subschema,
          );
        }
      });
    }
    return !!loadedObjects
      .get(path.join('\0'))
      ?.some(typeName => isSubtype(parentTypeName, typeName));
  };

  const existenceSelection = (
    field: FieldNode,
    typeName: string,
    parentPath: readonly PathSegment[],
  ): SelectionSetNode | undefined => {
    const responseKey = responseKeyOf(field);
    const requested = requestedObjects(parentPath)
      .flatMap(typedFields)
      .filter(({ field: other }) => other.selectionSet && responseKeyOf(other) === responseKey);
    const parentType = schema.getType(typeName);
    const parentTypeNames = isAbstractType(parentType)
      ? schema.getPossibleTypes(parentType).map(type => type.name)
      : [typeName];
    for (const parentTypeName of parentTypeNames) {
      if (isLoaded([...parentPath, responseKey], parentTypeName)) {
        continue;
      }
      const fields = requested
        .filter(other => isSubtype(parentTypeName, other.typeName))
        .flatMap(other => {
          const childTypeName = fieldTypeName(other);
          return childTypeName == null
            ? []
            : typedFields({ selectionSet: other.field.selectionSet!, typeName: childTypeName });
        });
      const selectionSet = existenceSelectionForGatewayOnlyFields(localFields, fields);
      if (selectionSet) {
        return selectionSet;
      }
    }
    return undefined;
  };

  const addMissing = (
    { selectionSet, typeName }: TypedSelectionSet,
    path: readonly PathSegment[],
    subschema: Subschema,
  ): SelectionSetNode => {
    let changed = false;
    const added = new Set<string>();
    const selections = selectionSet.selections.map((sel): SelectionNode => {
      let next: SelectionSetNode | undefined;
      if (sel.kind !== Kind.FIELD) {
        const fragment = fragmentOf(sel, typeName);
        next = fragment && addMissing(fragment, path, subschema);
        if (!next || next === fragment?.selectionSet) {
          return sel;
        }
        changed = true;
        // A fragment definition can be shared, so a changed spread is inlined.
        return sel.kind === Kind.INLINE_FRAGMENT
          ? { ...sel, selectionSet: next }
          : {
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: fragments[sel.name.value]!.typeCondition,
              directives: sel.directives,
              selectionSet: next,
            };
      }
      if (sel.selectionSet) {
        const childTypeName = fieldTypeName({ field: sel, typeName });
        if (childTypeName == null) {
          return sel;
        }
        const responseKey = responseKeyOf(sel);
        next = addMissing(
          { selectionSet: sel.selectionSet, typeName: childTypeName },
          [...path, responseKey],
          subschema,
        );
        if (
          next === sel.selectionSet &&
          !added.has(responseKey) &&
          !isSent({ field: sel, typeName }, subschema)
        ) {
          next = existenceSelection(sel, typeName, path) ?? next;
          added.add(responseKey);
        }
      }
      if (!next || next === sel.selectionSet) {
        return sel;
      }
      changed = true;
      return { ...sel, selectionSet: next };
    });
    return changed ? { ...selectionSet, selections } : selectionSet;
  };

  forEachExecutableFetchOccurrence(root, occurrence => {
    const node =
      occurrence.kind === 'Fetch'
        ? occurrence.node
        : occurrence.node.aliases[occurrence.aliasIndex]!;
    const { subschema } = occurrence.node;
    if (node.entityTypeName == null || !node.flattenPaths) {
      return;
    }
    for (const path of node.flattenPaths) {
      node.selectionSet = addMissing(
        { selectionSet: node.selectionSet, typeName: node.entityTypeName },
        path,
        subschema,
      );
    }
  });
  return root;
}

function responseKeyOf(field: FieldNode): string {
  return field.alias?.value ?? field.name.value;
}
