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
