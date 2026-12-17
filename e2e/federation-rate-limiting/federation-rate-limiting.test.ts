import { setTimeout } from 'timers/promises';
import type { ExecutionResult } from 'graphql';
import { createTenv, type Serve } from '@e2e/tenv';
import { fetch } from '@whatwg-node/fetch';

/**
 * Mesh-side port of Gateway `e2e/federation-rate-limiting` against
 * `@graphql-mesh/plugin-rate-limit`: calmdown + under-pressure for both
 * programmatic config and `@rateLimit` (Gateway suite stays programmatic-only).
 */
const { compose, serve, service } = createTenv(__dirname);

const rateLimitMessage = 'Rate limit of "Query.users" exceeded for "anonymous"';

type RateLimitMode = 'config' | 'directive';

/**
 * Mesh rate-limit errors set `extensions.http.status: 429`. Shared `Serve.execute`
 * throws on non-2xx; parse the GraphQL body for both admit and deny paths.
 */
async function execute(gw: Serve, args: { query: string }): Promise<ExecutionResult> {
  const res = await fetch(`http://${gw.hostname || 'localhost'}:${gw.port}/graphql`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/graphql-response+json, application/json',
    },
    body: JSON.stringify(args),
  });
  return res.json();
}

async function startGraph(mode: RateLimitMode, rateLimitTtl: number) {
  const env = {
    RATE_LIMIT_MODE: mode,
    RATE_LIMIT_TTL: String(rateLimitTtl),
  };
  const accounts = await service('accounts', { env });
  const { output, result: sdl } = await compose({
    services: [accounts],
    output: 'graphql',
  });
  const gw = await serve({
    supergraph: output,
    env,
  });
  return { accounts, output, sdl, gw };
}

describe.each(['config', 'directive'] as const)('federation rate limiting (%s)', mode => {
  it('should rate limit with calmdown', async () => {
    const rateLimitTtl = 1_000;
    const { accounts, gw, sdl } = await startGraph(mode, rateLimitTtl);
    await using _a = accounts;
    await using _g = gw;

    if (mode === 'directive') {
      expect(sdl).toMatch(/rateLimit|@rateLimit/);
    } else {
      expect(sdl).not.toMatch(/@rateLimit/);
    }

    const query = /* GraphQL */ `
      {
        users {
          id
        }
      }
    `;

    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) {
        await expect(execute(gw, { query })).resolves.toEqual({
          data: {
            users: expect.any(Array),
          },
        });
      }

      await expect(execute(gw, { query })).resolves.toEqual({
        errors: expect.arrayContaining([
          expect.objectContaining({
            message: rateLimitMessage,
          }),
        ]),
      });

      await setTimeout(rateLimitTtl + 50);
    }
  });

  it('should rate limit under pressure', async () => {
    const rateLimitTtl = 1_000;
    const { accounts, gw } = await startGraph(mode, rateLimitTtl);
    await using _a = accounts;
    await using _g = gw;

    const query = /* GraphQL */ `
      {
        users {
          id
        }
      }
    `;

    for (let i = 0; i < 5; i++) {
      if (i > 0) {
        await expect(execute(gw, { query })).resolves.toEqual({
          errors: expect.arrayContaining([
            expect.objectContaining({
              message: rateLimitMessage,
            }),
          ]),
        });

        await setTimeout(rateLimitTtl + 50);
      }

      for (let j = 0; j < 5; j++) {
        await expect(execute(gw, { query })).resolves.toEqual({
          data: {
            users: expect.any(Array),
          },
        });
      }

      await expect(execute(gw, { query })).resolves.toEqual({
        errors: expect.arrayContaining([
          expect.objectContaining({
            message: rateLimitMessage,
          }),
        ]),
      });

      const ttl = AbortSignal.timeout(rateLimitTtl);
      while (!ttl.aborted) {
        await execute(gw, { query });
      }
    }
  });
});
