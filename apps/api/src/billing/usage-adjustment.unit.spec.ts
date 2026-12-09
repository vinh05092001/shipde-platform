import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { ADJUSTMENT_BODY_LIMIT, readAdjustmentBody } from './usage-adjustment-body';
import { adjustmentInput, adjustmentRequestHash, netAfter } from './usage-adjustment-input';
import { redactSensitiveData } from '@shipde/config';
import { UsageAdjustmentService } from './usage-adjustment.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const EVENT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const FOREIGN = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const ACCOUNT = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const CORRELATION = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const KEY = 'adjust-key-0001-aaaa';
const NOTE = 'Carrier refunded the duplicate line';

type Adj = Record<string, any>;

type Live = {
  merchant_id: string | null;
  role: string;
  status: string;
  userShop: string | null;
  assurance: string;
  mfaAt: Date | null;
};
const ADMIN: Live = {
  merchant_id: null,
  role: 'PLATFORM_ADMIN',
  status: 'active',
  userShop: null,
  assurance: 'MFA',
  mfaAt: new Date('2026-12-20T02:55:00.000Z'),
};

function fixture(live: Partial<Live> | null = {}) {
  const adjustments: Adj[] = [];
  const audits: any[] = [];
  const locks: string[] = [];
  let clock = Date.parse('2026-12-20T03:00:00.000Z');
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('FOR SHARE OF s, u')) locks.push(String(values[0]));
      if (sql.includes('clock_timestamp')) return [{ now: new Date(clock++) }];
      if (sql.includes('FROM billable_events')) {
        assert.match(sql, /FOR UPDATE/);
        // Only this shop's charge exists for the shop in the path.
        return values[0] === EVENT && values[1] === SHOP
          ? [{ id: EVENT, waybill: 'W1', carrier_account_id: ACCOUNT }]
          : [];
      }
      return [];
    },
    deviceSession: {
      findFirst: async ({ where }: any) => {
        assert.equal(where.session_token_hash, 'hash');
        assert.equal(where.is_revoked, false);
        if (live === null) return null;
        const s = { ...ADMIN, ...live };
        return {
          merchant_id: s.merchant_id,
          auth_assurance: s.assurance,
          mfa_verified_at: s.mfaAt,
          user: { merchant_id: s.userShop, role: s.role, status: s.status },
        };
      },
    },
    billingAdjustment: {
      findUnique: async ({ where }: any) => {
        const k = where.merchant_id_idempotency_key;
        return (
          adjustments.find(
            (a) => a.merchant_id === k.merchant_id && a.idempotency_key === k.idempotency_key
          ) ?? null
        );
      },
      count: async ({ where }: any) =>
        adjustments.filter(
          (a) =>
            a.merchant_id === where.merchant_id &&
            a.billable_event_id === where.billable_event_id &&
            a.kind === where.kind
        ).length,
      create: async ({ data }: any) => {
        const row = { id: `adj-${adjustments.length + 1}`, ...data };
        adjustments.push(row);
        return row;
      },
    },
    auditLog: { create: async (row: unknown) => audits.push(row) },
  };
  const db = { $transaction: (run: (t: unknown) => unknown) => run(tx) };
  const service = new UsageAdjustmentService(db as never);
  const operator = { userId: USER, sessionId: 'session', sessionTokenHash: 'hash' };
  const adjust = (body: unknown, key: unknown = KEY, shop = SHOP) =>
    service.adjust(operator, shop, () => adjustmentInput(body, key), CORRELATION);
  return { adjust, adjustments, audits, locks };
}

const waive = {
  billable_event_id: EVENT,
  kind: 'WAIVER',
  reason_code: 'AUDIT_REVERSED',
  note: NOTE,
};
const reinstate = {
  billable_event_id: EVENT,
  kind: 'REINSTATEMENT',
  reason_code: 'CORRECTION',
  note: 'Audit outcome restored after review',
};

