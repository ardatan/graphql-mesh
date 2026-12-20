/* eslint-disable import/no-extraneous-dependencies */
import { parse, specifiedRules, validate } from 'graphql';
import { envelop, useEngine, useSchema } from '@envelop/core';
import type { KeyValueCache } from '@graphql-mesh/types';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import useMeshRateLimit, { type RateLimitConfig } from '../src/index.js';

export const graphQLEnginePlugin = useEngine({
  parse,
  validate,
  execute: normalizedExecutor,
  subscribe: normalizedExecutor,
  specifiedRules,
});

export const directiveSDL = /* GraphQL */ `
  directive @rateLimit(
    max: Int
    window: String
    message: String
    identifier: String
    identityArgs: [String]
    arrayLengthField: String
    when: String
    skipIf: String
  ) repeatable on FIELD_DEFINITION
`;

export function createQuery({
  cache,
  mode,
  identifier,
  identifyFn,
  message,
  identityArgs,
  max = 1,
  ttl = 60_000,
  enginePlugin = graphQLEnginePlugin,
  type = 'Query',
  field = 'foo',
}: {
  cache: KeyValueCache;
  mode: 'config' | 'directive';
  identifier?: string;
  identifyFn?: (context: unknown, args: Record<string, unknown>) => string;
  message?: string;
  identityArgs?: string[];
  max?: number;
  ttl?: number;
  enginePlugin?: typeof graphQLEnginePlugin;
  type?: string;
  field?: string;
}) {
  const directiveArgParts = [
    `max: ${max}`,
    `window: "${ttl}ms"`,
    ...Object.entries({ identifier, message, identityArgs })
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `${name}: ${JSON.stringify(value)}`),
  ];
  const schema = makeExecutableSchema({
    typeDefs: `
          ${directiveSDL}
          type Query {
            foo(id: ID, identifier: String): String ${
              mode === 'directive' ? `@rateLimit(${directiveArgParts.join(', ')})` : ''
            }
            bar: String
          }
        `,
    resolvers: { Query: { foo: () => 'bar', bar: () => 'baz' } },
  });
  const configEntry = {
    type,
    field,
    max,
    ttl,
    ...(message !== undefined ? { message } : {}),
    ...(identifier !== undefined
      ? { identifier }
      : identifyFn !== undefined
        ? { identifyFn }
        : identityArgs !== undefined
          ? { identityArgs }
          : {}),
  } as RateLimitConfig;
  const getEnveloped = envelop({
    plugins: [
      enginePlugin,
      useSchema(schema),
      useMeshRateLimit({
        cache,
        config: mode === 'config' ? [configEntry] : [],
      }),
    ],
  });
  return async (
    context: Record<string, unknown> = {},
    variableValues: Record<string, unknown> = {},
    query = 'query ($id: ID, $identifier: String) { foo(id: $id, identifier: $identifier) }',
    operationName?: string,
  ) => {
    const { schema, execute, parse, contextFactory } = getEnveloped(context);
    return execute({
      schema,
      document: parse(query),
      operationName,
      variableValues,
      contextValue: await contextFactory(),
    });
  };
}

export function contextFor(tenant: string, authorization: string, includeTenantHeader = true) {
  return {
    tenant,
    headers: { authorization },
    request: new Request('http://localhost/graphql', {
      headers: {
        authorization,
        ...(includeTenantHeader ? { 'x-tenant': tenant } : {}),
      },
    }),
  };
}
