import { CanonicalApiException } from '../auth/auth.service';
import { uuid } from '../carrier-accounts/carrier-account-input';
import { type LiveQuoteRequest, liveQuoteInput } from '../quotes/quote-input';

const SERVICE_CODE = /^[A-Za-z0-9_-]{1,32}$/;
const CAPTURE_KEY = /^[\x21-\x7E]{1,128}$/;
const OWN = ['carrier_account_id', 'service_code'];
const LIST_FILTERS = ['service_codes', 'account_ids'];

/** Field names only: submitted values never enter the error. */
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu chọn giá không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

export interface QuoteSelection {
  capture_key: string;
  carrier_account_id: string;
  service_code: string;
  /** The live-quote request narrowed to the chosen account and service. */
  request: LiveQuoteRequest;
}

/** D10: the Idempotency-Key header is the capture key; one header value only. */
export function captureKey(header: unknown): string {
  if (header === undefined) invalid('Idempotency-Key', 'REQUIRED');
  if (typeof header !== 'string' || !CAPTURE_KEY.test(header)) invalid('Idempotency-Key');
  return header;
}

/**
 * D10: POST /orders/{id}/quote-snapshots body. The route part is the FEAT-QTE-01 live-quote body
 * (same checks, same field names) without its list filters; the chosen account and service are added.
 */
export function quoteSelectionInput(body: unknown, header: unknown): QuoteSelection {
  const key = captureKey(header);
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body', 'REQUIRED');
  const { carrier_account_id, service_code, ...route } = body as Record<string, unknown>;
  const filter = LIST_FILTERS.find((name) => name in route);
  if (filter) invalid(filter);
  if (carrier_account_id === undefined) invalid(OWN[0], 'REQUIRED');
  if (typeof carrier_account_id !== 'string' || !uuid.test(carrier_account_id)) invalid(OWN[0]);
  if (service_code === undefined) invalid(OWN[1], 'REQUIRED');
  if (typeof service_code !== 'string' || !SERVICE_CODE.test(service_code)) invalid(OWN[1]);
  const account = carrier_account_id.toLowerCase();
  const request = liveQuoteInput(route);
  return {
    capture_key: key,
    carrier_account_id: account,
    service_code,
    request: { ...request, service_codes: [service_code], account_ids: [account] },
  };
}
