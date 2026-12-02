export const DEFAULT_SITE_URL = 'https://graphql-mesh.dev';
export const SPECS_ORIGIN = 'https://specs.graphql-mesh.dev';
export const SPECS_LLMS_URL = `${SPECS_ORIGIN}/llms.txt`;
export const LEGACY_GUILD_BASE = 'https://the-guild.dev/graphql/mesh';

/**
 * Normalize a URL base path to either "" (root) or "/segment/..." without trailing slash.
 */
export function normalizeBasePath(rawBase) {
  if (!rawBase) return '';
  const trimmed = String(rawBase).trim();
  if (!trimmed || trimmed === '/') return '';
  const leading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const cleaned = leading.replace(/\/+$/, '');
  return cleaned === '/' ? '' : cleaned;
}

/**
 * Resolve Astro site origin, base path, and full canonical siteUrl from environment variables.
 */
export function resolveSiteConfig(env = process.env) {
  const rawSiteUrl = (env.SITE_URL || '').trim();
  const explicitBase = normalizeBasePath(env.SITE_BASE_PATH || env.BASE_PATH || '');
  const parsed = new URL(rawSiteUrl || DEFAULT_SITE_URL);
  const urlBase = normalizeBasePath(parsed.pathname);
  const basePath = explicitBase || urlBase;
  const origin = parsed.origin;
  const siteUrl = `${origin}${basePath}`;

  return {
    origin,
    basePath,
    astroBase: basePath || '/',
    siteUrl,
  };
}

/**
 * Prepend basePath to root-relative paths ("/...") while avoiding duplicate prefixes.
 * Leaves external URLs, protocol-relative URLs, hash links, and relative paths untouched.
 */
export function withBasePath(href, rawBase = '') {
  if (!href || !href.startsWith('/') || href.startsWith('//')) {
    return href;
  }
  const basePath = normalizeBasePath(rawBase);
  if (!basePath) {
    return href;
  }
  if (
    href === basePath ||
    href.startsWith(`${basePath}/`) ||
    href.startsWith(`${basePath}?`) ||
    href.startsWith(`${basePath}#`)
  ) {
    return href;
  }
  if (href === '/') {
    return `${basePath}/`;
  }
  return `${basePath}${href}`;
}
