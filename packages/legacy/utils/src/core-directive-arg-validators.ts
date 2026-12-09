import { normalizeResolveToArgs } from '@graphql-mesh/json-selection';
import { checkOptionalString, isNonEmptyString, isPlainObject } from './validator-helpers.js';
import type { MeshDirectiveFailFn } from './validator-helpers.js';

export function validateMeshSourceArgs(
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

export function validateHoistArgs(
  rawArgs: unknown,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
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

export function validateMergeArgs(
  rawArgs: unknown,
  coordinate: string,
  fail: MeshDirectiveFailFn,
): void {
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

export function validateResolveToSyntaxArgs(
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
    'subgraph',
    'coordinate',
    'sourceSelectionSet',
    'keyField',
    'keysArg',
    'valueKeyField',
    'pubsubTopic',
    'filterBy',
    'result',
    'resultSelection',
    'resultType',
  ]) {
    checkOptionalString(rawArgs, 'resolveTo', field, coordinate, fail);
  }
  for (const field of ['sourceArgs', 'additionalArgs', 'args']) {
    const val = rawArgs[field];
    if (val != null && !isPlainObject(val) && typeof val !== 'string') {
      fail(
        `@resolveTo.${field} must be a JSONSelection string or object on ${coordinate}`,
        'resolveTo',
      );
    }
  }
  for (const msg of normalizeResolveToArgs(rawArgs, coordinate).errors) {
    fail(msg, 'resolveTo');
  }
}

export function validatePubSubArgs(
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
  checkOptionalString(rawArgs, directive, 'selection', coordinate, fail);
  if (directive === 'pubsubOperation') {
    checkOptionalString(rawArgs, directive, 'filterBy', coordinate, fail);
    checkOptionalString(rawArgs, directive, 'result', coordinate, fail);
  }
}
