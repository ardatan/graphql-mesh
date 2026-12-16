import { applySelection } from './selection.js';
import type { JSONSelectionExtras } from './types.js';

/**
 * Args shared by Mesh `@pubsubOperation` and `@pubsubPublish`
 * (required `pubsubTopic`, optional `subgraph`, optional JSONSelection `selection`).
 */
export type PubSubDirectiveArgs = {
  pubsubTopic: string;
  subgraph?: string;
  selection?: string;
};

/**
 * Operation / topic-transport args: shared directive fields plus legacy
 * `@pubsubOperation` / `@resolveTo(pubsubTopic:)` `filterBy` and `result`.
 */
export type PubSubOperationDirectiveArgs = PubSubDirectiveArgs & {
  filterBy?: string;
  result?: string;
};

/**
 * Normalize an interpolated pubsub topic into a string Map key.
 * Whole-string `{$request.headers.*}` returns a value list; join like embeds.
 *
 * `undefined` (unresolved interpolation such as a missing `{$args.x}`) stays
 * `undefined` so it is not collapsed onto the explicit empty-string topic.
 * `null` still maps to `""`.
 */
export function toPubSubTopicKey(topic: unknown): string | undefined {
  if (topic === undefined) {
    return undefined;
  }
  if (typeof topic === 'string') {
    return topic;
  }
  if (Array.isArray(topic)) {
    return topic.join(', ');
  }
  if (topic == null) {
    return '';
  }
  if (typeof topic === 'object') {
    return JSON.stringify(topic);
  }
  return String(topic);
}

function defaultPubSubEnv(): Record<string, string | undefined> {
  return typeof process !== 'undefined' ? (process.env as Record<string, string | undefined>) : {};
}

export type PubSubSelectionOpts = {
  /**
   * GraphQL parent (`root` from the field resolver), same as `@connect` `$this`.
   * Defaults to `{}` when omitted (typical Subscription / Mutation root parent).
   */
  thisValue?: unknown;
  args?: Record<string, any> | null;
  context?: unknown;
  env?: Record<string, string | undefined>;
};

const pubSubSelectionOptKeys = new Set(['thisValue', 'args', 'context', 'env']);

/** True when `value` looks like the new opts object (only known keys), not a payload. */
function isPubSubSelectionOptsObject(value: unknown): value is PubSubSelectionOpts {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value);
  // `{}` and `{ thisValue|args|context|env only }` are opts; anything else is a payload.
  return keys.every(key => pubSubSelectionOptKeys.has(key));
}

/**
 * JSONSelection extras for pubsub `selection` (publish payload or subscribe
 * resolve). Selection root (`$` / bare paths) is the bus payload / field result.
 * `$this` is the GraphQL parent, matching `@connect` (not the payload).
 *
 * New form: `pubSubSelectionExtras({ thisValue, args, context, env })`.
 * Legacy forms still accepted:
 * - `pubSubSelectionExtras(payload, { args, context, env })` — `$this` was the
 *   payload; `env` from the second argument (explicit allowlists are preserved).
 * - `pubSubSelectionExtras(payload)` — one-arg payload (not decoded as opts unless
 *   every own key is an opts field).
 */
export function pubSubSelectionExtras(
  optsOrPayload: PubSubSelectionOpts | unknown = {},
  legacyOpts?: {
    args?: Record<string, any> | null;
    context?: unknown;
    env?: Record<string, string | undefined>;
  },
): JSONSelectionExtras {
  if (arguments.length >= 2) {
    const opts = legacyOpts ?? {};
    return {
      vars: {
        args: opts.args ?? {},
        thisValue: optsOrPayload,
        env: opts.env ?? defaultPubSubEnv(),
        context: opts.context,
      },
    };
  }
  if (isPubSubSelectionOptsObject(optsOrPayload)) {
    return {
      vars: {
        args: optsOrPayload.args ?? {},
        thisValue: optsOrPayload.thisValue ?? {},
        env: optsOrPayload.env ?? defaultPubSubEnv(),
        context: optsOrPayload.context,
      },
    };
  }
  // Legacy one-arg: first argument is the payload (`$this` = payload).
  return {
    vars: {
      args: {},
      thisValue: optsOrPayload,
      env: defaultPubSubEnv(),
      context: undefined,
    },
  };
}

/**
 * Apply a pubsub JSONSelection `selection` string to a bus / field payload.
 * Always reads typed opts fields directly — never runs the legacy one-arg
 * payload discriminator (extra metadata keys like `info` must not drop `env`).
 */
export function applyPubSubSelection(
  selection: string,
  payload: unknown,
  opts: PubSubSelectionOpts = {},
): unknown {
  return applySelection(selection, payload, {
    vars: {
      args: opts.args ?? {},
      thisValue: opts.thisValue ?? {},
      env: opts.env ?? defaultPubSubEnv(),
      context: opts.context,
    },
  });
}
