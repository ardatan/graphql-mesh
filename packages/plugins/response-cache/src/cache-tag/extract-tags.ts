import type { SchemaCacheTagHints } from './schema-hints.js';
import {
  CACHE_TAG_KEY_ALIAS_PREFIX,
  CACHE_TAG_TYPENAME_ALIAS,
  renderTemplate,
} from './template.js';

export interface ExtractEntityCacheTagsOptions {
  didInject?: boolean;
  keyAliasPrefix?: string;
  typenameAlias?: string;
  responseKeyToFieldNames?: Map<string, Map<string, Set<string>>>;
}

function setOwnDataProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

export function extractEntityCacheTagsAndStripResult<T>(
  data: T,
  hints: SchemaCacheTagHints,
  options: ExtractEntityCacheTagsOptions = {},
): { data: T; tags: Set<string> } {
  const tags = new Set<string>();
  const didInject = options.didInject ?? false;
  const keyAliasPrefix = options.keyAliasPrefix ?? CACHE_TAG_KEY_ALIAS_PREFIX;
  const typenameAlias = options.typenameAlias ?? CACHE_TAG_TYPENAME_ALIAS;
  const responseKeyToFieldNames = options.responseKeyToFieldNames;

  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      return value.map(walk);
    }
    if (typeof value !== 'object' || value == null) {
      return value;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto != null && proto !== Object.prototype) {
      return value;
    }

    const record = value as Record<string, unknown>;
    const typename =
      (didInject && typeof record[typenameAlias] === 'string'
        ? (record[typenameAlias] as string)
        : undefined) ??
      (typeof record.__responseCacheTypeName === 'string'
        ? (record.__responseCacheTypeName as string)
        : undefined) ??
      (typeof record.__typename === 'string' ? (record.__typename as string) : undefined);

    if (typename) {
      const templates = hints.objectTypes.get(typename);
      if (templates?.length) {
        for (const template of templates) {
          const rendered = renderTemplate(template, record, didInject, typename, keyAliasPrefix);
          if (rendered.length > 0) {
            tags.add(rendered);
          }
        }
      }
    }

    const cleaned: Record<string, unknown> = {};
    for (const key in record) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) {
        continue;
      }
      if (didInject && (key === typenameAlias || key.startsWith(keyAliasPrefix))) {
        continue;
      }
      const fieldValue = record[key];
      if (
        typename &&
        key !== '__responseCacheTypeName' &&
        key !== '__responseCacheId' &&
        (fieldValue == null || (Array.isArray(fieldValue) && fieldValue.length === 0))
      ) {
        const schemaFieldNames = responseKeyToFieldNames?.get(typename)?.get(key);
        if (schemaFieldNames?.size) {
          for (const fieldName of schemaFieldNames) {
            const staticTags = hints.staticTagsByReturnField.get(`${typename}.${fieldName}`);
            if (staticTags) {
              for (const staticTag of staticTags) {
                if (staticTag.length > 0) {
                  tags.add(staticTag);
                }
              }
            }
          }
        } else {
          const staticTags = hints.staticTagsByReturnField.get(`${typename}.${key}`);
          if (staticTags) {
            for (const staticTag of staticTags) {
              if (staticTag.length > 0) {
                tags.add(staticTag);
              }
            }
          }
        }
      }
      setOwnDataProperty(cleaned, key, walk(fieldValue));
    }
    return cleaned;
  };

  return { data: walk(data) as T, tags };
}
