import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { formatStructuredLog } from '@shipde/config';
import { logCorrelation } from '../admin-jobs/admin-jobs-exception.filter';
import { isUuid } from '../orders/order-input';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { STEP_CODES, type StepCode } from './checklist-input';
import { MAX_VERSION } from './redelivery-input';

type FieldError = { field: string; code: string; message?: string };
type Payload = {
  code: string;
  message: string;
  retryable: boolean;
  next_action?: string;
  fields?: FieldError[];
  current_version?: number;
  request_id?: string;
  missing_steps?: StepCode[];
};

const str = (value: unknown): value is string => typeof value === 'string';
const isVersion = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_VERSION;

/** A non-empty list of known checklist step codes (D12 CHECKLIST_INCOMPLETE). */
function stepList(value: unknown): StepCode[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const out = STEP_CODES.filter((code) => (value as unknown[]).includes(code));
  return out.length === value.length ? out : null;
}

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
 * Rebuilds a canonical error from known keys only (string code and message, boolean retryable,
 * optional string next_action, well-formed fields, an integer current_version, a UUID request_id,
 * known missing_steps);
 * anything else is not canonical, so no raw message or submitted value is ever forwarded.
 */
export function canonicalPayload(value: unknown): Payload | null {
  if (!value || typeof value !== 'object') return null;
  const e = (value as { error?: unknown }).error as Record<string, unknown> | undefined;
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  if (!str(e.code) || !str(e.message) || typeof e.retryable !== 'boolean') return null;
  if (e.next_action !== undefined && !str(e.next_action)) return null;
  const fields = e.fields === undefined ? undefined : fieldErrors(e.fields);
  if (fields === null) return null;
  if (e.current_version !== undefined && !isVersion(e.current_version)) return null;
  if (e.request_id !== undefined && !isUuid(e.request_id)) return null;
  const missing = e.missing_steps === undefined ? undefined : stepList(e.missing_steps);
  if (missing === null) return null;
  return {
    code: e.code,
    message: e.message,
    retryable: e.retryable,
    ...(str(e.next_action) && { next_action: e.next_action }),
    ...(fields && { fields }),
    ...(isVersion(e.current_version) && { current_version: e.current_version }),
    ...(isUuid(e.request_id) && { request_id: e.request_id }),
    ...(missing && { missing_steps: missing }),
  };
}

/**
 * Canonical envelope with meta.correlation_id for every redelivery failure (D8). A well-formed 4xx is
 * passed through (a 401 SESSION_INVALID always says LOGIN); another 4xx becomes HTTP_ERROR; anything
 * else is 503 SERVICE_UNAVAILABLE with one structured log line naming only the error class (a
 * non-UUID client correlation id is withheld). Written with `res.end` and `private, no-store`.
 */
@Catch()
export class RedeliveryFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<IncomingMessage>();
    const res = http.getResponse<ServerResponse>();
    const correlation_id = correlationOf(req, res);
    const send = (status: number, error: Payload) =>
      sendJson(res, status, { error, meta: { correlation_id } });
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 400 && status < 500) {
      const payload = canonicalPayload((exception as HttpException).getResponse());
      if (!payload)
        return send(status, {
          code: 'HTTP_ERROR',
          message: 'Yêu cầu không hợp lệ',
          retryable: false,
        });
      if (status === 401 && payload.code === 'SESSION_INVALID') payload.next_action = 'LOGIN';
      return send(status, payload);
    }
    const name = (exception as { constructor?: { name?: unknown } } | null)?.constructor?.name;
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Exception redelivery request failed',
        correlationId: logCorrelation(correlation_id),
        metadata: { error: str(name) ? name : typeof exception },
      })
    );
    return send(503, {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Không thể ghi nhận yêu cầu giao lại lúc này, vui lòng thử lại',
      retryable: true,
      next_action: 'RETRY',
    });
  }
}
