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

/**
 * JSONSelection extras for pubsub `selection` (publish payload or subscribe
 * resolve). Selection root (`$` / bare paths) is the bus payload / field result.
 * `$this` is the GraphQL parent, matching `@connect` (not the payload).
 *
 * New form: `pubSubSelectionExtras({ thisValue, args, context, env })`.
 * Legacy form still accepted: `pubSubSelectionExtras(payload, { args, context, env })`
 * where `$this` was the payload and `env` came from the second argument — so an
 * explicit empty/allowlisted `env` is not silently replaced by `process.env`.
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
  const opts = (optsOrPayload ?? {}) as PubSubSelectionOpts;
  return {
    vars: {
      args: opts.args ?? {},
      thisValue: opts.thisValue ?? {},
      env: opts.env ?? defaultPubSubEnv(),
      context: opts.context,
    },
  };
}

/** Apply a pubsub JSONSelection `selection` string to a bus / field payload. */
export function applyPubSubSelection(
  selection: string,
  payload: unknown,
  opts?: PubSubSelectionOpts,
): unknown {
  return applySelection(selection, payload, pubSubSelectionExtras(opts));
}
