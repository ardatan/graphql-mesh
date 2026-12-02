export declare const DEFAULT_SITE_URL: string;
export declare const SPECS_ORIGIN: string;
export declare const SPECS_LLMS_URL: string;
export declare const LEGACY_GUILD_BASE: string;

export interface ResolvedSiteConfig {
  origin: string;
  basePath: string;
  astroBase: string;
  siteUrl: string;
}

export declare function normalizeBasePath(rawBase?: string): string;
export declare function resolveSiteConfig(
  env?: Record<string, string | undefined>,
): ResolvedSiteConfig;
export declare function withBasePath(href: string, rawBase?: string): string;
