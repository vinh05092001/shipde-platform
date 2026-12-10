import { sessionFetch as fetch } from '@/lib/session-transport';
import type { components } from '@shipde/contracts';
import { closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';
import {
  CASE_STATES,
  FINDING_STATUSES,
  FINDING_TYPES,
} from '@/features/finding-cases/finding-case-api';

export type FindingCase = components['schemas']['FindingCase'];
export type FindingCaseRecovery = components['schemas']['FindingCaseRecovery'];
export type FindingCaseRecoveries = components['schemas']['FindingCaseRecoveries'];
export type FindingCaseRecoveryRequest = components['schemas']['FindingCaseRecoveryRequest'];

export type CaseRecoveriesApiResult =
  | {
      ok: true;
      data: FindingCaseRecoveries;
      replayed: boolean;
      correlationId: string | null;
    }
  | { ok: false; kind: 'unauthorized'; correlationId: string | null }
  | { ok: false; kind: 'forbidden'; code: string | null; correlationId: string | null }
  | { ok: false; kind: 'not_found'; code: string | null; correlationId: string | null }
  | {
      ok: false;
      kind: 'validation' | 'conflict' | 'too_large' | 'server' | 'network';
      code: string | null;
      correlationId: string | null;
    };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

const isUuidString = (v: unknown): v is string => typeof v === 'string' && isUuid(v);
const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isPosInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const isLevel = (v: unknown): v is number | null => v === null || isNonNegInt(v);
const isIsoDateTime = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 20 && !Number.isNaN(Date.parse(v));

function isCaseState(v: unknown): v is FindingCase['status'] {
  return typeof v === 'string' && (CASE_STATES as readonly string[]).includes(v);
}

function isFindingType(v: unknown): v is FindingCase['finding']['type'] {
  return typeof v === 'string' && (FINDING_TYPES as readonly string[]).includes(v);
}

function isFindingStatus(v: unknown): v is FindingCase['finding']['status'] {
  return typeof v === 'string' && (FINDING_STATUSES as readonly string[]).includes(v);
}

export function validateRecoveryInput(input: {
  bankLineId: string;
  amountText: string;
}): { ok: true; body: FindingCaseRecoveryRequest } | { ok: false; error: string } {
  const bankLineId = input.bankLineId.trim();
  if (!isUuidString(bankLineId)) {
    return {
      ok: false,
      error: 'Mã dòng sao kê ngân hàng không hợp lệ. Hãy kiểm tra lại trên sao kê.',
    };
  }
  const amountRaw = input.amountText.trim();
  if (!/^[1-9][0-9]*$/.test(amountRaw)) {
    return {
      ok: false,
      error: 'Nhập số tiền thu hồi lớn hơn 0, không dùng dấu phân cách hoặc chữ cái.',
    };
  }
  const amountVnd = Number(amountRaw);
  if (!Number.isSafeInteger(amountVnd) || amountVnd < 1) {
    return { ok: false, error: 'Số tiền thu hồi quá lớn. Hãy kiểm tra lại số tiền.' };
  }
  return { ok: true, body: { bank_line_id: bankLineId, amount_vnd: amountVnd } };
}

export function decodeFindingCase(raw: unknown): FindingCase {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'id',
      'finding_id',
      'status',
      'suspected_vnd',
      'verified_vnd',
      'accepted_vnd',
      'received_vnd',
      'opened_by',
      'opened_at',
      'finding',
    ]) ||
    !isUuidString(raw.id) ||
    !isUuidString(raw.finding_id) ||
    !isCaseState(raw.status) ||
    !isNonNegInt(raw.suspected_vnd) ||
    !isLevel(raw.verified_vnd) ||
    !isLevel(raw.accepted_vnd) ||
    !isLevel(raw.received_vnd) ||
    !isUuidString(raw.opened_by) ||
    !isIsoDateTime(raw.opened_at) ||
    !isObject(raw.finding) ||
    !closed(raw.finding, ['type', 'status', 'tracking_code', 'shipment_id']) ||
    !isFindingType(raw.finding.type) ||
    !isFindingStatus(raw.finding.status) ||
    typeof raw.finding.tracking_code !== 'string' ||
    !isUuidString(raw.finding.shipment_id)
  ) {
    throw new Error('invalid finding case');
  }
  return {
    id: raw.id,
    finding_id: raw.finding_id,
    status: raw.status,
    suspected_vnd: raw.suspected_vnd,
    verified_vnd: raw.verified_vnd,
    accepted_vnd: raw.accepted_vnd,
    received_vnd: raw.received_vnd,
    opened_by: raw.opened_by,
    opened_at: raw.opened_at,
    finding: {
      type: raw.finding.type,
      status: raw.finding.status,
      tracking_code: raw.finding.tracking_code,
      shipment_id: raw.finding.shipment_id,
    },
  };
}

