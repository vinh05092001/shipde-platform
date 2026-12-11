import { sessionFetch as fetch } from '@/lib/session-transport';
import {
  AUDIT_PAGE_SIZE,
  type AuditEntry,
  type AuditPage,
  decodePage,
  isDateTime,
  validFilter,
} from '@/features/audit-log/api';
import { isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type { AuditEntry, AuditPage };
export { AUDIT_PAGE_SIZE };

export interface SupportAuditFilters {
  entityType: string | null;
  action: string | null;
  from: string | null;
  to: string | null;
}

export type SupportAuditFilterField = 'entity_type' | 'action' | 'from' | 'to';

export interface SupportAuditDraft {
  entity_type: string;
  action: string;
  from: string;
  to: string;
}

export type FilterValidationResult =
  | { ok: true; filters: SupportAuditFilters }
  | { ok: false; invalidFields: SupportAuditFilterField[]; rangeInverted: boolean };

export type SupportAuditResult =
  | { kind: 'ok'; page: AuditPage }
  | { kind: 'unauthorized'; correlationId: string | null }
  | { kind: 'consent_required'; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'invalid_shop'; correlationId: null }
  | { kind: 'invalid_filter'; correlationId: string | null }
  | { kind: 'invalid_page'; correlationId: string | null }
  | { kind: 'unavailable'; correlationId: string | null };

export const EMPTY_SUPPORT_AUDIT_FILTERS: SupportAuditFilters = {
  entityType: null,
  action: null,
  from: null,
  to: null,
};

/** datetime-local omits the zone and omits seconds when they are zero. */
function vietnamDateTime(local: string): string | null {
  const seconds = local.length === 16 ? `${local}:00` : local;
  const instant = `${seconds}+07:00`;
  return seconds.length === 19 && isDateTime(instant) ? instant : null;
}

export function validateSupportAuditFilters(draft: SupportAuditDraft): FilterValidationResult {
  const entityType = draft.entity_type.trim();
  const action = draft.action.trim();
  const from = vietnamDateTime(draft.from);
  const to = vietnamDateTime(draft.to);

  const invalidFields: SupportAuditFilterField[] = [];
  if (entityType !== '' && !validFilter(entityType, 'entity_type')) {
    invalidFields.push('entity_type');
  }
  if (action !== '' && !validFilter(action, 'action')) {
    invalidFields.push('action');
  }
  if (draft.from && !from) {
    invalidFields.push('from');
  }
  if (draft.to && !to) {
    invalidFields.push('to');
  }

  const rangeInverted = from !== null && to !== null && to <= from;
  if (rangeInverted) invalidFields.push('to');

  if (invalidFields.length > 0) {
    return { ok: false, invalidFields, rangeInverted };
  }

  return {
    ok: true,
    filters: {
      entityType: entityType || null,
      action: action || null,
      from,
      to,
    },
  };
}

export function buildSupportAuditQuery(
  filters: SupportAuditFilters,
  cursor: string | null
): URLSearchParams {
  const params = new URLSearchParams({ limit: String(AUDIT_PAGE_SIZE) });
  if (filters.entityType) params.set('entity_type', filters.entityType);
  if (filters.action) params.set('action', filters.action);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (cursor) params.set('cursor', cursor);
  return params;
}

function readSafeHeaderCorrelation(response: Response): string | null {
  const header = response.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

function readCorrelation(response: Response, body: unknown): string | null {
  if (isObject(body) && isObject(body.meta)) {
    const corr = body.meta.correlation_id;
    if (typeof corr === 'string' && SAFE_ID.test(corr)) return corr;
  }
  return readSafeHeaderCorrelation(response);
}

function readErrorCode(body: unknown): string | null {
  if (!isObject(body) || !isObject(body.error)) return null;
  return typeof body.error.code === 'string' ? body.error.code : null;
}

export function mergeAuditItems(existing: AuditEntry[], incoming: AuditEntry[]): AuditEntry[] {
  const seen = new Set(existing.map((entry) => entry.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

export async function fetchSupportAuditLogs(
  token: string,
  merchantId: string,
  filters: SupportAuditFilters,
  cursor: string | null,
  signal?: AbortSignal
): Promise<SupportAuditResult> {
  const shopId = merchantId.trim();
  if (!isUuid(shopId)) {
    return { kind: 'invalid_shop', correlationId: null };
  }

  let response: Response;
  try {
    const query = buildSupportAuditQuery(filters, cursor);
    response = await fetch(
      `${API_BASE}/api/v1/admin/shops/${encodeURIComponent(shopId)}/audit-logs?${query}`,
      {
        cache: 'no-store',
        signal,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
      }
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: 'unavailable', correlationId: null };
  }

  const body: unknown = await response.json().catch(() => null);
  const correlationId = readCorrelation(response, body);

  if (response.status === 401) {
    return { kind: 'unauthorized', correlationId };
  }

  if (response.status === 403) {
    const code = readErrorCode(body);
    if (code === 'SUPPORT_ACCESS_REQUIRED') {
      return { kind: 'consent_required', correlationId };
    }
    return { kind: 'forbidden', correlationId };
  }

  if (response.status === 200) {
    const page = decodePage(body);
    if (page) return { kind: 'ok', page };
    return { kind: 'unavailable', correlationId };
  }

  if (response.status === 400) {
    return { kind: cursor ? 'invalid_page' : 'invalid_filter', correlationId };
  }

  return { kind: 'unavailable', correlationId };
}
