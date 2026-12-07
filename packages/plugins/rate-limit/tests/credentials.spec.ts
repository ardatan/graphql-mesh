import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru';
import { contextFor, createQuery } from './helpers.js';

describe('Rate Limit Plugin', () => {
  describe('Mesh identifiers and directive compatibility', () => {
    describe.each(['config', 'directive'] as const)('%s', mode => {
      it.each([
        {
          name: 'real identifier argument',
          args: { identifier: 'public-selection' },
          value: 'public-selection',
        },
        { name: 'absent identifier argument', args: {}, value: 'absent' },
      ])('keeps the $name intact in messages without bucket aliases', async ({ args, value }) => {
        using cache = new InMemoryLRUCache();
        const execute = createQuery({
          cache,
          mode,
          identifier: '{$request.headers.authorization->first}',
          message:
            '{$args.identifier ?? "absent"}:{args.identifier}:{$id ?? "hidden"}:{$identifier ?? "hidden"}:{id}:{identifier}',
        });
        const context = contextFor('tenant', 'Bearer resolved-secret-key');
        expect(await execute(context, args)).toEqual({ data: { foo: 'bar' } });
        const limited = await execute(context, args);
        expect(limited.errors?.[0]?.message).toBe(
          `${value}:${args.identifier ?? ''}:hidden:hidden::`,
        );
        expect(JSON.stringify(limited)).not.toContain('resolved-secret-key');
      });

      it.each([
        { name: 'context.headers default identity', fetch: false, identifier: undefined },
        { name: 'Fetch request default identity', fetch: true, identifier: undefined },
        {
          name: 'context.headers explicit identity',
          fetch: false,
          identifier: '{$request.headers.authorization->first}',
        },
        {
          name: 'Fetch request explicit identity',
          fetch: true,
          identifier: '{$request.headers.authorization->first}',
        },
      ])('separates clients and hides credentials for $name', async ({ fetch, identifier }) => {
        using cache = new InMemoryLRUCache();
        const execute = createQuery({ cache, mode, identifier });
        for (const credential of ['Bearer secret-client-a', 'Bearer secret-client-b']) {
          const context = fetch
            ? {
                request: new Request('http://localhost/graphql', {
                  headers: { authorization: credential },
                }),
              }
            : { headers: { authorization: credential } };
          expect(await execute(context)).toEqual({ data: { foo: 'bar' } });
          const limited = await execute(context);
          expect(limited.errors?.[0]?.message).toContain('foo');
          expect(JSON.stringify(limited)).not.toContain(credential);
        }
        const keys = await cache.getKeysByPrefix('rate-limit:');
        expect(keys).toHaveLength(2);
        const entries = await Promise.all(keys.map(async key => [key, await cache.get(key)]));
        expect(JSON.stringify(entries)).not.toMatch(/Bearer|secret-client-/);
      });
    });
  });
});
