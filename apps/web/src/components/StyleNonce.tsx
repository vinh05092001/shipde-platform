'use client';

import { setNonce } from 'get-nonce';

/**
 * Hands the request's CSP nonce to `get-nonce`, which react-style-singleton (the scroll lock under
 * the Radix dialogs, sheets, menus and selects) reads when it injects its <style> element. Without
 * it the production `style-src 'nonce-…'` policy refuses that style.
 */
export function StyleNonce({ nonce }: { nonce?: string }) {
  if (typeof window !== 'undefined' && nonce) setNonce(nonce);
  return null;
}
