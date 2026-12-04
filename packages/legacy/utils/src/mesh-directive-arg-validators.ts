import {
  validateMongoMappingSyntax,
  validateProtobufCompactMappingSyntax,
  validateSqlMappingSyntax,
  validateSqlThroughSyntax,
  validateThriftCompactArgsSyntax,
  validateThriftCompactSelectionSyntax,
  validateThriftCompactThrowsSyntax,
} from './mesh-binder-syntax.js';
import {
  isMeshStitchingSourceArgs,
  MESH_DIRECTIVE_ALLOWED_LOCATIONS,
  MESH_MONGO_DIRECTIVE_NAMES,
  MESH_NEO4J_ALLOWED_LOCATIONS,
  MESH_NEO4J_DIRECTIVE_NAMES,
  MESH_NEO4J_RELATION_DIRECTIONS,
  MESH_SQL_KINDS,
  MESH_THRIFT_MESSAGE_TYPES,
  type MeshDirectiveLocation,
} from './mesh-directive-specs.js';

export type MeshDirectiveFailFn = (message: string, directive?: string) => void;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function checkOptionalString(
  args: Record<string, unknown>,
  directive: string,
  field: string,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  const val = args[field];
  if (val != null && typeof val !== 'string') {
    fail(`@${directive}.${field} must be a string on ${coordinate}`, directive);
  }
}

function checkOptionalNonEmptyString(
  args: Record<string, unknown>,
  directive: string,
  field: string,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  const val = args[field];
  if (val == null) return;
  if (!isNonEmptyString(val)) {
    fail(`@${directive}.${field} must be a non-empty string on ${coordinate}`, directive);
  }
}

function checkOptionalBoolean(
  args: Record<string, unknown>,
  directive: string,
  field: string,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  const val = args[field];
  if (val != null && typeof val !== 'boolean') {
    fail(`@${directive}.${field} must be a boolean on ${coordinate}`, directive);
  }
}

function formatAllowedLocations(allowed: ReadonlySet<MeshDirectiveLocation>): string {
  return [...allowed].join(' | ');
}

/** Validate that a known Mesh directive is placed on a permitted GraphQL location. */
export function validateMeshDirectiveLocation(
  directiveName: string,
  location: MeshDirectiveLocation,
  coordinate: string,
  directiveArgs: unknown,
  isNeo4jSubgraph: boolean,
  fail: MeshDirectiveFailFn,
): void {
  // Connectors SCHEMA `@source(http:)` is not Mesh stitching `@source`.
  if (directiveName === 'source' && !isMeshStitchingSourceArgs(directiveArgs)) {
    return;
  }
  const allowed =
    MESH_DIRECTIVE_ALLOWED_LOCATIONS.get(directiveName) ??
    (isNeo4jSubgraph ? MESH_NEO4J_ALLOWED_LOCATIONS.get(directiveName) : undefined);
  if (!allowed || allowed.has(location)) {
    return;
  }
  if (directiveName === 'transport') {
    fail(`@transport is SCHEMA-only; found on ${coordinate}`, 'transport');
    return;
  }
  fail(
    `@${directiveName} is only allowed on ${formatAllowedLocations(allowed)}; found on ${coordinate} (${location})`,
    directiveName,
  );
}

/** Validate syntax and required/typed arguments for a single Mesh directive application. */
export function validateMeshDirectiveArgs(
  directiveName: string,
  rawArgs: unknown,
  coordinate: string,
  isNeo4jSubgraph: boolean,
  fail: MeshDirectiveFailFn,
): void {
  if (directiveName === 'source') {
    if (!isMeshStitchingSourceArgs(rawArgs)) {
      return;
    }
    validateMeshSourceArgs('source', rawArgs, coordinate, fail);
    return;
  }
  if (directiveName === 'meshSource') {
    validateMeshSourceArgs('meshSource', rawArgs, coordinate, fail);
    return;
  }
  if (directiveName === 'hoist') {
    validateHoistArgs(rawArgs, coordinate, fail);
    return;
  }
  if (directiveName === 'merge') {
    validateMergeArgs(rawArgs, coordinate, fail);
    return;
  }
  if (directiveName === 'resolveTo') {
    validateResolveToSyntaxArgs(rawArgs, coordinate, fail);
    return;
  }
  if (directiveName === 'pubsubOperation' || directiveName === 'pubsubPublish') {
    validatePubSubArgs(directiveName, rawArgs, coordinate, fail);
    return;
  }
  if (directiveName === 'sql') {
    validateSqlArgs(rawArgs, coordinate, fail);
    return;
  }
  if (directiveName === 'thrift__rpc') {
    validateThriftRpcArgs(rawArgs, coordinate, fail);
    return;
  }
  if (directiveName === 'protobuf__rpc') {
    validateProtobufRpcArgs(rawArgs, coordinate, fail);
    return;
  }
  if (MESH_MONGO_DIRECTIVE_NAMES.has(directiveName)) {
    validateMongoArgs(directiveName, rawArgs, coordinate, fail);
    return;
  }
  if (isNeo4jSubgraph && MESH_NEO4J_DIRECTIVE_NAMES.has(directiveName)) {
    validateNeo4jArgs(directiveName, rawArgs, coordinate, fail);
  }
}

