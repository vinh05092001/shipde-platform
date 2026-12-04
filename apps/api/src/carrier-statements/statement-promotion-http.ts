import type { IncomingMessage } from 'node:http';
import type { CarrierStatementPromotion } from '@shipde/contracts';
import { readAllocationBody } from '../bank-allocations/allocation-body-parser';
import { CanonicalApiException } from '../auth/auth.service';
import {
  BankBodyError,
  type BankBodyRequest,
  setBankBodyAside,
} from '../bank-statements/bank-statement-body-parser';
import { invalid, UUID } from './statement-input';
import { corrupt } from './statement-read-views';

/** Groups: prefix, import id, `/promotion` plus the rest of the target (absolute form allowed). */
const TARGET =
  /^((?:[a-z][a-z\d+.-]*:\/\/[^/?#]*)?\/api\/v1\/carrier-statements\/imports\/)([^/?#]+)(\/promotion\/?(?:[?#].*)?)$/is;
const PATH = /^\/api\/v1\/carrier-statements\/imports\/[^/]+\/promotion\/?$/i;
/** One id: anything larger is not a promotion request (D22). */
export const PROMOTION_BODY_LIMIT = 4 * 1024;

type PromotionRequest = BankBodyRequest & { path?: string };

/** D22: an undecodable import id (`%FF`) becomes a fixed unknown id: the service answers 404. */
export function rewritePromotionPath(url: string): string {
  const m = TARGET.exec(url);
  if (!m) return url;
  try {
    decodeURIComponent(m[2]);
    return url;
  } catch {
    return `${m[1]}invalid${m[3]}`;
  }
}

/**
 * D22: route reader for `POST /api/v1/carrier-statements/imports/{import_id}/promotion`, registered
 * in `applyBodyParsers` before the global JSON parser; it sets the body aside unread so the session,
 * grant and shop checks decide first.
 */
export function registerPromotionBodyParser(app: { use: (...args: any[]) => unknown }): void {
  app.use(function statementPromotionParser(req: PromotionRequest, _r: unknown, next: () => void) {
    if (req.url) req.url = rewritePromotionPath(req.url);
    const pathname = (req.url ?? '').replace(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i, '').split(/[?#]/)[0];
    if (req.method !== 'POST' || !PATH.test(pathname)) return next();
    setBankBodyAside(req, PROMOTION_BODY_LIMIT);
    next();
  });
}

/** Reads the set-aside body after authorization: canonical 400/413, the text is never echoed. */
export async function readPromotionBody(req: IncomingMessage): Promise<unknown> {
  try {
    return await readAllocationBody(req as BankBodyRequest);
  } catch (error) {
    const tooLarge = error instanceof BankBodyError && error.code === 'TOO_LONG';
    const code = tooLarge ? 'TOO_LONG' : 'INVALID_JSON';
    throw new CanonicalApiException(
      tooLarge ? 413 : 400,
      tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      'Nội dung yêu cầu không hợp lệ',
      false,
      undefined,
      [{ field: 'body', code, message: 'Nội dung yêu cầu không hợp lệ' }]
    );
  }
}

/** Strict body: exactly `{period_id}` with a UUID. */
export function promotionInput(body: unknown): { period_id: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    invalid([{ field: 'body', code: 'INVALID_TYPE', message: 'Cần một đối tượng JSON' }]);
  }
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((k) => k !== 'period_id')) {
    invalid([{ field: 'body', code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' }]);
  }
  const id = record.period_id;
  if (typeof id !== 'string' || !UUID.test(id)) {
    invalid([{ field: 'period_id', code: 'INVALID_FORMAT', message: 'Cần mã UUID' }]);
  }
  return { period_id: (id as string).toLowerCase() };
}

const KEYS = [
  'import_id',
  'revision',
  'period_id',
  'raw_source_file_id',
  'promoted_by',
  'promoted_at',
  'batches',
];
const BATCH_KEYS = [
  'settlement_batch_id',
  'external_batch_ref',
  'line_count',
  'carrier_reported_amount_vnd',
  'outcome',
  'superseded_import_id',
];
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function closed(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) corrupt();
  const v = value as Record<string, unknown>;
  const own = Object.keys(v);
  if (own.length !== keys.length || own.some((k) => !keys.includes(k))) corrupt();
  return v;
}
const uuid = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : corrupt());
const int = (v: unknown, min: number) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min ? v : corrupt();

/** D26: the stored result (already decoded by `storedJson`) checked field by field, fail closed. */
export function storedPromotion(value: unknown): CarrierStatementPromotion {
  const v = closed(value, KEYS);
  if (!Array.isArray(v.batches) || !v.batches.length) corrupt();
  if (typeof v.promoted_at !== 'string' || !ISO.test(v.promoted_at)) corrupt();
  const batches = (v.batches as unknown[]).map((item) => {
    const b = closed(item, BATCH_KEYS);
    const created = b.outcome === 'CREATED';
    if (!created && b.outcome !== 'SUPERSEDED') corrupt();
    if (typeof b.external_batch_ref !== 'string' || !b.external_batch_ref) corrupt();
    return {
      settlement_batch_id: uuid(b.settlement_batch_id),
      external_batch_ref: b.external_batch_ref as string,
      line_count: int(b.line_count, 1),
      carrier_reported_amount_vnd: int(b.carrier_reported_amount_vnd, 0),
      outcome: created ? ('CREATED' as const) : ('SUPERSEDED' as const),
      superseded_import_id: created
        ? b.superseded_import_id === null
          ? null
          : corrupt()
        : uuid(b.superseded_import_id),
    };
  });
  return {
    import_id: uuid(v.import_id),
    revision: int(v.revision, 1),
    period_id: uuid(v.period_id),
    raw_source_file_id: v.raw_source_file_id === null ? null : uuid(v.raw_source_file_id),
    promoted_by: uuid(v.promoted_by),
    promoted_at: v.promoted_at as string,
    batches,
  };
}