export function decodeFindingCaseRecovery(raw: unknown): FindingCaseRecovery {
  if (
    !isObject(raw) ||
    !closed(raw, [
      'id',
      'bank_line_id',
      'amount_vnd',
      'received_at',
      'recorded_by',
      'recorded_at',
    ]) ||
    !isUuidString(raw.id) ||
    !isUuidString(raw.bank_line_id) ||
    !isPosInt(raw.amount_vnd) ||
    !isIsoDateTime(raw.received_at) ||
    !isUuidString(raw.recorded_by) ||
    !isIsoDateTime(raw.recorded_at)
  ) {
    throw new Error('invalid finding case recovery');
  }
  return {
    id: raw.id,
    bank_line_id: raw.bank_line_id,
    amount_vnd: raw.amount_vnd,
    received_at: raw.received_at,
    recorded_by: raw.recorded_by,
    recorded_at: raw.recorded_at,
  };
}

export function decodeFindingCaseRecoveries(raw: unknown): FindingCaseRecoveries {
  if (!isObject(raw) || !closed(raw, ['case', 'recoveries']) || !Array.isArray(raw.recoveries)) {
    throw new Error('invalid finding case recoveries');
  }
  const findingCase = decodeFindingCase(raw.case);
  const recoveries = raw.recoveries.map(decodeFindingCaseRecovery);
  const sum = recoveries.reduce((acc, item) => acc + item.amount_vnd, 0);
  if (recoveries.length > 0 && findingCase.received_vnd !== sum) {
    throw new Error('received_vnd does not equal sum of recorded recoveries');
  }
  return { case: findingCase, recoveries };
}

export function includesRecovery(
  data: FindingCaseRecoveries,
  body: FindingCaseRecoveryRequest
): boolean {
  return data.recoveries.some(
    (entry) =>
      entry.bank_line_id.toLowerCase() === body.bank_line_id.toLowerCase() &&
      entry.amount_vnd === body.amount_vnd
  );
}

async function parseRecoveriesResponse(
  response: Response,
  findingId: string,
  write?: { caseId: string; body: FindingCaseRecoveryRequest }
): Promise<CaseRecoveriesApiResult> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Error status still applies when the gateway returns a non-JSON body.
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
      const data = decodeFindingCaseRecoveries(body.data);
      if (
        data.case.finding_id.toLowerCase() !== findingId.toLowerCase() ||
        (write && (data.case.id !== write.caseId || !includesRecovery(data, write.body))) ||
        (response.status !== 200 && (!write || response.status !== 201))
      ) {
        return { ok: false, kind: 'server', code: null, correlationId: cid };
      }
      return {
        ok: true,
        data,
        replayed: Boolean(write) && response.status === 200,
        correlationId: cid,
      };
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
  if (response.status === 404) return { ok: false, kind: 'not_found', code, correlationId };
  if (response.status === 409) return { ok: false, kind: 'conflict', code, correlationId };
  if (response.status === 413) return { ok: false, kind: 'too_large', code, correlationId };
  if (response.status === 400) return { ok: false, kind: 'validation', code, correlationId };
  return { ok: false, kind: 'server', code, correlationId };
}

export async function listFindingCaseRecoveries(
  token: string,
  findingId: string,
  signal?: AbortSignal
): Promise<CaseRecoveriesApiResult> {
  const url = `${API_BASE}/api/v1/findings/${encodeURIComponent(findingId)}/case/recoveries`;
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal,
    });
    return await parseRecoveriesResponse(response, findingId);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null };
  }
}

export async function recordFindingCaseRecovery(
  token: string,
  findingId: string,
  caseId: string,
  body: FindingCaseRecoveryRequest,
  signal?: AbortSignal
): Promise<CaseRecoveriesApiResult> {
  const url = `${API_BASE}/api/v1/findings/${encodeURIComponent(findingId)}/case/recoveries`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal,
    });
    return await parseRecoveriesResponse(response, findingId, { caseId, body });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return { ok: false, kind: 'network', code: null, correlationId: null };
  }
}