function validateMeshSourceArgs(
  directive: 'source' | 'meshSource',
  rawArgs: unknown,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  if (!isPlainObject(rawArgs)) {
    fail(`@${directive} args must be an object on ${coordinate}`, directive);
    return;
  }
  if (!isNonEmptyString(rawArgs.name)) {
    fail(
      `@${directive}.name is required and must be a non-empty string on ${coordinate}`,
      directive,
    );
  }
  if (!isNonEmptyString(rawArgs.subgraph)) {
    fail(
      `@${directive}.subgraph is required and must be a non-empty string on ${coordinate}`,
      directive,
    );
  }
  checkOptionalString(rawArgs, directive, 'type', coordinate, fail);
}

function validateHoistArgs(rawArgs: unknown, coordinate: string, fail: MeshDirectiveFailFn): void {
  if (rawArgs == null) return;
  if (!isPlainObject(rawArgs)) {
    fail(`@hoist args must be an object on ${coordinate}`, 'hoist');
    return;
  }
  checkOptionalString(rawArgs, 'hoist', 'subgraph', coordinate, fail);
  if (rawArgs.pathConfig == null) return;
  if (!Array.isArray(rawArgs.pathConfig)) {
    fail(`@hoist.pathConfig must be an array on ${coordinate}`, 'hoist');
    return;
  }
  if (rawArgs.pathConfig.length === 0) {
    fail(`@hoist.pathConfig must not be empty on ${coordinate}`, 'hoist');
    return;
  }
  for (let idx = 0; idx < rawArgs.pathConfig.length; idx++) {
    const step = rawArgs.pathConfig[idx];
    if (typeof step === 'string') {
      if (!step.trim()) {
        fail(`@hoist.pathConfig[${idx}] must be a non-empty string on ${coordinate}`, 'hoist');
      }
      continue;
    }
    if (isPlainObject(step) && isNonEmptyString(step.fieldName)) {
      if (
        step.filterArgs != null &&
        (!Array.isArray(step.filterArgs) ||
          step.filterArgs.some(a => typeof a !== 'string' || !a.trim()))
      ) {
        fail(
          `@hoist.pathConfig[${idx}].filterArgs must be an array of non-empty strings on ${coordinate}`,
          'hoist',
        );
      }
      continue;
    }
    fail(
      `@hoist.pathConfig[${idx}] must be a non-empty string or { fieldName: string } on ${coordinate}`,
      'hoist',
    );
  }
}

function validateMergeArgs(rawArgs: unknown, coordinate: string, fail: MeshDirectiveFailFn): void {
  if (rawArgs == null) return;
  if (!isPlainObject(rawArgs)) {
    fail(`@merge args must be an object on ${coordinate}`, 'merge');
    return;
  }
  checkOptionalString(rawArgs, 'merge', 'subgraph', coordinate, fail);
  checkOptionalString(rawArgs, 'merge', 'keyField', coordinate, fail);
  checkOptionalString(rawArgs, 'merge', 'keyArg', coordinate, fail);
  checkOptionalString(rawArgs, 'merge', 'argsExpr', coordinate, fail);
  checkOptionalString(rawArgs, 'merge', 'additionalArgs', coordinate, fail);
  if (rawArgs.key != null) {
    if (!Array.isArray(rawArgs.key) || rawArgs.key.some(k => !isNonEmptyString(k))) {
      fail(`@merge.key must be an array of non-empty strings on ${coordinate}`, 'merge');
    }
  }
}

function validateResolveToSyntaxArgs(
  rawArgs: unknown,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  if (rawArgs == null) return;
  if (!isPlainObject(rawArgs)) {
    fail(`@resolveTo args must be an object on ${coordinate}`, 'resolveTo');
    return;
  }
  for (const field of [
    'requiredSelectionSet',
    'sourceName',
    'sourceTypeName',
    'sourceFieldName',
    'sourceSelectionSet',
    'keyField',
    'keysArg',
    'valueKeyField',
    'pubsubTopic',
    'filterBy',
    'result',
    'resultType',
  ]) {
    checkOptionalString(rawArgs, 'resolveTo', field, coordinate, fail);
  }
  for (const field of ['sourceArgs', 'additionalArgs']) {
    const val = rawArgs[field];
    if (val != null && !isPlainObject(val)) {
      fail(`@resolveTo.${field} must be an object on ${coordinate}`, 'resolveTo');
    }
  }
}

