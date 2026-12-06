import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { MissingStatementHistoryEntry } from '@shipde/contracts';
import {
  decodeHistory,
  fetchMissingStatementHistory,
  HISTORY_PAGE_SIZE,
  ListError,
} from '@/features/missing-statements/api';

// FEAT-MIS-02 Slice B: strict decoding of listMissingStatementHistory (D14),
// shipment_id binding, cursor monotonicity and canonical status-to-failure mapping.
const SHIPMENT_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const SHIPMENT_B = 'aaaaaaaa-0000-4000-8000-000000000002';

function entry(
  sequence: number,
  over: Partial<Record<keyof MissingStatementHistoryEntry | string, unknown>> = {}
): Record<string, unknown> {
  return {
    sequence,
    evaluated_at: '2026-11-12T08:05:00.000Z',
    outcome: 'OVERDUE_MISSING_COD_SUSPECTED',
    reason_code: null,
    policy_version_id: 'policy-2026-11',
    milestone_a: '2026-11-03T03:00:00.000Z',
    milestone_b: '2026-11-06T10:00:00.000Z',
    milestone_c: '2026-11-11T17:00:00.000Z',
    delivered_at: '2026-11-01T03:00:00.000Z',
    has_statement_line: false,
    valid_exclusion: false,
    causes: sequence === 1 ? ['INITIAL'] : ['TIME'],
    ...over,
  };
}

function envelope(
  items: unknown[],
  next: number | null = null,
  shipmentId = SHIPMENT_A,
  cid = 'corr-hist-1'
) {
  return {
    data: { shipment_id: shipmentId, items, next_before_sequence: next },
    meta: { correlation_id: cid },
  };
}

test('AC-MIS-02-13: decodeHistory accepts closed newest-first pages bound to shipment_id', () => {
  const empty = decodeHistory(envelope([]), SHIPMENT_A, null);
  assert.deepEqual(empty, { items: [], nextBefore: null, correlationId: 'corr-hist-1' });

  const items = [
    entry(3, {
      outcome: 'STATEMENT_RECEIVED',
      milestone_a: null,
      milestone_b: null,
      milestone_c: null,
      has_statement_line: true,
      causes: ['DATA'],
    }),
    entry(2, {
      outcome: 'DATA_INCOMPLETE',
      reason_code: 'NO_SETTLEMENT_POLICY',
      policy_version_id: null,
      milestone_a: null,
      milestone_b: null,
      milestone_c: null,
      causes: ['POLICY'],
    }),
    entry(1),
  ];
  const decoded = decodeHistory(envelope(items), SHIPMENT_A, null);
  assert.equal(decoded?.items.length, 3);
  assert.equal(decoded?.nextBefore, null);
  assert.equal(decoded?.correlationId, 'corr-hist-1');

  const fullPage = Array.from({ length: HISTORY_PAGE_SIZE }, (_, i) => entry(52 - i));
  const paged = decodeHistory(envelope(fullPage, 3), SHIPMENT_A, null);
  assert.equal(paged?.items.length, HISTORY_PAGE_SIZE);
  assert.equal(paged?.nextBefore, 3);

  const older = decodeHistory(envelope([entry(2), entry(1)]), SHIPMENT_A, 3);
  assert.deepEqual(
    older?.items.map((x) => x.sequence),
    [2, 1]
  );
});

