import { UUID } from './api';

export function ghnCallbackUrl(base: string | undefined, accountId: string): string | null {
  if (!base || !UUID.test(accountId)) return null;
  try {
    const url = new URL(base);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
      return null;
    }
    url.pathname = `${url.pathname.replace(/\/+$/, '')}/api/v1/carrier-webhooks/ghn/${accountId.toLowerCase()}`;
    return url.href;
  } catch {
    return null;
  }
}

export async function deriveGhnAuthorization(secretHex: string, version: number): Promise<string> {
  // Match the receiving route's v1..v999999 and 32-byte hex key contract.
  if (
    !/^[0-9a-f]{64}$/i.test(secretHex) ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > 999999
  ) {
    throw new Error('Invalid GHN callback input');
  }
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Web Crypto unavailable');
  const bytes = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(secretHex.slice(2 * i, 2 * i + 2), 16);
  }
  let key: CryptoKey;
  try {
    key = await subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  } finally {
    bytes.fill(0);
  }
  const signature = await subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode('shipde:ghn:native-status-callback:v1')
  );
  const hex = Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
  return `Bearer v${version}.${hex}`;
}
