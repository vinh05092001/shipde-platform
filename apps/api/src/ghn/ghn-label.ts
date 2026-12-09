import { chromium } from 'playwright-core';
import { MAX_LABEL_BYTES } from '../labels/label-carrier-gateway';
import { boundedText } from '../tracking-poll/ghn-tracking-answer';

/** Print only the issued page. The isolated renderer cannot run page scripts or load network resources. */
export async function printDocument(response: Response, code: string, signal: AbortSignal) {
  const type = response.headers.get('content-type')?.split(';')[0];
  if (type === 'application/pdf') {
    const reader = response.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_LABEL_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const pdf = Buffer.concat(chunks);
    return pdf.subarray(0, 5).toString() === '%PDF-' ? pdf : null;
  }
  if (type !== 'text/html') return null;
  const html = await boundedText(response, MAX_LABEL_BYTES);
  if (!html || signal.aborted) return null;
  const browser = await chromium.launch({
    channel: 'chrome',
    chromiumSandbox: true,
    timeout: 4000,
  });
  const close = () => {
    void browser.close().catch(() => undefined);
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    const page = await browser.newPage({
      javaScriptEnabled: false,
      offline: true,
      serviceWorkers: 'block',
    });
    let missingResource = false;
    await page.route('**/*', (route) => {
      missingResource = true;
      return route.abort();
    });
    await page.setContent(html, { timeout: 3000 });
    if (missingResource || !(await page.locator('body').innerText()).includes(code)) return null;
    if (!(await page.locator('img:visible, svg:visible').count())) return null;
    const pdf = await page.pdf({ format: 'A5', printBackground: true });
    return pdf.length <= MAX_LABEL_BYTES ? pdf : null;
  } finally {
    signal.removeEventListener('abort', close);
    await browser.close();
  }
}
