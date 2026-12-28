import {
  getNamedType,
  isAbstractType,
  isCompositeType,
  isInterfaceType,
  isObjectType,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLNamedType,
  type GraphQLSchema,
  type SelectionNode,
} from 'graphql';
import { isUnconditionallyOmittedByDirectives } from '../local/nodeMeta.js';
import { responseKeyOf } from '../optimize/rootCoverage.js';
import type { PlannedField, PlannedFields } from './coverage.js';

/** Everything the plan writes at the response key of `field` when the parent is a `parentType`. */
function plannedEntriesOf(
  schema: GraphQLSchema,
  parents: readonly PlannedFields[],
  parentType: GraphQLNamedType,
  field: FieldNode,
): PlannedField[] {
  return parents.flatMap(parent =>
    (parent.fields.get(responseKeyOf(field)) ?? []).filter(({ parentTypes }) =>
      parentTypes.every(name => {
        if (name === parentType.name || isAbstractType(parentType)) {
          return true;
        }
        const type = schema.getType(name);
        return isAbstractType(type) && isObjectType(parentType)
          ? schema.isSubType(type, parentType)
          : false;
      }),
    ),
  );
}

/** What the plan writes for `field` when the parent object is a `parentType`. */
export function plannedValuesOf(
  schema: GraphQLSchema,
  parents: readonly PlannedFields[],
  parentType: GraphQLNamedType,
  field: FieldNode,
): PlannedFields[] {
  return plannedEntriesOf(schema, parents, parentType, field)
    .filter(({ fieldName }) => fieldName == null || fieldName === field.name.value)
    .map(({ value }) => value);
}

function fieldsForType(
  schema: GraphQLSchema,
  fragments: Record<string, FragmentDefinitionNode>,
  selections: readonly SelectionNode[],
  type: GraphQLNamedType,
): FieldNode[] {
  return selections.flatMap(selection => {
    if (isUnconditionallyOmittedByDirectives(selection.directives)) {
      return [];
    }
    if (selection.kind === Kind.FIELD) {
      return [selection];
    }
    const fragment =
      selection.kind === Kind.FRAGMENT_SPREAD ? fragments[selection.name.value] : selection;
    const condition = fragment?.typeCondition && schema.getType(fragment.typeCondition.name.value);
    const applies =
      condition == null ||
      condition === type ||
      (isAbstractType(condition) && isObjectType(type) && schema.isSubType(condition, type));
    return fragment != null && applies
      ? fieldsForType(schema, fragments, fragment.selectionSet.selections, type)
      : [];
  });
}

/**
 * Whether the plan writes the whole subtree of `field`. The fields of a deeper
 * `Query` do not count, because the caller checks those on their own.
 */
export function isFieldPlanned(
  schema: GraphQLSchema,
  fragments: Record<string, FragmentDefinitionNode>,
  field: FieldNode,
  parentType: GraphQLNamedType,
  parents: readonly PlannedFields[],
): boolean {
  if (field.name.value === '__typename') {
    return true;
  }
  const entries = plannedEntriesOf(schema, parents, parentType, field);
  // A key that the plan adds under the response key of another field overwrites it.
  if (entries.some(({ fieldName }) => fieldName != null && fieldName !== field.name.value)) {
    return false;
  }
  // The path of an entity request alone does not load the field.
  if (!entries.some(({ fieldName, value }) => fieldName != null || value.resolved)) {
    return false;
  }
  const values = entries.map(({ value }) => value);
  if (values.some(value => value.resolved)) {
    return true;
  }
  const definition =
    isObjectType(parentType) || isInterfaceType(parentType)
      ? parentType.getFields()[field.name.value]
      : undefined;
  if (definition == null || !field.selectionSet) {
    return true;
  }
  const type = getNamedType(definition.type);
  if (type === schema.getQueryType() || !isCompositeType(type)) {
    return true;
  }
  const { selections } = field.selectionSet;
  const possibleTypes = isAbstractType(type)
    ? schema.getPossibleTypes(type).filter(possibleType => possibleType !== schema.getQueryType())
    : [type];
  return possibleTypes.every(possibleType =>
    fieldsForType(schema, fragments, selections, possibleType).every(child =>
      isFieldPlanned(schema, fragments, child, possibleType, values),
    ),
  );
}
