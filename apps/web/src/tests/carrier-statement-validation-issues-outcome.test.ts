import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import {
  buildValidationIssuesPath,
  loadValidationIssues,
  VALIDATION_ISSUES_PAGE_LIMIT,
  validationIssuesOutcomeOf,
} from '@/features/carrier-statements/validation-issues-api';
import { EMPTY_ISSUE_FILTER } from '@/features/carrier-statements/validation-issues-decode';
import { VALIDATION_ISSUES_MESSAGES } from '@/features/carrier-statements/validation-labels';
import { blockedIssuesPage1, IMPORT, ok } from './carrier-statement-validation-fixture';

// FEAT-IMP-02 Slice B2 (AC-IMP-02-15, AC-IMP-02-16, D20): query encoding, outcomes, session binding.
const storage = new Map<string, string>();
const events = new EventTarget();
Object.assign(globalThis, {
  window: {
    localStorage: { getItem: (k: string) => storage.get(k) ?? null },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  },
});

const OWNER = { token: 'session-token', merchantId: 'shop-a' };
const SECRET = 'raw backend diagnostic: pg_relation carrier_statement_import_lines waybill WB99999';
let sent: { url: string; init: RequestInit }[] = [];

const respond = (answer: () => Promise<Response>) => {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return answer();
  }) as typeof fetch;
};

beforeEach(() => {
  storage.clear();
  storage.set('shipde_session_ref', OWNER.token);
  storage.set('shipde_merchant', JSON.stringify({ id: OWNER.merchantId }));
  sent = [];
});

const answered = (status: number, body: unknown, header: string | null = null): SessionAnswer => ({
  outcome: 'answered',
  status,
  body,
  headerCorrelation: header,
});

const errorBody = (code: string, fields?: { field: string; code: string }[]) => ({
  error: {
    code,
    message: SECRET,
    retryable: false,
    ...(fields ? { fields } : {}),
  },
  meta: { correlation_id: `corr-${code}` },
});

const expected = {
  importId: IMPORT,
  filter: EMPTY_ISSUE_FILTER,
  limit: VALIDATION_ISSUES_PAGE_LIMIT,
};

test('AC-IMP-02-16: query path carries only closed enums, bounded limit, encoded id and opaque cursor', () => {
  assert.equal(
    buildValidationIssuesPath({ importId: IMPORT, filter: EMPTY_ISSUE_FILTER }),
    `/api/v1/carrier-statements/imports/${IMPORT}/validation/issues?limit=${VALIDATION_ISSUES_PAGE_LIMIT}`
  );
  assert.equal(
    buildValidationIssuesPath({
      importId: '../x?y',
      filter: { severity: 'BLOCKING', field: 'cod_vnd', code: 'INVALID_AMOUNT' },
      limit: 50,
      cursor: 'cur_abc-123',
    }),
    '/api/v1/carrier-statements/imports/..%2Fx%3Fy/validation/issues?severity=BLOCKING&field=cod_vnd&code=INVALID_AMOUNT&limit=50&cursor=cur_abc-123'
  );
  // Invalid cursor or out-of-range limit is never sent verbatim.
  assert.equal(
    buildValidationIssuesPath({
      importId: IMPORT,
      filter: EMPTY_ISSUE_FILTER,
      limit: 999,
      cursor: 'waybill=WB123&payer=Nguyen',
    }),
    `/api/v1/carrier-statements/imports/${IMPORT}/validation/issues?limit=${VALIDATION_ISSUES_PAGE_LIMIT}`
  );
});

