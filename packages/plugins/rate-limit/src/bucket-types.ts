import type { MaybePromise } from '@whatwg-node/promise-helpers';

export type RateLimitChargeReceipt = {
  cacheKey: string;
  bucket: string;
  windowMs: number;
  timestamp: number;
  cost: number;
  members?: string[];
  idempotencyKey?: string;
  pendingId?: string;
  chargeId?: string;
  refundFailed?: boolean;
  refunded?: boolean;
  finalized?: boolean;
};

export type RateLimitCheckOptions = {
  message?: string;
  window?: string;
  max?: number;
  identityArgs?: readonly string[];
  arrayLengthField?: string;
  readOnly?: boolean;
  uncountRejected?: boolean;
  onCharge?: (receipt: RateLimitChargeReceipt) => void;
  // GraphQL execution context that owns this request's pending receipts.
  executionContext?: unknown;
};

export type RateLimitLimiter = RateLimitCheckFn & {
  refund: (receipt: RateLimitChargeReceipt) => Promise<void>;
  releasePending: (receipts: readonly RateLimitChargeReceipt[]) => Promise<void>;
  refreshPending: (receipts: readonly RateLimitChargeReceipt[]) => Promise<void>;
  finalizePending: (receipts: readonly RateLimitChargeReceipt[]) => Promise<void>;
};

export type RateLimitCheckFn = (
  fieldName: string,
  params: { args: Record<string, unknown>; context: string },
  options: RateLimitCheckOptions,
) => MaybePromise<string | undefined>;
