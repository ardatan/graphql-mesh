import {
  getNamedType,
  isAbstractType,
  isCompositeType,
  isNonNullType,
  isObjectType,
  Kind,
  type DirectiveNode,
  type FieldNode,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { mergeKeyNamesFromSelection } from '../../selection/mergeKeys.js';
import { directivesGateKey } from '../../selection/setBasics.js';
import { keySelectionSetsForSubschema } from '../dependsOnHelpers.js';
import { fieldResponseKey } from '../fetchKeys.js';
import { fieldValueKey } from '../reusedResponseNames.js';

export type EntitySelection = { entityTypeName: string; selectionSet: SelectionSetNode };

type Occurrence = { field: FieldNode; gate: Gates };

type ObjectFields = {
  /** By field, arguments and gate, which decide whether a failure can happen here. */
  byValue: Map<string, FieldNode>;
  /** By response name, where nested objects of both sides meet. */
  byResponse: Map<string, Occurrence[]>;
};

export function possibleTypeNames(schema: GraphQLSchema, typeName: string): string[] {
  const type = schema.getType(typeName);
  return isAbstractType(type) ? schema.getPossibleTypes(type).map(t => t.name) : [typeName];
}

type Gates = readonly string[];

function gatesOf(outer: Gates, directives: readonly DirectiveNode[] | undefined): Gates {
  return directives?.length
    ? [...outer, ...directives.map(directive => `@${directivesGateKey([directive])}`)]
    : outer;
}

/**
 * Tells whether two entity selections can share one entity list. A non-null
 * field that fails turns its whole object into `null`, so an object that one
 * selection reads must not run a non-null field that only the other selects.
 */
export class NonNullSharing {
  private readonly keysByType = new Map<string, ReadonlySet<string>>();
  private readonly fieldsBySelection = new WeakMap<SelectionSetNode, Map<string, ObjectFields>>();

  constructor(
    private readonly schema: GraphQLSchema,
    private readonly stitchingInfo: StitchingInfo,
    private readonly subschema: Subschema,
  ) {}

  conflicts(a: EntitySelection, b: EntitySelection): boolean {
    if (a.selectionSet === b.selectionSet && a.entityTypeName === b.entityTypeName) {
      return false;
    }
    const typesOfB = possibleTypeNames(this.schema, b.entityTypeName);
    for (const typeName of possibleTypeNames(this.schema, a.entityTypeName)) {
      if (
        typesOfB.includes(typeName) &&
        this.objectsConflict(
          typeName,
          this.fieldsOf(a.selectionSet, typeName),
          this.fieldsOf(b.selectionSet, typeName),
        )
      ) {
        return true;
      }
    }
    return false;
  }

  private fieldsOf(selectionSet: SelectionSetNode, typeName: string): ObjectFields {
    let byType = this.fieldsBySelection.get(selectionSet);
    if (byType == null) {
      byType = new Map();
      this.fieldsBySelection.set(selectionSet, byType);
    }
    let fields = byType.get(typeName);
    if (fields == null) {
      fields = this.collect(selectionSet.selections, typeName);
      byType.set(typeName, fields);
    }
    return fields;
  }

  private collect(
    selections: readonly SelectionNode[],
    typeName: string,
    outerGate: Gates = [],
  ): ObjectFields {
    const fields: ObjectFields = { byValue: new Map(), byResponse: new Map() };
    const walk = (nodes: readonly SelectionNode[], gate: Gates) => {
      for (const node of nodes) {
        if (node.kind === Kind.INLINE_FRAGMENT) {
          const condition = node.typeCondition?.name.value;
          if (condition == null || possibleTypeNames(this.schema, condition).includes(typeName)) {
            walk(node.selectionSet.selections, gatesOf(gate, node.directives));
          }
          continue;
        }
        if (node.kind !== Kind.FIELD || node.name.value === '__typename') {
          continue;
        }
        const fieldGate = gatesOf(gate, node.directives);
        const value = fieldGate.length
          ? `${fieldValueKey(node)}${[...fieldGate].sort().join('')}`
          : fieldValueKey(node);
        fields.byValue.set(value, node);
        const response = fieldResponseKey(node);
        const named = fields.byResponse.get(response);
        if (named == null) {
          fields.byResponse.set(response, [{ field: node, gate: fieldGate }]);
        } else {
          named.push({ field: node, gate: fieldGate });
        }
      }
    };
    walk(selections, outerGate);
    return fields;
  }

  private objectsConflict(typeName: string, a: ObjectFields, b: ObjectFields): boolean {
    const type = this.schema.getType(typeName);
    if (!isObjectType(type) || !a.byValue.size || !b.byValue.size) {
      return false;
    }
    const definitions = type.getFields();
    const keys = this.keysOf(typeName);
    for (const [one, other] of [
      [a, b],
      [b, a],
    ] as const) {
      for (const [value, field] of one.byValue) {
        const name = field.name.value;
        const definition = definitions[name];
        if (
          definition != null &&
          isNonNullType(definition.type) &&
          !keys.has(name) &&
          !other.byValue.has(value)
        ) {
          return true;
        }
      }
    }
    for (const [one, other] of [
      [a, b],
      [b, a],
    ] as const) {
      for (const [response, fields] of one.byResponse) {
        const definition = definitions[fields[0]!.field.name.value];
        if (definition == null || fields[0]!.field.selectionSet == null) {
          continue;
        }
        const nested = getNamedType(definition.type);
        if (!isCompositeType(nested)) {
          continue;
        }
        const others = other.byResponse.get(response);
        if (others == null) {
          // The same non-null object under another name still nulls this object.
          if (isNonNullType(definition.type) && this.canNull(fields, nested.name)) {
            return true;
          }
          continue;
        }
        if (one !== a) {
          continue;
        }
        for (const name of possibleTypeNames(this.schema, nested.name)) {
          if (
            this.objectsConflict(
              name,
              this.nestedFields(fields, name),
              this.nestedFields(others, name),
            )
          ) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /** Whether a failing non-null field below `parents` can null the object they select. */
  private canNull(parents: readonly Occurrence[], typeName: string): boolean {
    return possibleTypeNames(this.schema, typeName).some(name => {
      const type = this.schema.getType(name);
      if (!isObjectType(type)) {
        return false;
      }
      const definitions = type.getFields();
      for (const fields of this.nestedFields(parents, name).byResponse.values()) {
        const definition = definitions[fields[0]!.field.name.value];
        if (definition == null || !isNonNullType(definition.type)) {
          continue;
        }
        return true;
      }
      return false;
    });
  }

  private nestedFields(parents: readonly Occurrence[], typeName: string): ObjectFields {
    const merged: ObjectFields = { byValue: new Map(), byResponse: new Map() };
    for (const { field, gate } of parents) {
      const fields = this.collect(field.selectionSet?.selections ?? [], typeName, gate);
      for (const [value, child] of fields.byValue) {
        merged.byValue.set(value, child);
      }
      for (const [response, children] of fields.byResponse) {
        merged.byResponse.set(response, [...(merged.byResponse.get(response) ?? []), ...children]);
      }
    }
    return merged;
  }

  /** Merge keys are loaded for every entity, so they do not separate lists. */
  private keysOf(typeName: string): ReadonlySet<string> {
    let keys = this.keysByType.get(typeName);
    if (keys == null) {
      const merged = this.stitchingInfo.mergedTypes[typeName];
      keys = new Set(
        keySelectionSetsForSubschema(merged, this.subschema).flatMap(mergeKeyNamesFromSelection),
      );
      this.keysByType.set(typeName, keys);
    }
    return keys;
  }
}