test('AC-IMP-02-15: maps 200, off-contract 200, stale cursor 400, 401, 403, 404, replaced, and 5xx without server text', () => {
  const loaded = validationIssuesOutcomeOf(answered(200, ok(blockedIssuesPage1())), expected, 'f');
  assert.equal(loaded.kind, 'loaded');
  assert.equal(loaded.correlationId, 'corr-200');
  assert.equal(loaded.page?.items.length, 2);

  const offContract = validationIssuesOutcomeOf(
    answered(200, ok(blockedIssuesPage1({ import_id: '33333333-3333-4333-8333-333333333333' }))),
    expected,
    'f'
  );
  assert.deepEqual(offContract, { kind: 'unknown', correlationId: 'corr-200' });

  const staleCursor = validationIssuesOutcomeOf(
    answered(400, errorBody('VALIDATION_ERROR', [{ field: 'cursor', code: 'INVALID_CURSOR' }])),
    expected,
    'f'
  );
  assert.deepEqual(staleCursor, { kind: 'stale-cursor', correlationId: 'corr-VALIDATION_ERROR' });

  const other400 = validationIssuesOutcomeOf(
    answered(400, errorBody('VALIDATION_ERROR', [{ field: 'limit', code: 'OUT_OF_RANGE' }])),
    expected,
    'f'
  );
  assert.deepEqual(other400, { kind: 'unknown', correlationId: 'corr-VALIDATION_ERROR' });

  const cases: [SessionAnswer, string][] = [
    [
      {
        outcome: 'expired',
        status: 401,
        body: errorBody('SESSION_INVALID'),
        headerCorrelation: null,
      },
      'session',
    ],
    [{ outcome: 'replaced', status: null, body: null, headerCorrelation: null }, 'replaced'],
    [answered(403, errorBody('FORBIDDEN')), 'forbidden'],
    [answered(404, errorBody('RESOURCE_NOT_FOUND')), 'not-found'],
    [answered(500, errorBody('INTERNAL_ERROR')), 'unknown'],
    [answered(503, errorBody('SERVICE_UNAVAILABLE')), 'unknown'],
  ];

  for (const [answer, kind] of cases) {
    const out = validationIssuesOutcomeOf(answer, expected, 'client-fallback');
    assert.equal(out.kind, kind);
    assert.equal(out.page, undefined);
  }

  assert.equal(
    validationIssuesOutcomeOf(answered(502, null, 'hdr-502'), expected, 'client-fallback')
      .correlationId,
    'hdr-502'
  );
  assert.equal(
    validationIssuesOutcomeOf(answered(502, 'html'), expected, 'client-fallback').correlationId,
    'client-fallback'
  );

  for (const msg of Object.values(VALIDATION_ISSUES_MESSAGES)) {
    assert.ok(!msg.title.includes(SECRET) && !msg.detail.includes(SECRET));
  }
});

test('AC-IMP-02-16: sends bearer GET with no-store and no body; sends nothing on replaced session', async () => {
  respond(async () => Response.json(ok(blockedIssuesPage1()), { status: 200 }));
  const outcome = await loadValidationIssues(
    OWNER,
    { importId: IMPORT, filter: EMPTY_ISSUE_FILTER },
    new AbortController().signal
  );
  assert.equal(outcome.kind, 'loaded');
  assert.equal(sent.length, 1);
  assert.ok(
    sent[0].url.endsWith(
      `/api/v1/carrier-statements/imports/${IMPORT}/validation/issues?limit=${VALIDATION_ISSUES_PAGE_LIMIT}`
    )
  );
  assert.equal(sent[0].init.method, 'GET');
  assert.equal(sent[0].init.body, undefined);
  assert.equal(sent[0].init.cache, 'no-store');
  assert.equal(
    (sent[0].init.headers as Record<string, string>).Authorization,
    'Bearer session-token'
  );

  // Replaced session sends nothing.
  sent = [];
  storage.set('shipde_session_ref', 'other-tab-token');
  const replaced = await loadValidationIssues(
    OWNER,
    { importId: IMPORT, filter: EMPTY_ISSUE_FILTER },
    new AbortController().signal
  );
  assert.equal(replaced.kind, 'replaced');
  assert.equal(sent.length, 0);

  // Network loss returns unknown with client UUID lookup code.
  storage.set('shipde_session_ref', OWNER.token);
  respond(async () => {
    throw new TypeError('network down');
  });
  const lost = await loadValidationIssues(
    OWNER,
    { importId: IMPORT, filter: EMPTY_ISSUE_FILTER },
    new AbortController().signal
  );
  assert.equal(lost.kind, 'unknown');
  assert.match(lost.correlationId, /^[0-9a-f-]{36}$/);
});