async function rejects(promise: Promise<unknown>, status: number, code: string) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.equal(err.code, code);
    return true;
  });
}

function fields(fn: () => unknown): string[] {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    const body = JSON.stringify(err.getResponse());
    assert.doesNotMatch(body, /not-a-uuid|REFUND|short/);
    return (err.getResponse() as any).error?.fields?.map((f: any) => f.field) ?? [];
  }
  return assert.fail('expected 400');
}

test('AC-BIL-02-05 a platform admin waives then reinstates; each audited with its note, no key', async () => {
  const { adjust, adjustments, audits, locks } = fixture();
  const first = await adjust(waive, KEY);
  assert.equal(first.created, true);
  assert.deepEqual(
    [first.data.kind, first.data.units, first.data.charge_net_units, first.data.waybill],
    ['WAIVER', -1, 0, 'W1']
  );
  const second = await adjust(reinstate, 'adjust-key-0002-bbbb');
  assert.deepEqual([second.data.units, second.data.charge_net_units], [1, 1]);
  // Dated by the clock under the lock, so the reinstatement follows the waiver in the ledger.
  assert.ok(Date.parse(second.data.created_at) > Date.parse(first.data.created_at));
  assert.equal(adjustments[0].request_hash, adjustmentRequestHash(waive as never));
  assert.equal(adjustments[0].created_by, USER);
  // The operator's session and user were locked FOR SHARE before each write.
  assert.deepEqual(locks, ['session', 'session']);
  assert.equal(audits.length, 2);
  const audit = audits[0].data;
  assert.equal(audit.action, 'BILLING_ADJUSTED');
  assert.equal(audit.entity_id, EVENT);
  assert.deepEqual(audit.old_value, { net_units: 1 });
  assert.equal(audit.new_value.net_units, 0);
  assert.equal(audit.new_value.correlation_id, CORRELATION);
  assert.equal(audit.new_value.actor_role, 'PLATFORM_ADMIN');
  assert.equal(audit.merchant_id, SHOP);
  assert.equal(audit.reason, NOTE);
  assert.doesNotMatch(JSON.stringify(audits), new RegExp(`${KEY}|request_hash`));
});

test('AC-BIL-02-06 the net-units guard keeps a charge at 0 or 1', async () => {
  assert.deepEqual(
    [netAfter('WAIVER', 0, 0), netAfter('WAIVER', 1, 0), netAfter('WAIVER', 1, 1)],
    [0, null, 0]
  );
  assert.deepEqual([netAfter('REINSTATEMENT', 0, 0), netAfter('REINSTATEMENT', 1, 0)], [null, 1]);
  const { adjust, adjustments, audits } = fixture();
  await rejects(adjust(reinstate, 'adjust-key-0003-cccc'), 409, 'INVALID_STATE_TRANSITION');
  await adjust(waive, KEY);
  await rejects(adjust(waive, 'adjust-key-0004-dddd'), 409, 'INVALID_STATE_TRANSITION');
  assert.equal(adjustments.length, 1);
  assert.equal(audits.length, 1);
});

test('AC-BIL-02-07 the same key replays, another request with it conflicts, a bad key is 400', async () => {
  const { adjust, adjustments, audits } = fixture();
  const first = await adjust(waive, KEY);
  const replay = await adjust(waive, KEY);
  assert.equal(replay.created, false);
  assert.deepEqual(replay.data, first.data);
  assert.equal(adjustments.length, 1);
  assert.equal(audits.length, 1);
  await rejects(adjust({ ...waive, reason_code: 'CORRECTION' }, KEY), 409, 'IDEMPOTENCY_CONFLICT');
  await rejects(
    adjust({ ...waive, note: 'Another explanation here' }, KEY),
    409,
    'IDEMPOTENCY_CONFLICT'
  );
  // Surrounding blanks are trimmed before hashing, so they replay.
  assert.equal((await adjust({ ...waive, note: `  ${NOTE} ` }, KEY)).created, false);
  assert.deepEqual(
    fields(() => adjustmentInput(waive, undefined)),
    ['Idempotency-Key']
  );
  for (const bad of ['short', 'has space in the key 123', 'x'.repeat(129)])
    assert.deepEqual(
      fields(() => adjustmentInput(waive, bad)),
      ['Idempotency-Key']
    );
});