test('AC-MIS-02-13: decodeHistory rejects mismatched shipment_id, cursor violations and off-contract shapes', () => {
  const full50To1 = Array.from({ length: HISTORY_PAGE_SIZE }, (_, i) => entry(50 - i));
  const full51To2 = Array.from({ length: HISTORY_PAGE_SIZE }, (_, i) => entry(51 - i));
  const overLimit = Array.from({ length: HISTORY_PAGE_SIZE + 1 }, (_, i) => entry(60 - i));

  const invalid: Array<[unknown, number | null, string]> = [
    [null, null, 'null body'],
    [{ data: {} }, null, 'missing meta'],
    [envelope([entry(1)], null, SHIPMENT_B), null, 'wrong shipment_id'],
    [envelope([entry(1)], null, SHIPMENT_A, 'bad cid with spaces'), null, 'unsafe correlation_id'],
    [envelope([entry(1), entry(2)]), null, 'ascending instead of descending'],
    [envelope([entry(2), entry(2)]), null, 'duplicate sequence'],
    [envelope([entry(3), entry(2)]), 3, 'sequence >= before cursor'],
    [envelope([entry(1)], 1), null, 'next_before_sequence on short page'],
    [envelope(full50To1, 1), null, 'next_before_sequence=1 has no older sequence'],
    [envelope(full51To2, 3), null, 'next_before_sequence != last item sequence'],
    [envelope(overLimit, 10), null, 'more than 50 items'],
    [envelope([entry(1, { extra: true })]), null, 'extra entry key'],
    [envelope([entry(1, { outcome: 'UNKNOWN_STATE' })]), null, 'unknown outcome'],
    [envelope([entry(1, { policy_version_id: '' })]), null, 'empty policy_version_id'],
    [
      envelope([entry(1, { policy_version_id: 'x'.repeat(129) })]),
      null,
      'overlong policy_version_id',
    ],
    [envelope([entry(1, { milestone_b: null })]), null, 'partial milestones'],
    [
      envelope([
        entry(1, {
          milestone_a: '2026-11-11T17:00:00.000Z',
          milestone_c: '2026-11-03T03:00:00.000Z',
        }),
      ]),
      null,
      'inverted milestones',
    ],
    [envelope([entry(1, { causes: [] })]), null, 'empty causes'],
    [envelope([entry(1, { causes: ['TIME', 'TIME'] })]), null, 'duplicate causes'],
    [envelope([entry(1, { causes: ['MANUAL'] })]), null, 'unknown cause'],
  ];

  for (const [body, before, label] of invalid) {
    assert.equal(decodeHistory(body, SHIPMENT_A, before), null, label);
  }
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(status: number, body: unknown) {
  const urls: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(String(input));
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return urls;
}

async function expectError(before: number | null, seen: number[] = []): Promise<ListError> {
  try {
    await fetchMissingStatementHistory(
      'tok-1',
      SHIPMENT_A,
      before,
      (s) => seen.push(s),
      new AbortController().signal
    );
  } catch (error) {
    assert.ok(error instanceof ListError);
    return error;
  }
  assert.fail('expected ListError');
}

test('AC-MIS-02-15/16: fetchMissingStatementHistory maps 401/403/404/503/500/mismatch and forwards cursor', async () => {
  const urls = stubFetch(200, envelope([entry(2), entry(1)], null, SHIPMENT_A));
  const page = await fetchMissingStatementHistory(
    'tok-1',
    SHIPMENT_A,
    3,
    () => {},
    new AbortController().signal
  );
  assert.equal(page.items.length, 2);
  assert.match(
    urls[0],
    new RegExp(`/api/v1/missing-statements/${SHIPMENT_A}/history\\?before_sequence=3$`)
  );

  const errBody = (cid: string) => ({
    error: { code: 'ERR', message: 'SERVER-ONLY-TEXT' },
    meta: { correlation_id: cid },
  });

  const seen: number[] = [];
  stubFetch(401, errBody('c-401'));
  const e401 = await expectError(null, seen);
  assert.deepEqual([e401.kind, e401.correlationId, seen], ['expired', 'c-401', [401]]);

  stubFetch(403, errBody('c-403'));
  const e403 = await expectError(null);
  assert.deepEqual([e403.kind, e403.correlationId], ['forbidden', 'c-403']);

  stubFetch(404, errBody('c-404'));
  const e404 = await expectError(null);
  assert.deepEqual([e404.kind, e404.correlationId], ['unavailable', 'c-404']);

  stubFetch(503, errBody('c-503'));
  assert.equal((await expectError(null)).kind, 'busy');

  stubFetch(500, errBody('c-500'));
  assert.equal((await expectError(null)).kind, 'unknown');

  stubFetch(200, envelope([entry(1)], null, SHIPMENT_B, 'c-wrong'));
  const wrongShip = await expectError(null);
  assert.deepEqual([wrongShip.kind, wrongShip.correlationId], ['unknown', 'c-wrong']);
});
