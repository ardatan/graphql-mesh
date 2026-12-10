import { textEncoder } from '@graphql-mesh/hash-sha256';

export const SIGNATURE_HEADER_NAME = 'x-hive-signature-256';

export type SignatureVerificationError = 'ERR_EMPTY_BODY' | 'ERR_INVALID_SIGNATURE';

const HEX_SIGNATURE_RE = /^[0-9a-f]{64}$/;

function toBytes(input: string | Uint8Array): Uint8Array<ArrayBuffer> {
  if (typeof input === 'string') {
    return textEncoder.encode(input);
  }
  if (input.buffer instanceof ArrayBuffer) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  return copy;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | undefined {
  if (!HEX_SIGNATURE_RE.test(hex)) {
    return undefined;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function getSubtleCrypto(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto subtle API (globalThis.crypto.subtle) is required.');
  }
  return subtle;
}

function importHmacKey(secret: string, usages: Array<'sign' | 'verify'>): Promise<CryptoKey> {
  const keyBytes = textEncoder.encode(secret);
  if (keyBytes.byteLength === 0) {
    throw new Error('HMAC secret must be a non-empty string.');
  }
  return getSubtleCrypto().importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages,
  );
}

/**
 * Compute the lowercase hex HMAC-SHA256 digest of a raw request body using
 * WebCrypto (`crypto.subtle`) and the shared Hive external composition secret.
 */
export async function signHivePayload(
  rawBody: string | Uint8Array,
  secret: string,
): Promise<string> {
  const key = await importHmacKey(secret, ['sign']);
  const mac = await getSubtleCrypto().sign('HMAC', key, toBytes(rawBody));
  return bytesToHex(new Uint8Array(mac));
}

/**
 * Verify a Hive `x-hive-signature-256` header against the raw request body
 * bytes using WebCrypto HMAC-SHA256 constant-time verification before JSON parsing.
 */
export async function verifyHiveSignature(input: {
  body: string | Uint8Array;
  signature: string | undefined;
  secret: string;
}): Promise<SignatureVerificationError | undefined> {
  const verifier = createSignatureVerifier(input.secret);
  return verifier(input.body, input.signature);
}

/**
 * Create a reusable verifier that lazily imports and caches the HMAC CryptoKey
 * for a fixed secret without doing work at module startup time.
 */
export function createSignatureVerifier(
  secret: string,
): (
  body: string | Uint8Array,
  signature: string | undefined,
) => Promise<SignatureVerificationError | undefined> {
  let keyPromise: Promise<CryptoKey> | undefined;

  return async (body, signature) => {
    const bodyBytes = toBytes(body);
    if (bodyBytes.byteLength === 0) {
      return 'ERR_EMPTY_BODY';
    }

    if (!signature) {
      return 'ERR_INVALID_SIGNATURE';
    }

    const sigBytes = hexToBytes(signature);
    if (!sigBytes) {
      return 'ERR_INVALID_SIGNATURE';
    }

    keyPromise ||= importHmacKey(secret, ['verify']);
    const key = await keyPromise;
    const valid = await getSubtleCrypto().verify('HMAC', key, sigBytes, bodyBytes);
    return valid ? undefined : 'ERR_INVALID_SIGNATURE';
  };
}
