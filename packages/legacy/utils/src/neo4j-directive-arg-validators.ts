import { MESH_NEO4J_RELATION_DIRECTIONS } from './mesh-directive-specs.js';
import {
  checkOptionalNonEmptyString,
  checkOptionalString,
  isNonEmptyString,
  isPlainObject,
} from './validator-helpers.js';
import type { MeshDirectiveFailFn } from './validator-helpers.js';

export function validateNeo4jArgs(
  directive: string,
  rawArgs: unknown,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  if (rawArgs == null) {
    if (directive === 'alias' || directive === 'cypher' || directive === 'plural') {
      fail(`@${directive} args must be an object on ${coordinate}`, directive);
    }
    return;
  }
  if (!isPlainObject(rawArgs)) {
    fail(`@${directive} args must be an object on ${coordinate}`, directive);
    return;
  }
  checkOptionalString(rawArgs, directive, 'subgraph', coordinate, fail);
  switch (directive) {
    case 'node':
      if (rawArgs.labels != null) {
        if (!Array.isArray(rawArgs.labels) || rawArgs.labels.some(l => !isNonEmptyString(l))) {
          fail(`@node.labels must be an array of non-empty strings on ${coordinate}`, 'node');
        }
      }
      break;
    case 'relationship':
      checkOptionalNonEmptyString(rawArgs, 'relationship', 'type', coordinate, fail);
      checkOptionalNonEmptyString(rawArgs, 'relationship', 'properties', coordinate, fail);
      if (rawArgs.direction != null) {
        if (
          typeof rawArgs.direction !== 'string' ||
          !MESH_NEO4J_RELATION_DIRECTIONS.has(rawArgs.direction)
        ) {
          fail(
            `@relationship.direction "${String(rawArgs.direction)}" is invalid on ${coordinate} (expected IN or OUT)`,
            'relationship',
          );
        }
      }
      break;
    case 'alias':
      if (!isNonEmptyString(rawArgs.property)) {
        fail(
          `@alias.property is required and must be a non-empty string on ${coordinate}`,
          'alias',
        );
      }
      break;
    case 'cypher':
      if (!isNonEmptyString(rawArgs.statement)) {
        fail(
          `@cypher.statement is required and must be a non-empty string on ${coordinate}`,
          'cypher',
        );
      }
      if (!isNonEmptyString(rawArgs.columnName)) {
        fail(
          `@cypher.columnName is required and must be a non-empty string on ${coordinate}`,
          'cypher',
        );
      }
      break;
    case 'plural':
      if (!isNonEmptyString(rawArgs.value)) {
        fail(`@plural.value is required and must be a non-empty string on ${coordinate}`, 'plural');
      }
      break;
  }
}
