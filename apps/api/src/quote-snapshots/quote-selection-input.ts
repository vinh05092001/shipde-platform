import { CanonicalApiException } from '../auth/auth.service';
import { uuid } from '../carrier-accounts/carrier-account-input';
import { type LiveQuoteRequest, liveQuoteInput } from '../quotes/quote-input';

const SERVICE_CODE = /^[A-Za-z0-9_-]{1,32}$/;
const CAPTURE_KEY = /^[\x21-\x7E]{1,128}$/;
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

interface QuoteConfirmation {
  capture_key: string;
  carrier_account_id: string;
  service_code: string;
  total_fee_vnd: number;
}

export interface QuoteSelection extends QuoteConfirmation {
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
  const { carrier_account_id, service_code, total_fee_vnd, ...route } = body as Record<
    string,
    unknown
  >;
  const filter = LIST_FILTERS.find((name) => name in route);
  if (filter) invalid(filter);
  if (carrier_account_id === undefined) invalid('carrier_account_id', 'REQUIRED');
  if (typeof carrier_account_id !== 'string' || !uuid.test(carrier_account_id))
    invalid('carrier_account_id');
  if (service_code === undefined) invalid('service_code', 'REQUIRED');
  if (typeof service_code !== 'string' || !SERVICE_CODE.test(service_code)) invalid('service_code');
  if (total_fee_vnd === undefined) invalid('total_fee_vnd', 'REQUIRED');
  if (
    typeof total_fee_vnd !== 'number' ||
    !Number.isSafeInteger(total_fee_vnd) ||
    total_fee_vnd < 0
  )
    invalid('total_fee_vnd');
  const confirmation: QuoteConfirmation = {
    capture_key: key,
    carrier_account_id: carrier_account_id.toLowerCase(),
    service_code,
    total_fee_vnd,
  };
  return { route, confirmation };
}

export function selectionCommand(body: unknown, header: unknown) {
  const fields = selectionFields(body, header);
  const { route, confirmation } = fields;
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
    ...confirmation,
    ref: { draft_id: route.draft_id.toLowerCase(), version: route.version },
  };
}

export function quoteSelectionInput(body: unknown, header: unknown): QuoteSelection {
  return routeSelection(selectionFields(body, header));
}
function routeSelection({
  route,
  confirmation,
}: ReturnType<typeof selectionFields>): QuoteSelection {
  const request = liveQuoteInput(route);
  return {
    ...confirmation,
    request: {
      ...request,
      service_codes: [confirmation.service_code],
      account_ids: [confirmation.carrier_account_id],
    },
  };
}
