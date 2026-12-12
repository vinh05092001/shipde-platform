import { authRefusalDetails, refusalDetails, quoteRefusalMessage } from '../quotes/quote-refusal';
import { record } from '../ghn/ghn-client';
import { boundedText } from '../tracking-poll/ghn-tracking-answer';

export type ViettelFetch = (url: string, init: RequestInit) => Promise<Response>;
export type ViettelReply =
  | { kind: 'OK'; data: unknown; message: unknown }
  | { kind: 'REFUSED'; message: unknown }
  | { kind: 'AUTH'; refusal_message?: string }
  | { kind: 'INVALID' | 'RATE_LIMITED' | 'UNAVAILABLE' };

export async function requestViettel(
  origin: string,
  send: ViettelFetch,
  token: string,
  path: string,
  signal: AbortSignal,
  body?: Record<string, unknown>
): Promise<ViettelReply> {
  signal.throwIfAborted();
  const res = await send(origin + '/v2/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Token: token, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal,
    redirect: 'error',
  });
  const quote = path === 'order/getPrice' || path === 'order/getPriceAll';
  if (quote && (res.status === 401 || res.status === 403))
    return { kind: 'AUTH', ...(await authRefusalDetails(res, 'message', [token])) };
  if (![200, 400, 422].includes(res.status)) {
    await res.body?.cancel();
    if (res.status === 401 || res.status === 403) return { kind: 'AUTH' };
    return { kind: res.status === 429 ? 'RATE_LIMITED' : 'UNAVAILABLE' };
  }
  const text = await boundedText(res);
  if (!text) return { kind: 'INVALID' };
  signal.throwIfAborted();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: 'INVALID' };
  }
  const { status, error, data, message } = record(parsed);
  if (status === 401 || status === 403)
    return { kind: 'AUTH', ...(quote && refusalDetails(message, [token])) };
  if (status === 429) return { kind: 'RATE_LIMITED' };
  if (error === true && (status === 400 || status === 422)) {
    return { kind: 'REFUSED', message: quote ? quoteRefusalMessage(message, [token]) : message };
  }
  // Inspect decoded strings too: provider errors can echo headers using JSON escapes.
  if (JSON.stringify(parsed).includes(JSON.stringify(token).slice(1, -1)))
    return { kind: 'INVALID' };
  if (res.ok && path === 'order/getPriceAll' && Array.isArray(parsed))
    return { kind: 'OK', data: parsed, message: null };
  return res.ok && status === 200 && error === false
    ? { kind: 'OK', data, message }
    : { kind: 'INVALID' };
}
