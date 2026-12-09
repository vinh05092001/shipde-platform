import { capabilityErrorFields } from '../auth/shop-entitlement';
import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { formatStructuredLog } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { correlationOf, sendJson } from './shipment-draft-http';

type FieldError = { field: string; code: string; message?: string };
type Payload = {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: FieldError[];
  draft_id?: string;
  current_version?: number;
  price_affecting_fields?: string[];
};

const str = (value: unknown): value is string => typeof value === 'string';
/** The published conflict schemas: current_version is an integer 1..2^31-1, draft_id a UUID. */
const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 2_147_483_647;
/** FEAT-SHP-05 REQUOTE_REQUIRED: field names only (no values), from the draft content fields. */
const FIELD_NAME = /^[a-z_]{1,32}$/;
const isFieldList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((name) => str(name) && FIELD_NAME.test(name));

function fieldErrors(value: unknown): FieldError[] | null {
  if (!Array.isArray(value)) return null;
  const out: FieldError[] = [];
  for (const item of value as unknown[]) {
    const f = item as Record<string, unknown> | null;
    if (!f || typeof f !== 'object' || !str(f.field) || !str(f.code)) return null;
    if (f.message !== undefined && !str(f.message)) return null;
    out.push({ field: f.field, code: f.code, ...(str(f.message) && { message: f.message }) });
  }
  return out;
}

/**
 * Rebuilds a canonical error from known keys only: string code and message, boolean retryable,
 * optional string next_action, well-formed fields, and the draft conflict facts as the contract
 * types them (a UUID draft_id, an integer current_version >= 1). Anything malformed
 * is not canonical, so nothing unexpected (a raw message or a query) is ever forwarded.
 */
function canonical(value: unknown): Payload | null {
  if (!value || typeof value !== 'object') return null;
  const e = (value as { error?: unknown }).error as Record<string, unknown> | undefined;
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  if (!str(e.code) || !str(e.message) || typeof e.retryable !== 'boolean') return null;
  if (e.next_action !== undefined && !str(e.next_action)) return null;
  const fields = e.fields === undefined ? undefined : fieldErrors(e.fields);
  if (fields === null) return null;
  if (e.draft_id !== undefined && !isUuid(e.draft_id)) return null;
  if (e.current_version !== undefined && !isVersion(e.current_version)) return null;
  const priced = e.price_affecting_fields;
  if (priced !== undefined && !isFieldList(priced)) return null;
  return {
    code: e.code,
    message: e.message,
    retryable: e.retryable,
    ...capabilityErrorFields(e.code, e.capability),
    ...(str(e.next_action) && { next_action: e.next_action }),
    ...(fields && { fields }),
    ...(isUuid(e.draft_id) && { draft_id: e.draft_id }),
    ...(isVersion(e.current_version) && { current_version: e.current_version }),
    ...(isFieldList(priced) && { price_affecting_fields: [...priced] }),
  };
}

/**
 * Canonical envelope with meta.correlation_id for every /shipment-drafts failure (D8): guard errors,
 * validation, conflicts and anything unexpected. A well-formed 4xx payload is rebuilt and passed
 * through (a 401 SESSION_INVALID always says LOGIN); any other 4xx becomes HTTP_ERROR and anything
 * else 503 SERVICE_UNAVAILABLE. Responses are written with `res.end` and `private, no-store`, so no
 * ETag is added. Production runs Nest with `logger: false`, so failures are logged with
 * console.error, and only the exception class is logged.
 */
@Catch()
export class ShipmentDraftErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<IncomingMessage>();
    const res = http.getResponse<ServerResponse>();
    const correlation_id = correlationOf(req, res);
    const send = (status: number, error: Payload) =>
      sendJson(res, status, { error, meta: { correlation_id } });
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 400 && status < 500) {
      const payload = canonical((exception as HttpException).getResponse());
      if (!payload)
        return send(status, {
          code: 'HTTP_ERROR',
          message: 'Yêu cầu không hợp lệ',
          retryable: false,
        });
      if (exception instanceof CanonicalApiException && exception.retryAfterSeconds !== undefined)
        res.setHeader('Retry-After', String(exception.retryAfterSeconds));
      // lockAndAuthorizeActor's in-transaction recheck omits next_action; the contract requires LOGIN.
      if (status === 401 && payload.code === 'SESSION_INVALID') payload.next_action = 'LOGIN';
      return send(status, payload);
    }
    const name = (exception as { constructor?: { name?: unknown } } | null)?.constructor?.name;
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Shipment draft request failed',
        correlationId: correlation_id,
        metadata: { error: str(name) ? name : typeof exception },
      })
    );
    return send(503, {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Không thể xử lý bản nháp vận đơn lúc này, vui lòng thử lại',
      retryable: true,
      next_action: 'RETRY',
    });
  }
}
