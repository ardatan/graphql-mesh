import {
  validateHoistArgs,
  validateMergeArgs,
  validateMeshSourceArgs,
  validatePubSubArgs,
  validateResolveToSyntaxArgs,
} from './core-directive-arg-validators.js';
import {
  isMeshStitchingSourceArgs,
  MESH_MONGO_DIRECTIVE_NAMES,
  MESH_NEO4J_DIRECTIVE_NAMES,
} from './mesh-directive-specs.js';
import { validateNeo4jArgs } from './neo4j-directive-arg-validators.js';
import { validateMongoArgs, validateSqlArgs } from './protocol-directive-arg-validators.js';
import { validateProtobufRpcArgs, validateThriftRpcArgs } from './rpc-directive-arg-validators.js';
import type { MeshDirectiveFailFn } from './validator-helpers.js';

/** Validate syntax and required/typed arguments for a single Mesh directive application. */
export function validateMeshDirectiveArgs(
  directiveName: string,
  rawArgs: unknown,
  coordinate: string,
  isNeo4jSubgraph: boolean,
  fail: MeshDirectiveFailFn,
  meshOwnsSource = false,
): void {
  if (directiveName === 'source') {
    if (!isMeshStitchingSourceArgs(rawArgs, meshOwnsSource)) {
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

export type { MeshDirectiveFailFn } from './validator-helpers.js';
export { validateMeshDirectiveLocation } from './mesh-directive-locations.js';
