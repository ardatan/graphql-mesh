import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  type FieldNode,
  type GraphQLNamedType,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo } from '../types.js';

/** Response name on a type -> every shape Stitching may select under it for its own use. */
export type DependencyFieldsByName = ReadonlyMap<string, readonly FieldNode[]>;

export interface DependencyFieldIndex {
  /** True when a dependency is selected with arguments. */
  hasArguments: boolean;
  /** Response names of all dependencies, on any type. */
  names: ReadonlySet<string>;
  /** Response names that a dependency gives to a field of another name (`mergeKey: id`). */
  aliasedNames: ReadonlySet<string>;
  /**
   * Dependencies Stitching may add to an object of this type. For an interface or a
   * union, those of every possible type.
   */
  forType(type: GraphQLNamedType): DependencyFieldsByName;
}

const indexByStitchingInfo = new WeakMap<StitchingInfo, DependencyFieldIndex>();

/**
 * Fields the planner adds to subgraph selections on its own: merge keys,
 * `@requires` inputs and selectionSet hints of gateway resolvers, at any depth.
 * Read from the finished stitching info, so it is the same for every operation.
 */
export function getDependencyFieldIndex(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): DependencyFieldIndex {
  let index = indexByStitchingInfo.get(stitchingInfo);
  if (index == null) {
    index = buildDependencyFieldIndex(schema, stitchingInfo);
    indexByStitchingInfo.set(stitchingInfo, index);
  }
  return index;
}

function buildDependencyFieldIndex(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): DependencyFieldIndex {
  const own = new Map<string, Map<string, FieldNode[]>>();
  const names = new Set<string>();
  const aliasedNames = new Set<string>();
  let hasArguments = false;

  const addField = (typeName: string, node: FieldNode): void => {
    const name = node.name.value;
    if (name === '__typename') {
      return;
    }
    const responseName = node.alias?.value ?? name;
    names.add(responseName);
    if (responseName !== name) {
      aliasedNames.add(responseName);
    }
    let fields = own.get(typeName);
    if (fields == null) {
      fields = new Map();
      own.set(typeName, fields);
    }
    const nodes = fields.get(responseName);
    if (nodes == null) {
      fields.set(responseName, [node]);
    } else if (!nodes.includes(node)) {
      nodes.push(node);
    }
    hasArguments ||= (node.arguments?.length ?? 0) > 0;
    if (node.selectionSet) {
      for (const child of fieldTypeNames(schema, stitchingInfo, typeName, name)) {
        addSelections(child, node.selectionSet);
      }
    }
  };
  const addSelections = (typeName: string, selectionSet: SelectionSetNode): void => {
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.FIELD) {
        addField(typeName, selection);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        addSelections(selection.typeCondition?.name.value ?? typeName, selection.selectionSet);
      }
    }
  };

  for (const typeName in stitchingInfo.mergedTypes) {
    const mergedType = stitchingInfo.mergedTypes[typeName];
    for (const selectionSet of mergedType?.selectionSets?.values() ?? []) {
      addSelections(typeName, selectionSet);
    }
    for (const selectionSets of mergedType?.entryPointSelectionSets?.values() ?? []) {
      for (const selectionSet of selectionSets) {
        addSelections(typeName, selectionSet);
      }
    }
    for (const byField of mergedType?.fieldSelectionSets?.values() ?? []) {
      for (const fieldName in byField) {
        addSelections(typeName, byField[fieldName]!);
      }
    }
  }
  for (const typeName in stitchingInfo.fieldNodesByField) {
    const byField = stitchingInfo.fieldNodesByField[typeName]!;
    for (const fieldName in byField) {
      for (const node of byField[fieldName]!) {
        addField(typeName, node);
      }
    }
  }
  for (const typeName in stitchingInfo.fieldNodesByType) {
    for (const node of stitchingInfo.fieldNodesByType[typeName]!) {
      addField(typeName, node);
    }
  }

  const byType = new Map<string, DependencyFieldsByName>();
  const forType = (type: GraphQLNamedType): DependencyFieldsByName => {
    const cached = byType.get(type.name);
    if (cached != null) {
      return cached;
    }
    const merged = new Map<string, FieldNode[]>();
    const include = (from: DependencyFieldsByName | undefined, only?: Record<string, unknown>) => {
      for (const [name, all] of from ?? []) {
        const nodes = only == null ? all : all.filter(node => node.name.value in only);
        if (nodes.length) {
          merged.set(name, [...new Set([...(merged.get(name) ?? []), ...nodes])]);
        }
      }
    };
    include(own.get(type.name));
    if (isAbstractType(type)) {
      for (const possible of schema.getPossibleTypes(type)) {
        include(forType(possible));
      }
    } else if (isObjectType(type)) {
      // A key can be selected once on the interface for all its possible types.
      for (const iface of type.getInterfaces()) {
        include(own.get(iface.name));
        for (const sibling of schema.getPossibleTypes(iface)) {
          include(own.get(sibling.name), iface.getFields());
        }
      }
    }
    byType.set(type.name, merged);
    return merged;
  };

  return { hasArguments, names, aliasedNames, forType };
}

/**
 * Named return types of a field. The gateway schema hides `@inaccessible`
 * fields, so keys made of those are looked up in the subschemas.
 */
function fieldTypeNames(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  typeName: string,
  fieldName: string,
): Set<string> {
  const names = new Set<string>();
  const add = (type: GraphQLNamedType | undefined): void => {
    if (isObjectType(type) || isInterfaceType(type)) {
      const field = type.getFields()[fieldName];
      if (field != null) {
        names.add(getNamedType(field.type).name);
      }
    }
  };
  add(schema.getType(typeName));
  if (names.size === 0) {
    for (const typeMap of stitchingInfo.mergedTypes[typeName]?.typeMaps?.values() ?? []) {
      add(typeMap[typeName]);
    }
  }
  return names;
}
