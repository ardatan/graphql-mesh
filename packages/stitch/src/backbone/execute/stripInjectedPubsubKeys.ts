import {
  PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
  PUBSUB_PUBLISH_TYPENAME_ALIAS,
} from '../plan/pubsubPublishKeys.js';

/**
 * Drop gateway-injected `@pubsubPublish` key aliases from the mutation
 * response so the client only sees fields they selected.
 */
export function stripInjectedPubSubKeys<T>(
  data: T,
  options: {
    didInject?: boolean;
    keyAliasPrefix?: string;
    typenameAlias?: string;
  } = {},
): T {
  const didInject = options.didInject ?? false;
  if (!didInject) {
    return data;
  }
  const keyAliasPrefix = options.keyAliasPrefix ?? PUBSUB_PUBLISH_KEY_ALIAS_PREFIX;
  const typenameAlias = options.typenameAlias ?? PUBSUB_PUBLISH_TYPENAME_ALIAS;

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
    const cleaned: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      if (key === typenameAlias || key.startsWith(keyAliasPrefix)) {
        continue;
      }
      cleaned[key] = walk(record[key]);
    }
    return cleaned;
  };

  return walk(data) as T;
}
