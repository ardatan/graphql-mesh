import { GraphQLError, type ASTNode } from 'graphql';
import { getInterpolationKeys } from '@graphql-mesh/string-interpolation';
import {
  isPlainObject,
  isValidPrefixedBracketKey,
  parseResolveToArgPath,
} from './resolve-to-paths.js';
import type { ResolveToLike } from './resolve-to.js';

const RESOLVE_TO_INTERPOLATION_ROOTS = new Set(['root', 'args', 'context', 'env', 'info']);
const ALLOWED_ROOTS_LABEL = 'root, args, context, env, info';

function simpleKeyFieldFromBatchKeys(keys: string | undefined): string | undefined {
  if (keys == null || !keys.trim()) {
    return undefined;
  }
  const trimmed = keys.trim();
  if (/[\n{}]|->|\$\(/.test(trimmed)) {
    return undefined;
  }
  const m = trimmed.match(/^(?:\$this\.)?([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)$/);
  return m ? m[1] : undefined;
}

function expandBatchOnResolveTo(directive: ResolveToLike): ResolveToLike {
  const batch = directive.batch;
  if (!batch || typeof batch !== 'object') {
    return directive;
  }
  const out = { ...directive };
  if (typeof batch.arg === 'string' && batch.arg.length) {
    out.keysArg = out.keysArg ?? batch.arg;
  }
  if (typeof batch.value === 'string' && batch.value.length) {
    out.valueKeyField = out.valueKeyField ?? batch.value;
  }
  if (typeof batch.keys === 'string' && batch.keys.length) {
    const simple = simpleKeyFieldFromBatchKeys(batch.keys);
    if (simple) {
      out.keyField = out.keyField ?? simple;
    } else {
      out.keyKeysSelection = batch.keys;
    }
  }
  return out;
}

export function validateResolveToShape(
  resolveToDirective: ResolveToLike,
  locationLabel: string,
  errors: GraphQLError[],
  astNode?: ASTNode | null,
): void {
  const resolveTo = expandBatchOnResolveTo(resolveToDirective);
  const hasKeyField = Boolean(resolveTo.keyField);
  const hasKeyKeysSelection = Boolean(resolveTo.keyKeysSelection);
  const hasKeysArg = Boolean(resolveTo.keysArg);
  const hasValueKeyField = Boolean(resolveTo.valueKeyField);
  const hasJoinKey = hasKeyField || hasKeyKeysSelection;

  if (hasJoinKey && !hasKeysArg) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} specifies a batch join key without keysArg; batch @resolveTo requires keysArg`,
        {
          nodes: astNode || undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        },
      ),
    );
  } else if (hasKeysArg && !hasJoinKey) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} specifies keysArg without keyField or batch.keys; batch @resolveTo requires a join key`,
        {
          nodes: astNode || undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        },
      ),
    );
  } else if (hasValueKeyField && !hasKeysArg && !hasJoinKey) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} specifies valueKeyField without keyField and keysArg; valueKeyField requires a batch @resolveTo`,
        {
          nodes: astNode || undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        },
      ),
    );
  }

  if (resolveTo.keysArg && !parseResolveToArgPath(resolveTo.keysArg)) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} has invalid keysArg path "${resolveTo.keysArg}"`,
        {
          nodes: astNode || undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        },
      ),
    );
  }

  validateResolveToArgMap(resolveTo.sourceArgs, locationLabel, 'sourceArgs', errors, astNode);
  validateResolveToArgMap(
    resolveTo.additionalArgs,
    locationLabel,
    'additionalArgs',
    errors,
    astNode,
  );
  if (resolveTo.sourceArgsSelection && resolveTo.sourceArgs != null) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} sets both sourceArgsSelection and sourceArgs`,
        { nodes: astNode || undefined, extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' } },
      ),
    );
  }
  if (resolveTo.additionalArgsSelection && resolveTo.additionalArgs != null) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} sets both additionalArgsSelection and additionalArgs`,
        { nodes: astNode || undefined, extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' } },
      ),
    );
  }
  if (resolveTo.resultSelection && resolveTo.result) {
    errors.push(
      new GraphQLError(`@resolveTo on ${locationLabel} sets both resultSelection and result`, {
        nodes: astNode || undefined,
        extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
      }),
    );
  }
}

function validateResolveToArgMap(
  argMap: unknown,
  locationLabel: string,
  argField: 'sourceArgs' | 'additionalArgs',
  errors: GraphQLError[],
  astNode?: ASTNode | null,
): void {
  if (argMap == null) {
    return;
  }
  if (!isPlainObject(argMap)) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} has ${argField} that is not a plain object`,
        {
          nodes: astNode || undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        },
      ),
    );
    return;
  }
  for (const [argName, value] of Object.entries(argMap)) {
    if (!parseResolveToArgPath(argName)) {
      errors.push(
        new GraphQLError(
          `@resolveTo on ${locationLabel} has invalid argument path "${argName}" in ${argField}`,
          {
            nodes: astNode || undefined,
            extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
          },
        ),
      );
      continue;
    }
    validateResolveToArgValue(value, locationLabel, argField, argName, errors, astNode);
  }
}

function validateResolveToArgValue(
  value: unknown,
  locationLabel: string,
  argField: string,
  fullPath: string,
  errors: GraphQLError[],
  astNode?: ASTNode | null,
): void {
  if (typeof value === 'string') {
    for (const key of getInterpolationKeys(value)) {
      // Accept Connectors-style `$` aliases: `$args`/`$env`/`$context` drop `$`;
      // `$this` maps onto Mesh `root` (parent object).
      const normalizedKey = /^\$this(?:[.#|[\]]|$)/.test(key)
        ? 'root' + key.slice('$this'.length)
        : /^\$(?:args|env|context)(?:[.#|[\]]|$)/.test(key)
          ? key.slice(1)
          : key;
      const root = normalizedKey.split(/[.#|[\]]/, 1)[0] ?? '';
      if (!RESOLVE_TO_INTERPOLATION_ROOTS.has(root)) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} uses unsupported interpolation root "${root}" in ${argField}.${fullPath} (allowed roots: ${ALLOWED_ROOTS_LABEL})`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
            },
          ),
        );
        continue;
      }
      if (root === 'root' && !isValidPrefixedBracketKey(normalizedKey, 'root')) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} has malformed root bracket expression "{${key}}" in ${argField}.${fullPath}`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
            },
          ),
        );
      } else if (root === 'args' && !isValidPrefixedBracketKey(normalizedKey, 'args')) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} has malformed args bracket expression "{${key}}" in ${argField}.${fullPath}`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
            },
          ),
        );
      }
    }
    return;
  }
  if (typeof value === 'boolean' || value === null) {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      errors.push(
        new GraphQLError(
          `@resolveTo on ${locationLabel} has non-finite numeric value in ${argField}.${fullPath}`,
          {
            nodes: astNode || undefined,
            extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
          },
        ),
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      validateResolveToArgValue(
        value[i],
        locationLabel,
        argField,
        `${fullPath}[${i}]`,
        errors,
        astNode,
      );
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      const nextPath = `${fullPath}.${k}`;
      if (!parseResolveToArgPath(nextPath)) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} has invalid argument path "${nextPath}" in ${argField}`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
            },
          ),
        );
        continue;
      }
      validateResolveToArgValue(v, locationLabel, argField, nextPath, errors, astNode);
    }
    return;
  }
  errors.push(
    new GraphQLError(
      `@resolveTo on ${locationLabel} has unsupported value type "${typeof value}" in ${argField}.${fullPath}`,
      {
        nodes: astNode || undefined,
        extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
      },
    ),
  );
}
