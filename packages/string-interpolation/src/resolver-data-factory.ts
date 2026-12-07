import type { GraphQLInputType, GraphQLResolveInfo } from 'graphql';
import { stringInterpolator } from './index.js';

export type ResolverData<TParent = any, TArgs = any, TContext = any, TResult = any> = {
  root?: TParent;
  args?: TArgs;
  context?: TContext;
  info?: GraphQLResolveInfo;
  result?: TResult;
  env: Record<string, string>;
};
export type ResolverDataBasedFactory<T> = (data: ResolverData) => T;

export function getInterpolationKeys(...interpolationStrings: string[]) {
  return interpolationStrings.reduce((keys, str) => {
    if (!str) {
      return keys;
    }
    for (const rule of stringInterpolator.parseRules(str) as Array<{
      key: string;
      fallbackRight?: string;
    }>) {
      keys.push(rule.key);
      if (rule.fallbackRight) {
        keys.push(...stringInterpolator.collectFallbackSelectionKeys(rule.fallbackRight));
      }
    }
    return keys;
  }, [] as string[]);
}

export function parseInterpolationStrings(
  interpolationStrings: Iterable<string>,
  argTypeMap?: Record<string, string | GraphQLInputType>,
) {
  const interpolationKeys = getInterpolationKeys(...interpolationStrings);

  const args: Record<string, { type: string | GraphQLInputType }> = {};
  const contextVariables: Record<string, string> = {};

  for (const interpolationKey of interpolationKeys) {
    // Bracket-form `$args["tenantId"]` / `$context['a.b']` / `$this["x"]` /
    // `$request.headers["x-tenant"]` / `request.headers["x-tenant"]` must not
    // split on `.` inside the quoted key.
    const rootBracketMatch = /^(\$?(?:args|context|this|root))\[(["'])([^"'[\]]+)\2\]$/.exec(
      interpolationKey,
    );
    const requestHeadersBracketMatch =
      /^(\$?request\.headers)\['([^'[\]]*)'\]$/.exec(interpolationKey) ||
      /^(\$?request\.headers)\["([^"[\]]*)"\]$/.exec(interpolationKey);
    const interpolationKeyParts = rootBracketMatch
      ? [rootBracketMatch[1], rootBracketMatch[3]]
      : requestHeadersBracketMatch
        ? [requestHeadersBracketMatch[1], requestHeadersBracketMatch[2]]
        : interpolationKey.split('.');
    const varName = interpolationKeyParts[interpolationKeyParts.length - 1];
    const initialObject = interpolationKeyParts[0];
    const argType =
      argTypeMap && varName in argTypeMap
        ? argTypeMap[varName]
        : interpolationKeyParts.length > 2
          ? 'JSON'
          : 'ID';
    switch (initialObject) {
      case 'args':
      case '$args':
        args[varName] = {
          type: argType,
        };
        break;
      case 'context':
      case '$context':
        contextVariables[varName] = `Scalars['${argType}']`;
        break;
      case 'root':
      case '$this':
      case 'request':
      case '$request':
      case 'request.headers':
      case '$request.headers':
        // Parent-object / incoming-request keys are not GraphQL field args or
        // Mesh context variables.
        break;
    }
  }

  return {
    args,
    contextVariables,
  };
}

export function getInterpolatedStringFactory(
  nonInterpolatedString: string,
): ResolverDataBasedFactory<string> {
  return resolverData => stringInterpolator.parse(nonInterpolatedString, resolverData);
}

export function getInterpolatedHeadersFactory(
  nonInterpolatedHeaders: Record<string, string> = {},
): ResolverDataBasedFactory<Record<string, string>> {
  return resolverData => {
    const headers: Record<string, string> = {};
    for (const headerName in nonInterpolatedHeaders) {
      const headerValue = nonInterpolatedHeaders[headerName];
      if (headerValue) {
        const interpolatedValue = stringInterpolator.parse(headerValue, resolverData);
        // `$request.headers.x` parses to a list; headers must be strings. Join with
        // ", " and omit empty lists so missing headers are not sent as `[]`.
        const normalizedValue = Array.isArray(interpolatedValue)
          ? interpolatedValue.join(', ')
          : interpolatedValue;
        if (normalizedValue) {
          headers[headerName] = String(normalizedValue);
        }
      }
    }
    return headers;
  };
}

/**
 * Interpolate a string-keyed option map while preserving typed placeholder
 * results (objects, arrays, numbers, booleans). Use this for WebSocket
 * `connectionParams` and similar non-HTTP maps. Prefer
 * {@link getInterpolatedHeadersFactory} when every value must be an HTTP header string.
 */
export function getInterpolatedOptionsFactory(
  nonInterpolatedOptions: Record<string, string> = {},
): ResolverDataBasedFactory<Record<string, any>> {
  return resolverData => {
    const options: Record<string, any> = {};
    for (const optionName in nonInterpolatedOptions) {
      const optionValue = nonInterpolatedOptions[optionName];
      if (optionValue) {
        const interpolatedValue = stringInterpolator.parse(optionValue, resolverData);
        if (interpolatedValue !== undefined && interpolatedValue !== '') {
          options[optionName] = interpolatedValue;
        }
      }
    }
    return options;
  };
}
