import type {
  KeyValueCache,
  KeyValueCacheSetOptions,
  KeyValueCacheSets,
} from '@graphql-mesh/types';

/** In-memory `KeyValueCache` for response-cache unit tests. */
export function createMemoryCache(): KeyValueCache {
  const map = new Map<string, unknown>();
  return {
    get(key) {
      return map.get(key) as any;
    },
    set(key, value) {
      map.set(key, value);
    },
    delete(key) {
      return map.delete(key);
    },
    getKeysByPrefix(prefix) {
      return [...map.keys()].filter(key => key.startsWith(prefix));
    },
  };
}

/** In-memory cache that also implements {@link KeyValueCacheSets} for Redis SET path tests. */
export function createMemoryCacheWithSets(): KeyValueCache & KeyValueCacheSets {
  const base = createMemoryCache();
  const sets = new Map<string, Set<string>>();
  return {
    ...base,
    addSetMembers(key: string, members: Iterable<string>, _options?: KeyValueCacheSetOptions) {
      let set = sets.get(key);
      if (!set) {
        set = new Set();
        sets.set(key, set);
      }
      for (const member of members) {
        set.add(member);
      }
    },
    getSetMembers(key: string) {
      return [...(sets.get(key) ?? [])];
    },
    removeSetMembers(key: string, members: Iterable<string>) {
      const set = sets.get(key);
      if (!set) {
        return;
      }
      for (const member of members) {
        set.delete(member);
      }
      if (set.size === 0) {
        sets.delete(key);
      }
    },
  };
}
