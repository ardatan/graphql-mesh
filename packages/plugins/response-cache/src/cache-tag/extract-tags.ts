import type { SchemaCacheTagHints } from './schema-hints.js';
import {
  CACHE_TAG_KEY_ALIAS_PREFIX,
  CACHE_TAG_TYPENAME_ALIAS,
  renderTemplate,
} from './template.js';

export function extractEntityCacheTagsAndStripResult<T>(
  data: T,
  hints: SchemaCacheTagHints,
): { data: T; tags: Set<string> } {
  const tags = new Set<string>();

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
      (typeof record[CACHE_TAG_TYPENAME_ALIAS] === 'string'
        ? (record[CACHE_TAG_TYPENAME_ALIAS] as string)
        : undefined) ??
      (typeof record.__responseCacheTypeName === 'string'
        ? (record.__responseCacheTypeName as string)
        : undefined) ??
      (typeof record.__typename === 'string' ? (record.__typename as string) : undefined);

    if (typename) {
      const templates = hints.objectTypes.get(typename);
      if (templates?.length) {
        for (const template of templates) {
          tags.add(renderTemplate(template, record, true, typename));
        }
      }
    }

    const cleaned: Record<string, unknown> = {};
    for (const key in record) {
      if (key === CACHE_TAG_TYPENAME_ALIAS || key.startsWith(CACHE_TAG_KEY_ALIAS_PREFIX)) {
        continue;
      }
      const fieldValue = record[key];
      if (
        typename &&
        key !== '__responseCacheTypeName' &&
        key !== '__responseCacheId' &&
        (fieldValue == null || (Array.isArray(fieldValue) && fieldValue.length === 0))
      ) {
        const staticTags = hints.staticTagsByReturnField.get(`${typename}.${key}`);
        if (staticTags) {
          for (const staticTag of staticTags) {
            tags.add(staticTag);
          }
        }
      }
      cleaned[key] = walk(fieldValue);
    }
    return cleaned;
  };

  return { data: walk(data) as T, tags };
}
