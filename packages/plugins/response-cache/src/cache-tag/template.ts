export const CACHE_TAG_KEY_ALIAS_PREFIX = '__cacheTagKey_';
export const CACHE_TAG_TYPENAME_ALIAS = '__cacheTagTypeName';

const PLACEHOLDER_EXPR_REGEX =
  /^(\$args|\$key)\.([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)$/;

export interface CacheTagTemplatePart {
  kind: 'literal' | 'placeholder';
  value: string;
  root?: '$args' | '$key';
  path?: string[];
}

export interface ParsedCacheTagTemplate {
  format: string;
  parts: CacheTagTemplatePart[];
  hasKeyPlaceholders: boolean;
  hasArgsPlaceholders: boolean;
  keyPaths: string[][];
}

export function parseCacheTagTemplate(format: string): ParsedCacheTagTemplate | undefined {
  if (!format) {
    return undefined;
  }
  const parts: CacheTagTemplatePart[] = [];
  const keyPaths: string[][] = [];
  let hasKeyPlaceholders = false;
  let hasArgsPlaceholders = false;
  let literalStart = 0;
  let i = 0;

  while (i < format.length) {
    const ch = format[i];
    if (ch === '{') {
      const end = format.indexOf('}', i + 1);
      if (end === -1) {
        return undefined;
      }
      const raw = format.slice(i + 1, end);
      if (raw.includes('{')) {
        return undefined;
      }
      const match = PLACEHOLDER_EXPR_REGEX.exec(raw);
      if (!match) {
        return undefined;
      }
      if (i > literalStart) {
        parts.push({ kind: 'literal', value: format.slice(literalStart, i) });
      }
      const root = match[1] as '$args' | '$key';
      const path = match[2].split('.');
      if (root === '$key') {
        hasKeyPlaceholders = true;
        keyPaths.push(path);
      } else {
        hasArgsPlaceholders = true;
      }
      parts.push({ kind: 'placeholder', value: raw, root, path });
      i = end + 1;
      literalStart = i;
      continue;
    }
    if (ch === '}') {
      return undefined;
    }
    i++;
  }

  if (literalStart < format.length) {
    parts.push({ kind: 'literal', value: format.slice(literalStart) });
  }

  return {
    format,
    parts,
    hasKeyPlaceholders,
    hasArgsPlaceholders,
    keyPaths,
  };
}

export function readPathValue(
  source: Record<string, unknown>,
  path: string[],
  checkAlias: boolean,
  rootTypeName?: string,
  keyAliasPrefix: string = CACHE_TAG_KEY_ALIAS_PREFIX,
): unknown {
  let current: unknown = source;
  for (let i = 0; i < path.length; i++) {
    const seg = path[i];
    if (current == null || typeof current !== 'object') {
      return undefined;
    }
    const obj = current as Record<string, unknown>;
    if (checkAlias) {
      if (i === 0 && rootTypeName) {
        const scopedAliasKey = `${keyAliasPrefix}${rootTypeName}__${seg}`;
        if (Object.prototype.hasOwnProperty.call(obj, scopedAliasKey)) {
          current = obj[scopedAliasKey];
          continue;
        }
      }
      const aliasKey = `${keyAliasPrefix}${seg}`;
      if (Object.prototype.hasOwnProperty.call(obj, aliasKey)) {
        current = obj[aliasKey];
        continue;
      }
    }
    current = obj[seg];
  }
  return current;
}

export function renderTemplate(
  template: ParsedCacheTagTemplate,
  source: Record<string, unknown>,
  checkAlias: boolean,
  rootTypeName?: string,
  keyAliasPrefix: string = CACHE_TAG_KEY_ALIAS_PREFIX,
): string {
  if (!template.hasArgsPlaceholders && !template.hasKeyPlaceholders) {
    return template.format;
  }
  let out = '';
  for (const part of template.parts) {
    if (part.kind === 'literal') {
      out += part.value;
    } else if (part.path) {
      const value = readPathValue(source, part.path, checkAlias, rootTypeName, keyAliasPrefix);
      out += value == null ? '' : String(value);
    }
  }
  return out;
}
