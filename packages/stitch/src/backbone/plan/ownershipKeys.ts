import type { OperationDefinitionNode } from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { allKnownSubschemas, rootTypeOf } from './ownership.js';

export function findOwningSubschemasForRootField(
  stitchingInfo: StitchingInfo,
  operation: OperationDefinitionNode['operation'],
  fieldName: string,
): Subschema[] {
  const transformedOwners: Subschema[] = [];
  const rawOnlyOwners: Subschema[] = [];
  const consider = (subschema: Subschema) => {
    const transformedRoot = rootTypeOf(subschema.transformedSchema, operation);
    if (transformedRoot?.getFields()[fieldName] != null) {
      transformedOwners.push(subschema);
      return;
    }
    // Fall back to raw when transforms drop a still-executable root field
    // (e.g. @interfaceObject).
    const rawRoot = rootTypeOf(subschema.schema, operation);
    if (rawRoot?.getFields()[fieldName] != null) {
      rawOnlyOwners.push(subschema);
    }
  };
  for (const subschema of stitchingInfo.subschemaMap.values()) {
    consider(subschema);
  }
  if (transformedOwners.length) {
    return transformedOwners;
  }
  // Entry-point splits may live only on mergedTypes - scan those next.
  const seen = new Set(stitchingInfo.subschemaMap.values());
  for (const subschema of allKnownSubschemas(stitchingInfo)) {
    if (seen.has(subschema)) {
      continue;
    }
    const transformedRoot = rootTypeOf(subschema.transformedSchema, operation);
    if (transformedRoot?.getFields()[fieldName] != null) {
      transformedOwners.push(subschema);
    }
  }
  if (transformedOwners.length) {
    return transformedOwners;
  }
  return rawOnlyOwners;
}
