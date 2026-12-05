// FEAT-CAS-04 Slice B: shared fixtures of the case periods web unit tests.
import { FINDING } from './finding-case-fixtures';

export const CASE_ID = '22222222-2222-4222-8222-222222222222';
export const SHOWN = { id: CASE_ID, finding_id: FINDING };
export const ACTOR = '33333333-3333-4333-8333-333333333333';

export const link = (period: string) => ({
  period,
  carried_by: ACTOR,
  carried_at: '2026-12-04T03:15:00.000Z',
});

export const periodsBody = (carried: string[] = [], overrides: Record<string, unknown> = {}) => ({
  data: {
    case_id: CASE_ID,
    finding_id: FINDING,
    origin_period: '2026-11',
    periods: carried.map(link),
    ...overrides,
  },
  meta: { correlation_id: 'corr-ok' },
});

export const refusalBody = (code: string) => ({
  error: {
    code: 'VALIDATION_ERROR',
    message: 'internal detail: relation finding_case_periods',
    retryable: false,
    fields: [{ field: 'period', code, message: 'internal detail' }],
  },
  meta: { correlation_id: `corr-${code}` },
});