function validatePubSubArgs(
  directive: 'pubsubOperation' | 'pubsubPublish',
  rawArgs: unknown,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  if (!isPlainObject(rawArgs)) {
    fail(`@${directive} args must be an object on ${coordinate}`, directive);
    return;
  }
  if (!isNonEmptyString(rawArgs.pubsubTopic)) {
    fail(
      `@${directive}.pubsubTopic is required and must be a non-empty string on ${coordinate}`,
      directive,
    );
  }
  checkOptionalString(rawArgs, directive, 'subgraph', coordinate, fail);
  if (directive === 'pubsubOperation') {
    checkOptionalString(rawArgs, directive, 'filterBy', coordinate, fail);
    checkOptionalString(rawArgs, directive, 'result', coordinate, fail);
  }
}

function validateSqlArgs(rawArgs: unknown, coordinate: string, fail: MeshDirectiveFailFn): void {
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

function validateThriftRpcArgs(
  rawArgs: unknown,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  if (!isPlainObject(rawArgs)) {
    fail(`@thrift__rpc args must be an object on ${coordinate}`, 'thrift__rpc');
    return;
  }
  if (!isNonEmptyString(rawArgs.function)) {
    fail(
      `@thrift__rpc.function is required and must be a non-empty string on ${coordinate}`,
      'thrift__rpc',
    );
  }
  if (!isNonEmptyString(rawArgs.selection)) {
    fail(
      `@thrift__rpc.selection is required and must be a non-empty string on ${coordinate}`,
      'thrift__rpc',
    );
  }
  for (const field of ['subgraph', 'service', 'args', 'throws']) {
    checkOptionalString(rawArgs, 'thrift__rpc', field, coordinate, fail);
  }
  if (rawArgs.messageType != null) {
    if (
      typeof rawArgs.messageType !== 'string' ||
      !MESH_THRIFT_MESSAGE_TYPES.has(rawArgs.messageType)
    ) {
      fail(
        `@thrift__rpc.messageType "${String(rawArgs.messageType)}" is invalid on ${coordinate} (expected CALL or ONEWAY)`,
        'thrift__rpc',
      );
    }
  }
  checkOptionalBoolean(rawArgs, 'thrift__rpc', 'entity', coordinate, fail);
  if (typeof rawArgs.args === 'string' && rawArgs.args.trim()) {
    const err = validateThriftCompactArgsSyntax(rawArgs.args);
    if (err) {
      fail(`@thrift__rpc.args has invalid compact syntax on ${coordinate}: ${err}`, 'thrift__rpc');
    }
  }
  if (typeof rawArgs.selection === 'string' && rawArgs.selection.trim()) {
    const err = validateThriftCompactSelectionSyntax(rawArgs.selection);
    if (err) {
      fail(
        `@thrift__rpc.selection has invalid compact syntax on ${coordinate}: ${err}`,
        'thrift__rpc',
      );
    }
  }
  if (typeof rawArgs.throws === 'string' && rawArgs.throws.trim()) {
    const err = validateThriftCompactThrowsSyntax(rawArgs.throws);
    if (err) {
      fail(
        `@thrift__rpc.throws has invalid compact syntax on ${coordinate}: ${err}`,
        'thrift__rpc',
      );
    }
  }
}

function validateProtobufRpcArgs(
  rawArgs: unknown,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
  if (!isPlainObject(rawArgs)) {
    fail(`@protobuf__rpc args must be an object on ${coordinate}`, 'protobuf__rpc');
    return;
  }
  if (!isNonEmptyString(rawArgs.method)) {
    fail(
      `@protobuf__rpc.method is required and must be a non-empty string on ${coordinate}`,
      'protobuf__rpc',
    );
  }
  if (rawArgs.selection == null) {
    fail(`@protobuf__rpc.selection is required on ${coordinate}`, 'protobuf__rpc');
  } else if (typeof rawArgs.selection !== 'string') {
    fail(`@protobuf__rpc.selection must be a string on ${coordinate}`, 'protobuf__rpc');
  }
  for (const field of ['subgraph', 'service', 'args']) {
    checkOptionalString(rawArgs, 'protobuf__rpc', field, coordinate, fail);
  }
  checkOptionalBoolean(rawArgs, 'protobuf__rpc', 'stream', coordinate, fail);
  checkOptionalBoolean(rawArgs, 'protobuf__rpc', 'entity', coordinate, fail);
  if (typeof rawArgs.args === 'string' && rawArgs.args.trim()) {
    const err = validateProtobufCompactMappingSyntax(rawArgs.args);
    if (err) {
      fail(
        `@protobuf__rpc.args has invalid compact syntax on ${coordinate}: ${err}`,
        'protobuf__rpc',
      );
    }
  }
  if (typeof rawArgs.selection === 'string' && rawArgs.selection.trim()) {
    const err = validateProtobufCompactMappingSyntax(rawArgs.selection);
    if (err) {
      fail(
        `@protobuf__rpc.selection has invalid compact syntax on ${coordinate}: ${err}`,
        'protobuf__rpc',
      );
    }
  }
}

function validateMongoArgs(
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

function validateNeo4jArgs(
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
