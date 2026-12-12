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
function selectionFields(body: unknown, header: unknown) {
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
  return { route, account, service_code, key };
}

export function selectionCommand(body: unknown, header: unknown) {
  const fields = selectionFields(body, header);
  const { route, account, service_code, key } = fields;
  if (!('draft_id' in route)) return routeSelection(fields);
  if (Object.keys(route).some((k) => k !== 'draft_id' && k !== 'version')) invalid('body');
  if (typeof route.draft_id !== 'string' || !uuid.test(route.draft_id)) invalid('draft_id');
  if (
    typeof route.version !== 'number' ||
    !Number.isSafeInteger(route.version) ||
    route.version < 1 ||
    route.version > 2147483647
  )
    invalid('version');
  return {
    carrier_account_id: account,
    service_code,
    capture_key: key,
    ref: { draft_id: route.draft_id.toLowerCase(), version: route.version },
  };
}

export function quoteSelectionInput(body: unknown, header: unknown): QuoteSelection {
  return routeSelection(selectionFields(body, header));
}
function routeSelection({
  route,
  account,
  service_code,
  key,
}: ReturnType<typeof selectionFields>): QuoteSelection {
  const request = liveQuoteInput(route);
  return {
    capture_key: key,
    carrier_account_id: account,
    service_code,
    request: { ...request, service_codes: [service_code], account_ids: [account] },
  };
}
