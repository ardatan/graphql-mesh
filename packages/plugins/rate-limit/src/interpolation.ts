import type { GraphQLField, GraphQLNamedOutputType } from 'graphql';
import { process } from '@graphql-mesh/cross-helpers';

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
