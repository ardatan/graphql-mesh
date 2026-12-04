import {
  buildASTSchema,
  GraphQLError,
  isInterfaceType,
  isObjectType,
  Kind,
  visit,
  type DefinitionNode,
  type DocumentNode,
  type GraphQLSchema,
} from 'graphql';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import { validateFederationLookupDirectives } from '../validate-federation-lookup.js';

const FEDERATION_LOOKUP_DIRECTIVE_NAMES = new Set(['lookup', 'is', 'internal']);

export function withCompositionErrorCode(error: GraphQLError, code: string): GraphQLError {
  if (typeof error.extensions?.code === 'string') {
    return error;
  }
  return new GraphQLError(error.message, {
    nodes: error.nodes,
    extensions: {
      ...error.extensions,
      code,
    },
  });
}

export function validateFederationLookupOnDocument(
  doc: DocumentNode,
  errors: GraphQLError[],
): void {
  if (!documentHasFederationLookupDirectiveApplications(doc)) {
    return;
  }
  const normalizedDoc = promoteOrphanTypeExtensions(doc);
  let schema: GraphQLSchema;
  try {
    schema = buildASTSchema(normalizedDoc, {
      assumeValidSDL: true,
      assumeValid: true,
    });
  } catch {
    // Let federation composition report invalid GraphQL SDL errors natively.
    return;
  }
  for (const error of validateFederationLookupDirectives(schema)) {
    errors.push(withCompositionErrorCode(error, 'INVALID_FEDERATION_LOOKUP'));
  }
}

/** True when the schema defines or applies Federation Spec draft lookup directives. */
export function schemaHasFederationLookupDirectives(schema: GraphQLSchema): boolean {
  if (
    schema.getDirective('lookup') ||
    schema.getDirective('is') ||
    schema.getDirective('internal')
  ) {
    return true;
  }
  for (const type of Object.values(schema.getTypeMap())) {
    if ((!isObjectType(type) && !isInterfaceType(type)) || type.name.startsWith('__')) {
      continue;
    }
    const typeDirs = getDirectiveExtensions(type, schema);
    if (typeDirs?.internal?.length) {
      return true;
    }
    for (const field of Object.values(type.getFields())) {
      const fieldDirs = getDirectiveExtensions(field, schema);
      if (fieldDirs?.lookup?.length || fieldDirs?.internal?.length) {
        return true;
      }
      for (const arg of field.args) {
        if (getDirectiveExtensions(arg, schema)?.is?.length) {
          return true;
        }
      }
    }
  }
  return false;
}

function documentHasFederationLookupDirectiveApplications(doc: DocumentNode): boolean {
  let found = false;
  visit(doc, {
    Directive(node) {
      if (FEDERATION_LOOKUP_DIRECTIVE_NAMES.has(node.name.value)) {
        found = true;
      }
    },
  });
  return found;
}

/**
 * Promote orphan `extend type` / `extend interface` blocks (common in Federation
 * subgraphs such as `extend type Query`) into definitions so `buildASTSchema`
 * includes them when validating `@lookup` / `@is` / `@internal`.
 */
function promoteOrphanTypeExtensions(doc: DocumentNode): DocumentNode {
  const definedNames = new Set<string>();
  for (const def of doc.definitions) {
    if (
      def.kind === Kind.OBJECT_TYPE_DEFINITION ||
      def.kind === Kind.INTERFACE_TYPE_DEFINITION ||
      def.kind === Kind.UNION_TYPE_DEFINITION ||
      def.kind === Kind.ENUM_TYPE_DEFINITION ||
      def.kind === Kind.SCALAR_TYPE_DEFINITION ||
      def.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION
    ) {
      definedNames.add(def.name.value);
    }
  }

  let changed = false;
  const promoted = new Set<string>();
  const definitions: DefinitionNode[] = doc.definitions.map(def => {
    if (
      def.kind === Kind.OBJECT_TYPE_EXTENSION &&
      !definedNames.has(def.name.value) &&
      !promoted.has(def.name.value)
    ) {
      promoted.add(def.name.value);
      changed = true;
      return {
        ...def,
        kind: Kind.OBJECT_TYPE_DEFINITION,
      };
    }
    if (
      def.kind === Kind.INTERFACE_TYPE_EXTENSION &&
      !definedNames.has(def.name.value) &&
      !promoted.has(def.name.value)
    ) {
      promoted.add(def.name.value);
      changed = true;
      return {
        ...def,
        kind: Kind.INTERFACE_TYPE_DEFINITION,
      };
    }
    return def;
  });

  return changed ? { kind: Kind.DOCUMENT, definitions } : doc;
}
