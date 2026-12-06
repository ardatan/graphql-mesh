import {
  buildSchema,
  isEnumType,
  isInterfaceType,
  isObjectType,
  type GraphQLError,
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLSchema,
} from 'graphql';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import type { ServiceDefinition } from '@theguild/federation-composition';
import { validateFederationLookupDirectives } from '../validate-federation-lookup.js';
import {
  schemaHasFederationLookupDirectives,
  withCompositionErrorCode,
} from './federation-lookup-document.js';
import { collectMergeLike, validateMergeDirectives } from './merge.js';
import { collectResolveToLike, validateResolveToDirectives } from './resolve-to.js';

function supergraphDefinesTypeName(sdl: string, name: string): boolean {
  return new RegExp(`\\b(?:type|scalar|input|enum|interface|union)\\s+${name}\\b`).test(sdl);
}

function supergraphReferencesTypeName(sdl: string, name: string): boolean {
  return new RegExp(`\\b${name}\\b`).test(sdl);
}

/** Ensures Mesh `@resolveTo` companion scalars exist when the SG references them. */
export function ensureMeshDirectiveCompanionScalars(supergraphSdl: string): string {
  let prefix = '';
  if (
    supergraphReferencesTypeName(supergraphSdl, 'JSONSelection') &&
    !supergraphDefinesTypeName(supergraphSdl, 'JSONSelection')
  ) {
    prefix += 'scalar JSONSelection\n';
  }
  if (
    supergraphReferencesTypeName(supergraphSdl, 'ResolveToSourceArgs') &&
    !supergraphDefinesTypeName(supergraphSdl, 'ResolveToSourceArgs')
  ) {
    prefix += 'scalar ResolveToSourceArgs\n';
  }
  return prefix ? `${prefix}${supergraphSdl}` : supergraphSdl;
}

/**
 * Compose-time DX checks so bad `@merge` / `@resolveTo` fail before Gateway
 * runtime. Understands both native Mesh apps and finalized
 * `@join__directive(name: "merge")` (graphs: owns subgraph).
 */
export function validateSupergraphSdl(
  supergraphSdl: string,
  subgraphs: ServiceDefinition[],
): GraphQLError[] {
  const schema = buildSchema(ensureMeshDirectiveCompanionScalars(supergraphSdl), {
    assumeValid: true,
    assumeValidSDL: true,
    noLocation: true,
  });
  const graphEnumToName = readJoinGraphEnumToName(schema);
  const errors: GraphQLError[] = [];
  // Federation Spec draft `@lookup` / `@is` / `@internal` when still native on the SG.
  // Join-rewritten apps are validated earlier on annotated subgraphs during compose.
  // Gate on the parsed schema (not raw SDL) so whitespace variants like `@ is` still run.
  if (schemaHasFederationLookupDirectives(schema)) {
    for (const error of validateFederationLookupDirectives(schema)) {
      errors.push(withCompositionErrorCode(error, 'INVALID_FEDERATION_LOOKUP'));
    }
  }
  const typeMap = schema.getTypeMap();
  for (const typeName in typeMap) {
    const type = typeMap[typeName];
    if (!type || typeName.startsWith('__')) {
      continue;
    }

    const typeDirectives = getDirectiveExtensions(type, schema);
    validateMergeDirectives({
      errors,
      locationLabel: `type ${typeName}`,
      mergeDirectives: collectMergeLike(typeDirectives),
      subgraphs,
      graphEnumToName,
      astNode: type.astNode,
    });
    validateResolveToDirectives({
      errors,
      locationLabel: `type ${typeName}`,
      resolveToDirectives: collectResolveToLike(typeDirectives),
      subgraphs,
      astNode: type.astNode,
    });

    if (!isObjectType(type) && !isInterfaceType(type)) {
      continue;
    }

    const fields = (type as GraphQLObjectType | GraphQLInterfaceType).getFields();
    for (const fieldName in fields) {
      const field = fields[fieldName] as GraphQLField<unknown, unknown>;
      const fieldDirectives = getDirectiveExtensions(field, schema);
      validateMergeDirectives({
        errors,
        locationLabel: `field ${typeName}.${fieldName}`,
        mergeDirectives: collectMergeLike(fieldDirectives),
        subgraphs,
        graphEnumToName,
        astNode: field.astNode,
        field,
      });
      validateResolveToDirectives({
        errors,
        locationLabel: `field ${typeName}.${fieldName}`,
        resolveToDirectives: collectResolveToLike(fieldDirectives),
        subgraphs,
        astNode: field.astNode,
      });
    }
  }

  return errors;
}

function readJoinGraphEnumToName(schema: GraphQLSchema): Map<string, string> {
  const map = new Map<string, string>();
  const joinGraph = schema.getType('join__Graph');
  if (!isEnumType(joinGraph)) {
    return map;
  }
  for (const value of joinGraph.getValues()) {
    const dirs = getDirectiveExtensions(value, schema);
    const joinGraphDir = dirs?.join__graph?.[0] as { name?: string } | undefined;
    if (joinGraphDir?.name) {
      map.set(value.name, joinGraphDir.name);
    }
  }
  return map;
}
