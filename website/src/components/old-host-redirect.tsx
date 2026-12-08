import type { FC } from 'react';
import Script from 'next/script';

/**
 * OLD_HOST_REDIRECT
 *
 * Temporary browser fallback: when Mesh docs are still opened under the old
 * host path https://the-guild.dev/graphql/mesh/*, send the tab to the matching
 * path on https://graphql-mesh.dev (strip the /graphql/mesh basePath; keep
 * query + hash).
 *
 * Why not Next redirects() / middleware / Cloudflare _redirects?
 * - This site uses `output: 'export'` (no Next server at request time).
 * - Guild writes Next `redirects()` into Cloudflare `_redirects` without `has`
 *   host conditions, so a host rule cannot be expressed there safely.
 * - Root Pages Functions would risk skipping those `_redirects` for every path.
 *
 * No-op on graphql-mesh.dev, localhost, and *.pages.dev (hostname gated).
 * Disable at build time with NEXT_PUBLIC_MESH_OLD_HOST_REDIRECT=0.
 * Remove this file and its layout import once the old host stops serving Mesh.
 */
const OLD_HOST_REDIRECT_SNIPPET = `(function(){try{var h=location.hostname;if(h!=="the-guild.dev"&&h!=="www.the-guild.dev")return;var prefix="/graphql/mesh";var p=location.pathname;if(p!==prefix&&p.indexOf(prefix+"/")!==0)return;p=p.slice(prefix.length)||"/";location.replace("https://graphql-mesh.dev"+p+location.search+location.hash)}catch(e){}})();`;

export const OldHostRedirect: FC = () => {
  if (process.env.NEXT_PUBLIC_MESH_OLD_HOST_REDIRECT === '0') {
    return null;
  }

  return (
    <Script
      id="old-host-redirect"
      strategy="beforeInteractive"
      dangerouslySetInnerHTML={{ __html: OLD_HOST_REDIRECT_SNIPPET }}
    />
  );
};
