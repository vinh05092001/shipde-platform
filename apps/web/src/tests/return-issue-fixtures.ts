// FEAT-RET-06 Slice B: published answers of listReturnIssueCases and openReturnIssueCase.
export const RETURN_ID = '00000000-0000-4000-8000-0000000000a1';
export const OTHER_RETURN = '00000000-0000-4000-8000-0000000000a2';
export const CASE_ID = '00000000-0000-4000-8000-0000000000c1';
export const EVIDENCE_ID = '00000000-0000-4000-8000-0000000000e1';
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';

export const evidence = (extra: object = {}) => ({
  id: EVIDENCE_ID,
  mime_type: 'image/png',
  file_size: 2048,
  checksum_sha256: 'a'.repeat(64),
  status: 'ACTIVE',
  uploaded_at: '2026-12-04T01:00:00.000Z',
  ...extra,
});

export const detail = (extra: object = {}) => ({
  id: CASE_ID,
  return_id: RETURN_ID,
  issue_type: 'DAMAGED',
  waybill: 'GHN123456',
  opened_by: '00000000-0000-4000-8000-0000000000b1',
  opened_at: '2026-12-04T02:00:00Z',
  discrepancy: {
    id: '00000000-0000-4000-8000-0000000000d1',
    type: 'R1_RETURN_GOODS',
    status: 'OPEN',
    amount: 0,
    resolved_at: null,
  },
  evidence: [evidence()],
  ...extra,
});

export const listBody = (data: unknown[] = [detail()], top: object = {}) => ({
  success: true,
  data,
  meta: { correlation_id: 'corr-list' },
  ...top,
});

export const caseBody = (extra: object = {}) => ({
  success: true,
  data: {
    id: CASE_ID,
    return_id: RETURN_ID,
    discrepancy_id: '00000000-0000-4000-8000-0000000000d1',
    issue_type: 'DAMAGED',
    waybill: 'GHN123456',
    evidence_attachment_ids: [EVIDENCE_ID],
    opened_by: '00000000-0000-4000-8000-0000000000b1',
    opened_at: '2026-12-04T02:00:00Z',
    ...extra,
  },
  meta: { correlation_id: 'corr-open' },
});

export const errorBody = (code: string) => ({
  error: { code, message: SERVER_TEXT, retryable: false },
  meta: { correlation_id: `corr-${code}` },
});
