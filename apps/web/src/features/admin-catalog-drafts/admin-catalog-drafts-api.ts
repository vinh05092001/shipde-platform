import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

export type CarrierCatalogDraftInput = components['schemas']['CarrierCatalogDraftInput'];
export type CarrierCatalogDraft = components['schemas']['CarrierCatalogDraft'];
export type CarrierCatalogRevisionCounts = components['schemas']['CarrierCatalogRevisionCounts'];
export type CarrierCatalogRowKind = components['schemas']['CarrierCatalogRowKind'];
export type CarrierCatalogRowValues = components['schemas']['CarrierCatalogRowValues'];
export type CarrierCatalogRow = components['schemas']['CarrierCatalogRow'];

export type CatalogDraftApiResult<T> =
  | { ok: true; data: T; correlationId: string | null }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; code: string | null; correlationId: string | null }
  | { ok: false; kind: 'not_found'; correlationId: string | null }
  | {
      ok: false;
      kind: 'validation' | 'conflict' | 'too_large' | 'server' | 'network';
      code: string | null;
      correlationId: string | null;
    };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const ROW_KINDS: readonly CarrierCatalogRowKind[] = [
  'carriers',
  'services',
  'statuses',
  'fee-components',
  'mappings',
];

const REVISION_RE = /^CATALOG-(\d{4})-(\d{2})-(\d{2})$/;
const isUuidString = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function isRowKind(v: unknown): v is CarrierCatalogRowKind {
  return typeof v === 'string' && (ROW_KINDS as readonly string[]).includes(v);
}

export function isValidCatalogRevision(revision: string): boolean {
  const match = REVISION_RE.exec(revision);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export function validateCreateDraftInput(revision: string): string | null {
  const trimmed = revision.trim();
  if (!isValidCatalogRevision(trimmed)) {
    return 'Mã phiên bản nháp phải theo định dạng CATALOG-YYYY-MM-DD với ngày lịch hợp lệ (VD: CATALOG-2026-12-15).';
  }
  return null;
}

export function validateRowEditInput(input: {
  revision: string;
  kind: CarrierCatalogRowKind;
  rowId: string;
  values: CarrierCatalogRowValues;
}): string | null {
  if (!isValidCatalogRevision(input.revision.trim())) {
    return 'Mã phiên bản nháp phải theo định dạng CATALOG-YYYY-MM-DD hợp lệ.';
  }
  if (!isRowKind(input.kind)) {
    return 'Loại dòng danh mục không hợp lệ.';
  }
  if (!isUuidString(input.rowId.trim())) {
    return 'Mã dòng danh mục không đúng định dạng.';
  }
  const keys = Object.keys(input.values);
  if (keys.length === 0) {
    return 'Cần cung cấp ít nhất một trường chỉnh sửa hợp lệ cho dòng này.';
  }
  if (input.kind === 'mappings') {
    if (input.values.disposition !== 'MAPPED' && input.values.disposition !== 'UNMAPPED') {
      return 'Dòng mappings bắt buộc chọn disposition là MAPPED hoặc UNMAPPED.';
    }
    if (input.values.disposition === 'UNMAPPED' && input.values.canonical_code !== null) {
      return 'Khi disposition là UNMAPPED thì canonical_code phải để trống (null).';
    }
    if (
      input.values.disposition === 'MAPPED' &&
      (typeof input.values.canonical_code !== 'string' || !input.values.canonical_code.trim())
    ) {
      return 'Khi disposition là MAPPED bắt buộc nhập canonical_code hợp lệ.';
    }
  }
  return null;
}

export function decodeCounts(raw: unknown): CarrierCatalogRevisionCounts {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'carriers',
      'services',
      'statuses',
      'fee_components',
      'mappings',
      'unmapped_mappings',
    ]) ||
    !isNonNegInt(raw.carriers) ||
    !isNonNegInt(raw.services) ||
    !isNonNegInt(raw.statuses) ||
    !isNonNegInt(raw.fee_components) ||
    !isNonNegInt(raw.mappings) ||
    !isNonNegInt(raw.unmapped_mappings) ||
    raw.unmapped_mappings > raw.mappings
  ) {
    throw new Error('invalid carrier catalog counts');
  }
  return {
    carriers: raw.carriers,
    services: raw.services,
    statuses: raw.statuses,
    fee_components: raw.fee_components,
    mappings: raw.mappings,
    unmapped_mappings: raw.unmapped_mappings,
  };
}

