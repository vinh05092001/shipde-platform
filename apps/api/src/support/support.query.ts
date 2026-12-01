import { CanonicalApiException } from '../auth/auth.service';

const statuses = ['OPEN', 'IN_PROGRESS', 'WAITING_FOR_SHOP', 'RESOLVED'] as const;
export const supportContexts = [
  'NONE',
  'ORDER',
  'SHIPMENT',
  'STATEMENT',
  'CLAIM',
  'DISCREPANCY',
] as const;

export function isUuid(value: string) {
  return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
}

function invalid(): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tham số tra cứu yêu cầu hỗ trợ không hợp lệ'
  );
}

function filter<T extends string>(value: unknown, choices: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  return choices.find((option) => option === value) ?? invalid();
}

function integer(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return invalid();
  const n = Number(value);
  return n >= min && n <= max ? n : invalid();
}

export function supportListQuery(query: Record<string, unknown>) {
  return {
    status: filter(query.status, statuses),
    context_type: filter(query.context_type, supportContexts),
    limit: integer(query.limit, 20, 1, 100),
    offset: integer(query.offset, 0, 0, 2147483647),
  };
}

export type SupportListQuery = ReturnType<typeof supportListQuery>;
