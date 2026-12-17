import { defineConfig } from '@graphql-hive/gateway';
import useMeshRateLimit from '@graphql-mesh/plugin-rate-limit';

const rateLimitMode = process.env['RATE_LIMIT_MODE'] || 'config';
const rateLimitTtl = parseInt(process.env['RATE_LIMIT_TTL'] || '', 10);
if (Number.isNaN(rateLimitTtl)) {
  throw new Error('RATE_LIMIT_TTL must be a number');
}

const rateLimitMessage = 'Rate limit of "Query.users" exceeded for "anonymous"';

/**
 * Wire Mesh `@graphql-mesh/plugin-rate-limit` directly (not Hive Gateway's
 * built-in `rateLimiting`) so this suite proves the Mesh plugin on a composed
 * federation supergraph for both programmatic config and `@rateLimit`.
 */
export const gatewayConfig = defineConfig({
  plugins: ctx => [
    useMeshRateLimit(
      rateLimitMode === 'directive'
        ? {
            // Plugin on; limits come from `@rateLimit` on the accounts subgraph.
            cache: ctx.cache,
          }
        : {
            cache: ctx.cache,
            config: [
              {
                type: 'Query',
                field: 'users',
                max: 5,
                ttl: rateLimitTtl,
                identifier: 'anonymous',
                message: rateLimitMessage,
              },
            ],
          },
    ),
  ],
});