test('AC-BIL-02-08 review-0912 P1-4: only a live, shopless, active PLATFORM_ADMIN adjusts', async () => {
  // Denied before validation: an invalid body still gets 403 (or 401), never 400.
  const invalid = { kind: 'REFUND' };
  for (const live of [
    { role: 'OWNER', merchant_id: SHOP, userShop: SHOP },
    { role: 'ACCOUNTANT', merchant_id: SHOP, userShop: SHOP },
    { merchant_id: SHOP },
    { userShop: SHOP },
    { status: 'suspended' },
  ]) {
    const denied = fixture(live);
    await rejects(denied.adjust(invalid), 403, 'FORBIDDEN');
    assert.equal(denied.adjustments.length + denied.audits.length, 0);
  }
  await rejects(fixture(null).adjust(invalid), 401, 'SESSION_INVALID');
  // Review 6c4a P1: a password-only admin session (or MFA without a verification time) cannot adjust.
  for (const live of [{ assurance: 'PASSWORD' }, { mfaAt: null }]) {
    const weak = fixture(live);
    await rejects(weak.adjust(invalid), 403, 'MFA_REQUIRED');
    await rejects(weak.adjust(waive), 403, 'MFA_REQUIRED');
    assert.equal(weak.adjustments.length + weak.audits.length, 0);
  }
  // A charge of another shop (or none), or a malformed shop id, is 404 with nothing written.
  const other = fixture();
  await rejects(other.adjust({ ...waive, billable_event_id: FOREIGN }), 404, 'RESOURCE_NOT_FOUND');
  await rejects(other.adjust(waive, KEY, FOREIGN), 404, 'RESOURCE_NOT_FOUND');
  await rejects(other.adjust(waive, KEY, 'not-a-shop'), 404, 'RESOURCE_NOT_FOUND');
  assert.equal(other.audits.length, 0);
  // GOODWILL is a Ship Dễ concession and open to the operator.
  const goodwill = fixture();
  assert.equal((await goodwill.adjust({ ...waive, reason_code: 'GOODWILL' })).created, true);
});

