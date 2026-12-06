import { GraphQLError, type ASTNode } from 'graphql';
import { getInterpolationKeys } from '@graphql-mesh/string-interpolation';
import {
  isPlainObject,
  isValidPrefixedBracketKey,
  parseResolveToArgPath,
} from './resolve-to-paths.js';
import type { ResolveToLike } from './resolve-to.js';

const RESOLVE_TO_INTERPOLATION_ROOTS = new Set([
  'root',
  'args',
  'context',
  'env',
  'info',
  'request',
]);
const ALLOWED_ROOTS_LABEL = 'root, args, context, env, info, request';

export function validateResolveToShape(
  resolveToDirective: ResolveToLike,
  locationLabel: string,
  errors: GraphQLError[],
  astNode?: ASTNode | null,
): void {
  const hasKeyField = Boolean(resolveToDirective.keyField);
  const hasKeysArg = Boolean(resolveToDirective.keysArg);
  const hasValueKeyField = Boolean(resolveToDirective.valueKeyField);

  if (hasKeyField && !hasKeysArg) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} specifies keyField without keysArg; batch @resolveTo requires both keyField and keysArg`,
        {
          nodes: astNode || undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        },
      ),
    );
  } else if (hasKeysArg && !hasKeyField) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} specifies keysArg without keyField; batch @resolveTo requires both keyField and keysArg`,
        {
          nodes: astNode || undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        },
      ),
    );
  } else if (hasValueKeyField && !hasKeysArg && !hasKeyField) {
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

  if (resolveToDirective.keysArg && !parseResolveToArgPath(resolveToDirective.keysArg)) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} has invalid keysArg path "${resolveToDirective.keysArg}"`,
        {
          nodes: astNode || undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        },
      ),
    );
  }

  validateResolveToArgMap(
    resolveToDirective.sourceArgs,
    locationLabel,
    'sourceArgs',
    errors,
    astNode,
  );
  validateResolveToArgMap(
    resolveToDirective.additionalArgs,
    locationLabel,
    'additionalArgs',
    errors,
    astNode,
  );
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
      // Accept Connectors-style `$` aliases: `$args`/`$env`/`$context`/`$request`
      // drop `$`; `$this` maps onto Mesh `root` (parent object).
      const normalizedKey = /^\$this(?:[.#|[\]]|$)/.test(key)
        ? 'root' + key.slice('$this'.length)
        : /^\$(?:args|env|context|request)(?:[.#|[\]]|$)/.test(key)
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
