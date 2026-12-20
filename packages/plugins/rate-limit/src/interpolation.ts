import type { GraphQLField, GraphQLNamedOutputType } from 'graphql';
import { process } from '@graphql-mesh/cross-helpers';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';

export function defaultIdentify(context: any = {}): string {
  return (
    context?.headers?.authorization ||
    context?.request?.headers?.get?.('authorization') ||
    context?.req?.socket?.remoteAddress ||
    context?.req?.connection?.remoteAddress ||
    context?.req?.ip ||
    context?.request?.headers?.get?.('x-forwarded-for') ||
    context?.headers?.['x-forwarded-for'] ||
    context?.headers?.host ||
    'unknown'
  );
}

const PARENT_KEY = /^(?:\$this|this|root)(?:[.[\->]|$)/;
const ARGS_KEY = /^(?:\$args|args)(?:[.[\->]|$)/;

function interpolationKeys(template: string): string[] {
  const keys: string[] = [];
  for (const rule of stringInterpolator.parseRules(template) as Array<{
    key: string;
    fallbackRight?: string;
  }>) {
    keys.push(rule.key);
    if (rule.fallbackRight) {
      keys.push(...stringInterpolator.collectFallbackSelectionKeys(rule.fallbackRight));
    }
  }
  return keys;
}

/** True when a Mesh template reads the GraphQL parent (`$this`, `this`, or `root`). */
export function templateUsesParent(template: string | undefined): boolean {
  if (!template) {
    return false;
  }
  return interpolationKeys(template).some(key => PARENT_KEY.test(key));
}

/** True when a Mesh template reads field arguments (`$args` or `args`). */
export function templateUsesArgs(template: string | undefined): boolean {
  if (!template) {
    return false;
  }
  return interpolationKeys(template).some(key => ARGS_KEY.test(key));
}

/** Argument names a Mesh template reads, or undefined when the name is not static. */
export function templateArgumentNames(template: string | undefined): string[] | undefined {
  if (!template) {
    return [];
  }
  const names: string[] = [];
  for (const key of interpolationKeys(normalizeTemplate(template))) {
    if (!ARGS_KEY.test(key)) {
      continue;
    }
    const match = /^(?:\$args|args)(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[(?:'|")([^'"]+)(?:'|")\])/.exec(
      key,
    );
    const name = match?.[1] ?? match?.[2];
    if (!name) {
      return undefined;
    }
    names.push(name);
  }
  return names;
}

function normalizeTemplate(template: string): string {
  const trimmed = template.trim();
  if (!trimmed || trimmed.includes('{')) {
    return trimmed;
  }
  if (trimmed.startsWith('$')) {
    return `{${trimmed}}`;
  }
  return `{${trimmed}}`;
}

export function buildInterpolatorData(
  context: any,
  args: Record<string, unknown>,
  metadata: { root?: unknown; type?: GraphQLNamedOutputType; field?: GraphQLField<any, any> },
) {
  return {
    ...metadata,
    context,
    env: process.env,
    args,
  };
}
