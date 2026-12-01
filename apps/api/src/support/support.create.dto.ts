import { CanonicalApiException } from '../auth/auth.service';
import { isUuid, supportContexts } from './support.query';

const fields = new Set(['subject', 'description', 'context_type', 'context_id']);

function invalid(): never {
  throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Nội dung yêu cầu hỗ trợ không hợp lệ');
}

function ticketText(value: unknown, min: number, max: number) {
  if (typeof value !== 'string' || [...value.trim()].length < min || [...value].length > max)
    return invalid();
  return value;
}

export function ticketInput(raw: unknown) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some((key) => !fields.has(key))
  )
    return invalid();
  const body = raw as Record<string, unknown>;
  const context_type = supportContexts.find(
    (type) => type === (body.context_type === undefined ? 'NONE' : body.context_type)
  );
  if (!context_type) return invalid();
  const context_id = body.context_id ?? null;
  if (
    context_type === 'NONE'
      ? context_id !== null
      : typeof context_id !== 'string' || !isUuid(context_id)
  )
    return invalid();
  return {
    subject: ticketText(body.subject, 5, 200),
    description: ticketText(body.description, 10, 5000),
    context_type,
    context_id: context_id as string | null,
  };
}

export function createKey(key: unknown): string {
  if (typeof key !== 'string' || key.length < 16 || key.length > 128 || !key.trim())
    return invalid();
  return key;
}
