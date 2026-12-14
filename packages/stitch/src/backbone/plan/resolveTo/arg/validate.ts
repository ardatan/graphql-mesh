import { getInterpolationKeys } from '@graphql-mesh/string-interpolation';
import type { ResolveToPlanConfig } from '../config.js';
import {
  isResolveToJsonSourceArgs,
  joinKeyFieldFromBatchSourceArgs,
  resolveToJsonSourceArgsUsesBatch,
  resolveToJsonSourceArgsUsesThis,
  validateResolveToJsonSourceArgsMix,
} from '../jsonSelection/index.js';
import { isPlainObject } from './flatten.js';
import {
  normalizeInterpolationAliasKey,
  normalizePrefixedBrackets,
  parseResolveToArgPath,
  RESOLVE_TO_INTERPOLATION_ROOTS,
  type ResolveToArgMap,
} from './path.js';

const ALLOWED_ROOTS_LABEL = 'root, args, context, env, info, request';

function validateInterpolationInString(
  expr: string,
  locationLabel: string,
  argField: string,
  fullPath: string,
  errors: string[],
): void {
  for (const key of getInterpolationKeys(expr)) {
    const normalized = normalizeInterpolationAliasKey(key);
    const root = normalized.split(/[.#|[\]]/, 1)[0] ?? '';
    if (!RESOLVE_TO_INTERPOLATION_ROOTS.has(root)) {
      errors.push(
        `@resolveTo on ${locationLabel} uses unsupported interpolation root "${root}" in ${argField}.${fullPath} (allowed roots: ${ALLOWED_ROOTS_LABEL})`,
      );
      continue;
    }
    if (root === 'root' && normalizePrefixedBrackets(key, 'root') == null) {
      errors.push(
        `@resolveTo on ${locationLabel} has malformed root bracket expression "{${key}}" in ${argField}.${fullPath}`,
      );
    } else if (root === 'args' && normalizePrefixedBrackets(key, 'args') == null) {
      errors.push(
        `@resolveTo on ${locationLabel} has malformed args bracket expression "{${key}}" in ${argField}.${fullPath}`,
      );
    }
  }
}

function validateArgValue(
  value: unknown,
  locationLabel: string,
  argField: string,
  fullPath: string,
  errors: string[],
): void {
  if (typeof value === 'string') {
    validateInterpolationInString(value, locationLabel, argField, fullPath, errors);
    return;
  }
  if (typeof value === 'boolean' || value === null) {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      errors.push(
        `@resolveTo on ${locationLabel} has non-finite numeric value in ${argField}.${fullPath}`,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      validateArgValue(value[i], locationLabel, argField, `${fullPath}[${i}]`, errors);
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      const nextPath = `${fullPath}.${k}`;
      if (parseResolveToArgPath(nextPath) == null) {
        errors.push(
          `@resolveTo on ${locationLabel} has invalid argument path "${nextPath}" in ${argField}`,
        );
        continue;
      }
      validateArgValue(v, locationLabel, argField, nextPath, errors);
    }
    return;
  }
  errors.push(
    `@resolveTo on ${locationLabel} has unsupported value type "${typeof value}" in ${argField}.${fullPath}`,
  );
}

function validateArgMap(
  argMap: ResolveToArgMap | undefined,
  locationLabel: string,
  argField: 'sourceArgs' | 'additionalArgs',
  errors: string[],
): void {
  if (!argMap) {
    return;
  }
  for (const [argName, value] of Object.entries(argMap)) {
    if (parseResolveToArgPath(argName) == null) {
      errors.push(
        `@resolveTo on ${locationLabel} has invalid argument path "${argName}" in ${argField}`,
      );
      continue;
    }
    validateArgValue(value, locationLabel, argField, argName, errors);
  }
}

/**
 * Validate a `@resolveTo` config shape for backbone Fetch / BatchFetch planning.
 * Returns human-readable diagnostic messages (empty array when valid).
 */
export function validateResolveToConfig(
  resolveTo: ResolveToPlanConfig,
  locationLabel: string,
): string[] {
  const errors: string[] = [];
  const hasKeyField = Boolean(resolveTo.keyField);
  const hasKeysArg = Boolean(resolveTo.keysArg);
  const hasValueKeyField = Boolean(resolveTo.valueKeyField);
  const sourceArgsJsonBatch =
    isResolveToJsonSourceArgs(resolveTo.sourceArgs) &&
    resolveToJsonSourceArgsUsesBatch(resolveTo.sourceArgs);
  const isLegacyBatch = hasKeysArg && hasKeyField;
  const isBatchNode = isLegacyBatch || sourceArgsJsonBatch;

  if (
    sourceArgsJsonBatch &&
    !hasKeyField &&
    isResolveToJsonSourceArgs(resolveTo.sourceArgs) &&
    !joinKeyFieldFromBatchSourceArgs(resolveTo.sourceArgs)
  ) {
    errors.push(
      `@resolveTo on ${locationLabel} uses $batch in sourceArgs without an unambiguous join key; set keyField, use $batch.<path>, or a single-field $batch { key }`,
    );
  }
  if (!sourceArgsJsonBatch) {
    if (hasKeyField && !hasKeysArg) {
      errors.push(
        `@resolveTo on ${locationLabel} specifies a batch join key without keysArg; batch @resolveTo requires keysArg`,
      );
    } else if (hasKeysArg && !hasKeyField) {
      errors.push(
        `@resolveTo on ${locationLabel} specifies keysArg without keyField; batch @resolveTo requires a join key`,
      );
    }
  }
  if (hasValueKeyField && !isBatchNode) {
    errors.push(
      `@resolveTo on ${locationLabel} specifies valueKeyField without a batch @resolveTo configuration`,
    );
  }

  if (resolveTo.keysArg && parseResolveToArgPath(resolveTo.keysArg) == null) {
    errors.push(`@resolveTo on ${locationLabel} has invalid keysArg path "${resolveTo.keysArg}"`);
  }

  if (isResolveToJsonSourceArgs(resolveTo.sourceArgs)) {
    validateResolveToJsonSourceArgsMix(resolveTo.sourceArgs, locationLabel, errors);
  } else {
    validateArgMap(resolveTo.sourceArgs, locationLabel, 'sourceArgs', errors);
  }
  if (isResolveToJsonSourceArgs(resolveTo.additionalArgs)) {
    if (resolveToJsonSourceArgsUsesBatch(resolveTo.additionalArgs)) {
      errors.push(
        `@resolveTo on ${locationLabel} uses $batch in additionalArgs; use sourceArgs for batch mapping`,
      );
    }
  } else {
    validateArgMap(resolveTo.additionalArgs, locationLabel, 'additionalArgs', errors);
  }
  if (resolveTo.resultSelection && resolveTo.result) {
    errors.push(
      `@resolveTo on ${locationLabel} sets both resultSelection and result; use one result mapping form`,
    );
  }
  if (
    isBatchNode &&
    resolveTo.resultSelection &&
    resolveToJsonSourceArgsUsesThis(resolveTo.resultSelection)
  ) {
    errors.push(
      `@resolveTo on ${locationLabel} uses $this in resultSelection on a batch node; $this is only available on non-batch Fetch nodes`,
    );
  }
  return errors;
}

/**
 * True when `sourceArgs` uses valid destination paths, serializable leaf values
 * (strings, finite numbers, booleans, null, arrays, nested objects), and
 * supported interpolation roots (`root`, `args`, `context`, `env`, `info`, `request`).
 */
export function sourceArgsSupportedByResolveToWrite(
  sourceArgs: ResolveToArgMap | undefined,
): boolean {
  const errors: string[] = [];
  validateArgMap(sourceArgs, 'field', 'sourceArgs', errors);
  return errors.length === 0;
}
