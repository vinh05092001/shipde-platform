// FEAT-CAS-01 Slice B: shared fixtures of the finding case web unit tests.
export const FINDING = '11111111-1111-4111-8111-111111111111';
export const OWNER = { token: 'session-token', merchantId: 'shop-a' };

export const caseData = (overrides: Record<string, unknown> = {}) => ({
  id: '22222222-2222-4222-8222-222222222222',
  finding_id: FINDING,
  status: 'SUSPECTED',
  suspected_vnd: 1250000,
  verified_vnd: null,
  accepted_vnd: null,
  received_vnd: null,
  opened_by: '33333333-3333-4333-8333-333333333333',
  opened_at: '2026-12-04T03:15:00.000Z',
  finding: {
    type: 'D1_WEIGHT',
    status: 'OPEN',
    tracking_code: 'GHN123456',
    shipment_id: '44444444-4444-4444-8444-444444444444',
  },
  ...overrides,
});

export const caseBody = (overrides: Record<string, unknown> = {}, correlation = 'corr-ok') => ({
  data: caseData(overrides),
  meta: { correlation_id: correlation },
});

export const errorBody = (code: string) => ({
  error: { code, message: 'internal detail: relation finding_cases', retryable: false },
  meta: { correlation_id: `corr-${code}` },
});
