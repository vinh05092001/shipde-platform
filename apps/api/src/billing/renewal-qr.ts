import { CanonicalApiException } from '../auth/auth.service';
import { conflict } from './renewal.service';

// URL comes only from server-built intent instructions. Keep the console's existing image CSP.
export async function renewalQr(url: string | undefined, get = fetch) {
  if (!url) return conflict();
  try {
    const res = await get(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!res.ok || !res.body || res.headers.get('content-type')?.split(';')[0] !== 'image/png')
      throw new Error();
    const reader = res.body.getReader(),
      chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 512 * 1024) {
        await reader.cancel();
        throw new Error();
      }
      chunks.push(value);
    }
    const png = Buffer.concat(chunks);
    if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error();
    return 'data:image/png;base64,' + png.toString('base64');
  } catch {
    throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Chưa tải được mã VietQR', true);
  }
}
