import { defineConfig } from '@graphql-hive/gateway';
import useMeshResponseCache, {
  invalidateResponseCacheByTags,
} from '@graphql-mesh/plugin-response-cache';

/**
 * Response cache with @cacheTag indexing. Exposes a test-only invalidate endpoint
 * so e2e can purge by tag without depending on mutation side effects alone.
 */
export const gatewayConfig = defineConfig({
  plugins: ctx => [
    useMeshResponseCache({
      ...ctx,
      ttl: 60_000,
      includeExtensionMetadata: true,
      session: () => null,
      invalidateViaMutation: true,
    }),
    {
      onRequest({ request, endResponse, fetchAPI }) {
        const url = new URL(request.url);
        if (url.pathname !== '/invalidate-cache-tags' || request.method !== 'POST') {
          return;
        }
        return request.json().then(async (body: { tags?: string[] }) => {
          const tags = Array.isArray(body?.tags) ? body.tags.filter(Boolean) : [];
          await invalidateResponseCacheByTags(ctx.cache, tags);
          endResponse(
            new fetchAPI.Response(JSON.stringify({ ok: true, invalidated: tags }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        });
      },
    },
  ],
});