export function decodeCatalogDraft(raw: unknown): CarrierCatalogDraft {
  if (
    !isObject(raw) ||
    !closed(raw, ['catalog_revision', 'source_revision', 'status', 'counts']) ||
    typeof raw.catalog_revision !== 'string' ||
    !isValidCatalogRevision(raw.catalog_revision) ||
    typeof raw.source_revision !== 'string' ||
    raw.source_revision.length === 0 ||
    raw.status !== 'DRAFT'
  ) {
    throw new Error('invalid carrier catalog draft');
  }
  return {
    catalog_revision: raw.catalog_revision,
    source_revision: raw.source_revision,
    status: 'DRAFT',
    counts: decodeCounts(raw.counts),
  };
}

export function decodeCatalogRow(raw: unknown): CarrierCatalogRow {
  if (
    !isObject(raw) ||
    !closed(raw, ['catalog_revision', 'kind', 'id', 'values']) ||
    typeof raw.catalog_revision !== 'string' ||
    !isValidCatalogRevision(raw.catalog_revision) ||
    !isRowKind(raw.kind) ||
    !isUuidString(raw.id) ||
    !isObject(raw.values)
  ) {
    throw new Error('invalid carrier catalog row');
  }
  const allowedValueKeys = new Set([
    'name',
    'label',
    'description',
    'is_active',
    'is_refundable',
    'vat_applicable',
    'disposition',
    'canonical_code',
  ]);
  for (const key of Object.keys(raw.values)) {
    if (!allowedValueKeys.has(key)) {
      throw new Error('unknown field in catalog row values');
    }
  }
  return {
    catalog_revision: raw.catalog_revision,
    kind: raw.kind,
    id: raw.id,
    values: raw.values as CarrierCatalogRowValues,
  };
}

async function parseDraftResponse<T>(
  response: Response,
  decodeData: (raw: unknown) => T
): Promise<CatalogDraftApiResult<T>> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    return { ok: false, kind: 'server', code: null, correlationId: null };
  }

  if (response.ok) {
    if (
      !isObject(body) ||
      !closed(body, ['data', 'meta']) ||
      !isObject(body.meta) ||
      !closed(body.meta, ['correlation_id']) ||
      typeof body.meta.correlation_id !== 'string'
    ) {
      return { ok: false, kind: 'server', code: null, correlationId: null };
    }
    const cid = body.meta.correlation_id.length > 0 ? body.meta.correlation_id : null;
    try {
      return { ok: true, data: decodeData(body.data), correlationId: cid };
    } catch {
      return { ok: false, kind: 'server', code: null, correlationId: cid };
    }
  }

  const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
  const err = isObject(body) && isObject(body.error) ? body.error : null;
  const correlationId =
    meta && typeof meta.correlation_id === 'string' && meta.correlation_id.length > 0
      ? meta.correlation_id
      : null;
  const code = err && typeof err.code === 'string' ? err.code : null;

  if (response.status === 401) return { ok: false, kind: 'unauthorized', correlationId };
  if (response.status === 403) return { ok: false, kind: 'forbidden', code, correlationId };
  if (response.status === 404) return { ok: false, kind: 'not_found', correlationId };
  if (response.status === 409) return { ok: false, kind: 'conflict', code, correlationId };
  if (response.status === 413) return { ok: false, kind: 'too_large', code, correlationId };
  if (response.status === 400) return { ok: false, kind: 'validation', code, correlationId };
  return { ok: false, kind: 'server', code, correlationId };
}

export async function createCatalogDraft(
  token: string,
  input: CarrierCatalogDraftInput,
  signal?: AbortSignal
): Promise<CatalogDraftApiResult<CarrierCatalogDraft>> {
  const url = `${API_BASE}/api/v1/admin/carrier-catalog/revisions`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
      cache: 'no-store',
      signal,
    });
    return await parseDraftResponse(response, decodeCatalogDraft);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null };
  }
}

export async function editCatalogDraftRow(
  token: string,
  revision: string,
  kind: CarrierCatalogRowKind,
  id: string,
  values: CarrierCatalogRowValues,
  signal?: AbortSignal
): Promise<CatalogDraftApiResult<CarrierCatalogRow>> {
  const url = `${API_BASE}/api/v1/admin/carrier-catalog/revisions/${encodeURIComponent(revision)}/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`;
  try {
    const response = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(values),
      cache: 'no-store',
      signal,
    });
    return await parseDraftResponse(response, decodeCatalogRow);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null };
  }
}
