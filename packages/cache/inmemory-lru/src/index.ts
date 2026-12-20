import { type KeyValueCache, type KeyValueCacheSetOptions } from '@graphql-mesh/types';
import { createLruCache, type LRUCache } from '@graphql-mesh/utils';
import { DisposableSymbols } from '@whatwg-node/disposablestack';

export interface InMemoryLRUCacheOptions {
  max?: number;
  ttl?: number;
}

/** Node `setTimeout` delay ceiling (~24.8d). Longer TTLs are chained. */
const MAX_TIMEOUT_MS = 2_147_483_647;

export default class InMemoryLRUCache<V = any> implements KeyValueCache<V>, Disposable {
  private lru: LRUCache;
  private timeouts = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(options?: InMemoryLRUCacheOptions) {
    this.lru = createLruCache(options?.max, options?.ttl);
  }

  get(key: string) {
    return this.lru.get(key);
  }

  set(key: string, value: any, options?: KeyValueCacheSetOptions) {
    this.lru.set(key, value);
    if (options?.ttl && options.ttl > 0) {
      this.scheduleExpiry(key, options.ttl * 1000);
    }
  }

  /**
   * Schedule deletion after `remainingMs`, chaining when the delay exceeds the
   * platform `setTimeout` maximum so month-long (and longer) TTLs stay live.
   */
  private scheduleExpiry(key: string, remainingMs: number) {
    const existingTimeout = this.timeouts.get(key);
    if (existingTimeout) {
      // Debounce so a parallel get/set does not pull the rug early.
      clearTimeout(existingTimeout);
    }
    const delay = Math.min(Math.max(0, remainingMs), MAX_TIMEOUT_MS);
    const started = Date.now();
    const timeout = setTimeout(() => {
      this.timeouts.delete(key);
      const left = remainingMs - (Date.now() - started);
      if (left > 0) {
        this.scheduleExpiry(key, left);
        return;
      }
      this.lru.delete(key);
    }, delay);
    this.timeouts.set(key, timeout);
  }

  delete(key: string) {
    try {
      const existingTimeout = this.timeouts.get(key);
      if (existingTimeout) {
        clearTimeout(existingTimeout);
        this.timeouts.delete(key);
      }
      this.lru.delete(key);
      return true;
    } catch (e) {
      return false;
    }
  }

  getKeysByPrefix(prefix: string) {
    const keysWithPrefix = [];
    for (const key of this.lru.keys()) {
      if (key.startsWith(prefix)) {
        keysWithPrefix.push(key);
      }
    }
    return keysWithPrefix;
  }

  [DisposableSymbols.dispose]() {
    // clear all timeouts and then empty the map
    for (const timeout of this.timeouts.values()) {
      clearTimeout(timeout);
    }
    this.timeouts.clear();
  }
}
