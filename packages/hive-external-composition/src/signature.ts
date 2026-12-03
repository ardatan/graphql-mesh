// eslint-disable-next-line import/no-nodejs-modules
import { createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER_NAME = 'x-hive-signature-256';

export type SignatureVerificationError = 'ERR_EMPTY_BODY' | 'ERR_INVALID_SIGNATURE';

/**
 * Compute the lowercase hex HMAC-SHA256 digest of a raw request body using the
 * shared Hive external composition secret.
 */
export function signHivePayload(rawBody: string | Buffer, secret: string): string {
  const hmac = createHmac('sha256', secret);
  if (typeof rawBody === 'string') {
    hmac.update(rawBody, 'utf8');
  } else {
    hmac.update(rawBody);
  }
  return hmac.digest('hex');
}

/**
 * Verify a Hive `x-hive-signature-256` header against the raw request body
 * using a constant-time comparison before JSON parsing.
 */
export function verifyHiveSignature(input: {
  body: string | Buffer;
  signature: string | undefined;
  secret: string;
}): SignatureVerificationError | undefined {
  const { body, signature, secret } = input;

  if (!body || body.length === 0) {
    return 'ERR_EMPTY_BODY';
  }

  if (!signature) {
    return 'ERR_INVALID_SIGNATURE';
  }

  const expected = Buffer.from(signHivePayload(body, secret), 'utf8');
  const actual = Buffer.from(signature, 'utf8');

  if (actual.length !== expected.length || !timingSafeEqual(expected, actual)) {
    return 'ERR_INVALID_SIGNATURE';
  }

  return undefined;
}
