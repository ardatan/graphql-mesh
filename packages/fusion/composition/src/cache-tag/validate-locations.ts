import type { ConstDirectiveNode, DocumentNode, GraphQLError } from 'graphql';
import { Kind } from 'graphql';
import { cacheTagError } from './format.js';

export function reportDisallowedCacheTagLocations(
  subgraphName: string,
  doc: DocumentNode,
  cacheTagLocalNames: Set<string>,
  errors: GraphQLError[],
): void {
  const reportInvalidLocation = (
    locationLabel: string,
    directives?: readonly ConstDirectiveNode[],
  ) => {
    for (const dir of directives || []) {
      if (cacheTagLocalNames.has(dir.name.value)) {
        errors.push(
          cacheTagError(
            subgraphName,
            `@cacheTag on ${locationLabel} is not allowed; @cacheTag is only valid on root query fields and resolvable entity object types`,
          ),
        );
      }
    }
  };

  for (const def of doc.definitions) {
    switch (def.kind) {
      case Kind.OBJECT_TYPE_DEFINITION:
      case Kind.OBJECT_TYPE_EXTENSION:
        for (const field of def.fields || []) {
          for (const arg of field.arguments || []) {
            reportInvalidLocation(
              `argument "${def.name.value}.${field.name.value}(${arg.name.value}:)"`,
              arg.directives,
            );
          }
        }
        break;
      case Kind.INTERFACE_TYPE_DEFINITION:
      case Kind.INTERFACE_TYPE_EXTENSION:
        reportInvalidLocation(`interface "${def.name.value}"`, def.directives);
        for (const field of def.fields || []) {
          reportInvalidLocation(
            `interface field "${def.name.value}.${field.name.value}"`,
            field.directives,
          );
          for (const arg of field.arguments || []) {
            reportInvalidLocation(
              `argument "${def.name.value}.${field.name.value}(${arg.name.value}:)"`,
              arg.directives,
            );
          }
        }
        break;
      case Kind.UNION_TYPE_DEFINITION:
      case Kind.UNION_TYPE_EXTENSION:
        reportInvalidLocation(`union "${def.name.value}"`, def.directives);
        break;
      case Kind.ENUM_TYPE_DEFINITION:
      case Kind.ENUM_TYPE_EXTENSION:
        reportInvalidLocation(`enum "${def.name.value}"`, def.directives);
        for (const val of def.values || []) {
          reportInvalidLocation(`enum value "${def.name.value}.${val.name.value}"`, val.directives);
        }
        break;
      case Kind.SCALAR_TYPE_DEFINITION:
      case Kind.SCALAR_TYPE_EXTENSION:
        reportInvalidLocation(`scalar "${def.name.value}"`, def.directives);
        break;
      case Kind.INPUT_OBJECT_TYPE_DEFINITION:
      case Kind.INPUT_OBJECT_TYPE_EXTENSION:
        reportInvalidLocation(`input object "${def.name.value}"`, def.directives);
        for (const field of def.fields || []) {
          reportInvalidLocation(
            `input field "${def.name.value}.${field.name.value}"`,
            field.directives,
          );
        }
        break;
      case Kind.DIRECTIVE_DEFINITION:
        for (const arg of def.arguments || []) {
          reportInvalidLocation(
            `directive argument "@${def.name.value}(${arg.name.value}:)"`,
            arg.directives,
          );
        }
        break;
      case Kind.SCHEMA_DEFINITION:
      case Kind.SCHEMA_EXTENSION:
        reportInvalidLocation('schema', def.directives);
        break;
    }
  }
}
