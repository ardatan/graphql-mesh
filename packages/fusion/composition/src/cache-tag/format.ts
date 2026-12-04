import type { ConstDirectiveNode, DocumentNode } from 'graphql';
import { GraphQLError, Kind } from 'graphql';

export const FEDERATION_LINK_URL_REGEX =
  /^https:\/\/specs\.apollo\.dev\/federation\/v(\d+)\.(\d+)$/;
export const CACHE_TAG_MIN_FEDERATION_VERSION = { major: 2, minor: 12 };

const PLACEHOLDER_EXPR_REGEX =
  /^(\$args|\$key)\.([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)$/;

export interface FederationVersion {
  major: number;
  minor: number;
}

export interface CacheTagPlaceholder {
  root: '$args' | '$key';
  path: string[];
  raw: string;
}

export interface ParseCacheTagFormatResult {
  ok: boolean;
  placeholders: CacheTagPlaceholder[];
  error?: string;
}

export interface CollectedSubgraphCacheTags {
  objects: Map<string, Set<string>>;
  queryFields: Map<string, Set<string>>;
}

export function parseFederationLinkVersion(url: string): FederationVersion | undefined {
  const match = FEDERATION_LINK_URL_REGEX.exec(url);
  if (!match) {
    return undefined;
  }
  return { major: Number(match[1]), minor: Number(match[2]) };
}

export function isAtLeastVersion(version: FederationVersion, min: FederationVersion): boolean {
  return version.major > min.major || (version.major === min.major && version.minor >= min.minor);
}

export function isHigherVersion(a: FederationVersion, b: FederationVersion): boolean {
  return a.major > b.major || (a.major === b.major && a.minor > b.minor);
}

export function parseCacheTagFormat(format: string): ParseCacheTagFormatResult {
  if (format.length === 0) {
    return { ok: false, placeholders: [], error: 'format must be a non-empty string' };
  }
  const placeholders: CacheTagPlaceholder[] = [];
  let i = 0;
  while (i < format.length) {
    const ch = format[i];
    if (ch === '{') {
      const end = format.indexOf('}', i + 1);
      if (end === -1) {
        return {
          ok: false,
          placeholders: [],
          error: `unclosed placeholder starting at index ${i}`,
        };
      }
      const raw = format.slice(i + 1, end);
      if (raw.includes('{')) {
        return {
          ok: false,
          placeholders: [],
          error: `unexpected nested "{" inside placeholder "{${raw}}"`,
        };
      }
      const match = PLACEHOLDER_EXPR_REGEX.exec(raw);
      if (!match) {
        return {
          ok: false,
          placeholders: [],
          error: `invalid placeholder "{${raw}}"; expected "{$args.<path>}" or "{$key.<path>}"`,
        };
      }
      placeholders.push({
        root: match[1] as '$args' | '$key',
        path: match[2].split('.'),
        raw,
      });
      i = end + 1;
      continue;
    }
    if (ch === '}') {
      return { ok: false, placeholders: [], error: `unexpected "}" at index ${i}` };
    }
    i++;
  }
  return { ok: true, placeholders };
}

export function cacheTagError(
  subgraphName: string,
  message: string,
  code = 'INVALID_CACHE_TAG',
): GraphQLError {
  return new GraphQLError(`[${subgraphName}] ${message}`, {
    extensions: { code, subgraphName },
  });
}

export function getStringArg(directive: ConstDirectiveNode, name: string): string | undefined {
  const arg = directive.arguments?.find(a => a.name.value === name);
  if (arg?.value.kind === Kind.STRING) {
    return arg.value.value;
  }
  return undefined;
}

export function findImportedLocalName(
  linkDirective: ConstDirectiveNode,
  canonicalName: string,
): string | undefined {
  const importArg = linkDirective.arguments?.find(arg => arg.name.value === 'import');
  if (!importArg) {
    return undefined;
  }
  const values = importArg.value.kind === Kind.LIST ? importArg.value.values : [importArg.value];
  const isDirective = canonicalName.startsWith('@');
  const bareCanonical = isDirective ? canonicalName.slice(1) : canonicalName;
  for (const item of values) {
    if (item.kind === Kind.STRING && item.value === canonicalName) {
      return bareCanonical;
    }
    if (item.kind === Kind.OBJECT) {
      const nameField = item.fields.find(f => f.name.value === 'name');
      if (nameField?.value.kind !== Kind.STRING || nameField.value.value !== canonicalName) {
        continue;
      }
      const asField = item.fields.find(f => f.name.value === 'as');
      if (asField) {
        if (asField.value.kind !== Kind.STRING || asField.value.value.length === 0) {
          continue;
        }
        if (isDirective) {
          if (!asField.value.value.startsWith('@') || asField.value.value.length === 1) {
            continue;
          }
          return asField.value.value.slice(1);
        }
        return asField.value.value;
      }
      return bareCanonical;
    }
  }
  return undefined;
}

export function getQueryTypeName(doc: DocumentNode): string {
  for (const def of doc.definitions) {
    if (def.kind === Kind.SCHEMA_DEFINITION || def.kind === Kind.SCHEMA_EXTENSION) {
      const queryOp = def.operationTypes?.find(op => op.operation === 'query');
      if (queryOp) {
        return queryOp.type.name.value;
      }
    }
  }
  return 'Query';
}
