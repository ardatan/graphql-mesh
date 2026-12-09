import {
  isAbstractType,
  isInterfaceType,
  isUnionType,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type GraphQLUnionType,
  type OperationDefinitionNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';

/** True when `owner` exposes the interface but not its concrete implementers. */
export function isInterfaceObjectOwner(
  owner: Subschema,
  returnType: GraphQLInterfaceType | GraphQLUnionType,
  schema: GraphQLSchema,
): boolean {
  if (owner.transformedSchema.getType(returnType.name) == null) {
    return false;
  }
  if (!isInterfaceType(returnType) && !isUnionType(returnType)) {
    return false;
  }
  return schema
    .getPossibleTypes(returnType)
    .some(concrete => owner.transformedSchema.getType(concrete.name) == null);
}

/**
 * Prefer a target subgraph that defines at least one concrete implementer
 * (so entity resolution can replace interface-object __typename).
 */
export function findConcreteImplementerSubschema(
  mergedTypeInfo: NonNullable<StitchingInfo['mergedTypes'][string]>,
  source: Subschema,
  returnType: GraphQLInterfaceType | GraphQLUnionType,
  schema: GraphQLSchema,
): Subschema | undefined {
  const targets = mergedTypeInfo.targetSubschemas.get(source) ?? [];
  const possibles = schema.getPossibleTypes(returnType);
  return targets.find(t => possibles.some(c => t.transformedSchema.getType(c.name) != null));
}

export function rootTypeOf(schema: GraphQLSchema, operation: OperationDefinitionNode['operation']) {
  return operation === 'mutation'
    ? schema.getMutationType()
    : operation === 'subscription'
      ? schema.getSubscriptionType()
      : schema.getQueryType();
}

/**
 * Every Subschema known to stitching - `subschemaMap` holds the primary
 * entry; entry-point splits also appear on mergedTypes.
 */
export function allKnownSubschemas(stitchingInfo: StitchingInfo): Subschema[] {
  const seen = new Set<Subschema>();
  const out: Subschema[] = [];
  const add = (s: Subschema | undefined | null) => {
    if (s != null && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  };
  for (const s of stitchingInfo.subschemaMap.values()) {
    add(s);
  }
  for (const typeName in stitchingInfo.mergedTypes) {
    const merged = stitchingInfo.mergedTypes[typeName];
    if (!merged) {
      continue;
    }
    for (const s of merged.selectionSets.keys()) {
      add(s);
    }
    if (merged.entryPointSelectionSets) {
      for (const s of merged.entryPointSelectionSets.keys()) {
        add(s);
      }
    }
    for (const s of merged.resolvers.keys()) {
      add(s);
    }
    for (const targets of merged.targetSubschemas.values()) {
      for (const s of targets) {
        add(s);
      }
    }
    for (const fieldName in merged.uniqueFields) {
      add(merged.uniqueFields[fieldName]);
    }
    for (const fieldName in merged.nonUniqueFields) {
      for (const s of merged.nonUniqueFields[fieldName] ?? []) {
        add(s);
      }
    }
  }
  return out;
}

/**
 * Canonical root-field ownership (mergeDefinitions): prefer
 * `merge.Query.fields.field.canonical`, else `merge.Query.canonical`, else all
 * owners. Without this, Parallel Fetches to every owner let the last write win.
 */
export function preferCanonicalRootOwners(
  owners: Subschema[],
  rootTypeName: string,
  fieldName: string,
): Subschema[] {
  if (owners.length <= 1) {
    return owners;
  }
  const byField = owners.filter(
    owner => owner.merge?.[rootTypeName]?.fields?.[fieldName]?.canonical,
  );
  if (byField.length) {
    return byField;
  }
  const byType = owners.filter(owner => owner.merge?.[rootTypeName]?.canonical);
  if (byType.length) {
    return byType;
  }
  return owners;
}

export function fieldAvailableOnSubschema(
  subschema: Subschema,
  typeName: string,
  fieldName: string,
  providedFieldNames?: ReadonlySet<string>,
): boolean {
  if (fieldName === '__typename') {
    return true;
  }
  if (providedFieldNames?.has(fieldName)) {
    return true;
  }
  // Prefer transformedSchema; fall back to raw when the type is absent there.
  const transformed = subschema.transformedSchema.getType(typeName);
  if (transformed && 'getFields' in transformed) {
    return (transformed as GraphQLObjectType).getFields()[fieldName] != null;
  }
  const raw = subschema.schema.getType(typeName);
  if (raw && 'getFields' in raw) {
    return (raw as GraphQLObjectType).getFields()[fieldName] != null;
  }
  return false;
}

/** True when `typeName` (or a possible type) participates in type merging. */
export function isEntityBoundaryType(
  typeName: string,
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
): boolean {
  if (stitchingInfo.mergedTypes[typeName]) {
    return true;
  }
  const t = schema.getType(typeName);
  if (t && isAbstractType(t)) {
    return schema.getPossibleTypes(t).some(pt => !!stitchingInfo.mergedTypes[pt.name]);
  }
  return false;
}
