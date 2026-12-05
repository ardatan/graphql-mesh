import { MESH_THRIFT_MESSAGE_TYPES } from './mesh-directive-specs.js';
import { validateProtobufCompactMappingSyntax } from './protobuf-binder-syntax.js';
import {
  validateThriftCompactArgsSyntax,
  validateThriftCompactSelectionSyntax,
  validateThriftCompactThrowsSyntax,
} from './thrift-binder-syntax.js';
import {
  checkOptionalBoolean,
  checkOptionalString,
  isNonEmptyString,
  isPlainObject,
} from './validator-helpers.js';
import type { MeshDirectiveFailFn } from './validator-helpers.js';

export function validateThriftRpcArgs(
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

export function validateProtobufRpcArgs(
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
