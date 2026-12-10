import { TextEncoder } from '@whatwg-node/fetch';

export const textEncoder: TextEncoder = new TextEncoder();

export async function hashSHA256(str: string) {
  const utf8 = textEncoder.encode(str);
  const hashBuffer = await crypto.subtle.digest('SHA-256', utf8);
  let hashHex = '';
  for (const bytes of new Uint8Array(hashBuffer)) {
    hashHex += bytes.toString(16).padStart(2, '0');
  }
  return hashHex;
}