test('AC-BIL-02-09 closed body fields are named without echo; malformed or large bodies refused', async () => {
  assert.deepEqual(
    fields(() =>
      adjustmentInput(
        { billable_event_id: 'not-a-uuid', kind: 'REFUND', reason_code: 'REFUND', x: 1 },
        KEY
      )
    ),
    ['body', 'billable_event_id', 'kind', 'reason_code', 'note']
  );
  assert.deepEqual(
    fields(() => adjustmentInput({}, KEY)),
    ['billable_event_id', 'kind', 'reason_code', 'note']
  );
  for (const note of ['short', '   too short   ', 'x'.repeat(501), 'line one\nline two!', 42])
    assert.deepEqual(
      fields(() => adjustmentInput({ ...waive, note }, KEY)),
      ['note']
    );
  // Review 6c4a P2: the note is counted in code points, as the OpenAPI minLength/maxLength are.
  const smile = '\u{1F600}';
  for (const note of [smile.repeat(5), smile.repeat(9), smile.repeat(501)])
    assert.deepEqual(
      fields(() => adjustmentInput({ ...waive, note }, KEY)),
      ['note']
    );
  for (const note of [smile.repeat(10), smile.repeat(500), 'Hoàn phí do trùng vận đơn'])
    assert.equal(adjustmentInput({ ...waive, note }, KEY).note, note);
  // Review 6c4a P1: a note carrying a credential is refused (never stored), and is not echoed.
  for (const note of [
    'Customer pasted Bearer eyJhbGciOiJIUzI1NiJ9.e30.abc while asking',
    'Support excerpt: api_key=fixture-value-0001',
    'Shop sent password: hunter2hunter2 by mistake',
    'Carrier link postgresql://u:p@db.internal:5432/x reviewed',
    // Review cb1b P1: a quoted JSON field must also be caught.
    'Pasted config {"password": "hunter2hunter2"} from the shop',
    // Review 7d17 P1: a leading space inside the quoted value must not slip through.
    'Pasted config {"password":" hunter2hunter2"} from the shop',
    'Shop wrote secret = hunter2hunter2 in the ticket',
    // Review 6acd P1s: hyphenated header names and JSON fields that only contain a secret word.
    'Shop pasted X-API-Key: k-999-hunter2 by mistake',
    'Log had {"access_token":"abc123hunter2"} inside',
  ]) {
    assert.deepEqual(
      fields(() => adjustmentInput({ ...waive, note }, KEY)),
      ['note']
    );
    assert.throws(
      () => adjustmentInput({ ...waive, note }, KEY),
      (err: unknown) =>
        !/eyJ|fixture-value|hunter2|db\.internal/.test(
          JSON.stringify((err as CanonicalApiException).getResponse())
        )
    );
  }
  assert.deepEqual(
    fields(() => adjustmentInput([], KEY)),
    ['body']
  );
  const parsed = adjustmentInput({ ...waive, billable_event_id: EVENT.toUpperCase() }, KEY);
  assert.equal(parsed.billable_event_id, EVENT);

  const request = (contentType: string, text: string, length = String(Buffer.byteLength(text))) => {
    const listeners: Record<string, (arg?: unknown) => void> = {};
    const req: any = {
      bankStatementBody: { contentType, declaredLength: length, limit: ADJUSTMENT_BODY_LIMIT },
      on: (event: string, fn: (arg?: unknown) => void) => {
        listeners[event] = fn;
        if (event === 'end')
          queueMicrotask(() => {
            listeners.data?.(Buffer.from(text));
            listeners.end?.();
          });
        return req;
      },
      resume: () => undefined,
    };
    return req;
  };
  assert.deepEqual(
    await readAdjustmentBody(request('application/json', JSON.stringify(waive))),
    waive
  );
  for (const [type, text] of [
    ['application/json', '{"kind":'],
    ['application/json', '{"kind":"WAIVER","kind":"REINSTATEMENT"}'],
    ['text/plain', JSON.stringify(waive)],
  ])
    await rejects(readAdjustmentBody(request(type, text)), 400, 'VALIDATION_ERROR');
  await rejects(
    readAdjustmentBody(request('application/json', 'x', String(ADJUSTMENT_BODY_LIMIT + 1))),
    413,
    'PAYLOAD_TOO_LARGE'
  );
});

test('Review cb1b P2: a 500-code-point note of four-byte characters fits the body limit', () => {
  const body = JSON.stringify({
    kind: 'WAIVE',
    reason: 'DUPLICATE_CHARGE',
    idempotency_key: '00000000-0000-4000-8000-000000000000',
    note: '😀'.repeat(500),
  });
  assert.ok(Buffer.byteLength(body, 'utf8') <= ADJUSTMENT_BODY_LIMIT);
});

test('Review 7d17: log redaction keeps masking the whole unquoted value', () => {
  assert.equal(redactSensitiveData("password=demo'example"), 'password=[REDACTED]');
  assert.equal(redactSensitiveData('{"password": " example"}'), '{"password": "[REDACTED]"}');
  assert.equal(redactSensitiveData('{"access_token":"abc"}'), '{"access_token":"[REDACTED]"}');
  assert.equal(redactSensitiveData('X-API-Key: k-999'), 'X-API-Key: [REDACTED]');
});
