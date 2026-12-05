import { MESH_SQL_KINDS } from './mesh-directive-specs.js';
import { validateMongoMappingSyntax } from './mongo-binder-syntax.js';
import { validateSqlMappingSyntax, validateSqlThroughSyntax } from './sql-binder-syntax.js';
import {
  checkOptionalBoolean,
  checkOptionalString,
  isNonEmptyString,
  isPlainObject,
} from './validator-helpers.js';
import type { MeshDirectiveFailFn } from './validator-helpers.js';

export function validateSqlArgs(
  rawArgs: unknown,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  if (!isPlainObject(rawArgs)) {
    fail(`@sql args must be an object on ${coordinate}`, 'sql');
    return;
  }
  if (!isNonEmptyString(rawArgs.table)) {
    fail(`@sql.table is required and must be a non-empty string on ${coordinate}`, 'sql');
  }
  if (typeof rawArgs.kind !== 'string' || !MESH_SQL_KINDS.has(rawArgs.kind)) {
    const allowed = [...MESH_SQL_KINDS].join(', ');
    if (rawArgs.kind == null || rawArgs.kind === '') {
      fail(`@sql.kind is required on ${coordinate} (expected one of: ${allowed})`, 'sql');
    } else {
      fail(
        `@sql.kind "${String(rawArgs.kind)}" is invalid on ${coordinate} (expected one of: ${allowed})`,
        'sql',
      );
    }
  }
  for (const field of [
    'subgraph',
    'where',
    'orderBy',
    'limit',
    'offset',
    'first',
    'after',
    'set',
    'selection',
    'through',
  ]) {
    checkOptionalString(rawArgs, 'sql', field, coordinate, fail);
  }
  if (rawArgs.kind === 'UPDATE' && !isNonEmptyString(rawArgs.set)) {
    fail(`@sql(kind: UPDATE) requires a non-empty set argument on ${coordinate}`, 'sql');
  }
  for (const field of [
    'where',
    'set',
    'selection',
    'orderBy',
    'limit',
    'offset',
    'first',
    'after',
  ]) {
    const val = rawArgs[field];
    if (typeof val === 'string' && val.trim()) {
      const err = validateSqlMappingSyntax(val);
      if (err) {
        fail(`@sql.${field} has invalid SQL mapping syntax on ${coordinate}: ${err}`, 'sql');
      }
    }
  }
  if (typeof rawArgs.through === 'string' && rawArgs.through.trim()) {
    const err = validateSqlThroughSyntax(rawArgs.through);
    if (err) {
      fail(`@sql.through has invalid syntax on ${coordinate}: ${err}`, 'sql');
    }
  }
}

export function validateMongoArgs(
  directive: string,
  rawArgs: unknown,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  if (!isPlainObject(rawArgs)) {
    fail(`@${directive} args must be an object on ${coordinate}`, directive);
    return;
  }
  if (!isNonEmptyString(rawArgs.collection)) {
    fail(
      `@${directive}.collection is required and must be a non-empty string on ${coordinate}`,
      directive,
    );
  }
  for (const field of [
    'subgraph',
    'query',
    'sort',
    'limit',
    'skip',
    'first',
    'after',
    'page',
    'perPage',
    'pipeline',
    'set',
    'selection',
  ]) {
    checkOptionalString(rawArgs, directive, field, coordinate, fail);
  }
  if (directive === 'mongo__insertMany') {
    checkOptionalBoolean(rawArgs, directive, 'graphqlDocumentInputs', coordinate, fail);
  }
  for (const field of [
    'query',
    'set',
    'selection',
    'sort',
    'limit',
    'skip',
    'first',
    'after',
    'page',
    'perPage',
    'pipeline',
  ]) {
    const val = rawArgs[field];
    if (typeof val === 'string' && val.trim()) {
      const err = validateMongoMappingSyntax(val);
      if (err) {
        fail(
          `@${directive}.${field} has invalid Mongo mapping syntax on ${coordinate}: ${err}`,
          directive,
        );
      }
    }
  }
}
