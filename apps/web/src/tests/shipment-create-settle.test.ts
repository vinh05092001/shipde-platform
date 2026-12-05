import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { contractErrors } from '../../e2e/openapi-response';
import { ACCOUNT, command } from '../../e2e/shipment-create-fixtures';
import { ID, failure } from '../../e2e/shipment-draft-fixtures';
import { decodeCommand, type CreateCommand } from '@/features/shipment-create/create-api';
import { panelOf } from '@/features/shipment-create/create-outcome';
import {
  SettleError,
  sendSettle,
  settleBody,
  settledAs,
  settleFailureOf,
} from '@/features/shipment-create/settle-api';

// FEAT-SHP-02 Slice C (AC-SHP-02-11, D19–D21): a person settles a command this tab holds that waits
// for manual reconciliation, at its attempt; only the settle that was sent counts as recorded.
const body = { version: 3, carrier_account_id: ACCOUNT };
const decoded = (json: unknown) => decodeCommand(json, ID, body) as CreateCommand;
const manual = decoded(
  command('CREATE_OUTCOME_UNKNOWN', 3, { next_action: 'MANUAL_RECONCILIATION' }).json
);
const created = command('CREATED', 3);
const notCreated = command('CREATE_FAILED', 3, { failure_code: 'CONFIRMED_NOT_CREATED' });

test('the settle answers the browser spec serves are allowed by the OpenAPI contract', () => {
  assert.ok(manual, 'the manual stub decodes as a command');
  for (const stub of [created, notCreated])
    assert.deepEqual(contractErrors('settleShipmentCreate', 200, stub.json), []);
});

test('D19: the settle form belongs to a command this tab holds that waits for a person', () => {
  assert.equal(panelOf('CREATE_OUTCOME_UNKNOWN', manual, null), 'manual');
  // Without the command in this tab the screen knows no attempt: only the blocked banner.
  assert.equal(panelOf('CREATE_OUTCOME_UNKNOWN', null, null), 'blocked');
});

test('D20: CREATED needs a well-formed waybill at the attempt on screen; NOT_CREATED none', () => {
  assert.deepEqual(settleBody(manual, 'CREATED', '  GHN123ABC '), {
    attempt: 1,
    outcome: 'CREATED',
    waybill_code: 'GHN123ABC',
  });
  for (const bad of ['', '   ', '-GHN1', 'GHN 1', 'GHN/1', 'A'.repeat(65)])
    assert.equal(settleBody(manual, 'CREATED', bad), null, JSON.stringify(bad));
  assert.deepEqual(settleBody({ ...manual, attempt: 3 }, 'NOT_CREATED', 'GHN123ABC'), {
    attempt: 3,
    outcome: 'NOT_CREATED',
    waybill_code: null,
  });
});

test('D21: a recorded command is the settle only for the sent outcome, waybill and attempt', () => {
  const asCreated = { attempt: 1, outcome: 'CREATED', waybill_code: 'GHN123ABC' } as const;
  const asNot = { attempt: 1, outcome: 'NOT_CREATED', waybill_code: null } as const;
  assert.equal(settledAs(decoded(created.json), asCreated), true);
  assert.equal(settledAs(decoded(created.json), { ...asCreated, waybill_code: 'OTHER1' }), false);
  assert.equal(settledAs(decoded(created.json), { ...asCreated, attempt: 2 }), false);
  assert.equal(settledAs(decoded(created.json), asNot), false);
  assert.equal(settledAs(decoded(notCreated.json), asNot), true);
  const rejected = command('CREATE_FAILED', 3);
  assert.equal(settledAs(decoded(rejected.json), asNot), false);
});

test('D21: each error status maps to its kind; anything unlisted is unknown', () => {
  const kind = (status: number, code: string, extra: object = {}) =>
    settleFailureOf(status, failure(status, code, extra).json, null).kind;
  assert.equal(kind(401, 'SESSION_INVALID'), 'unauthenticated');
  assert.equal(kind(403, 'SCOPE_FORBIDDEN'), 'forbidden');
  assert.equal(kind(404, 'RESOURCE_NOT_FOUND'), 'not_found');
  assert.equal(kind(400, 'VALIDATION_ERROR'), 'rejected');
  const waybill = { fields: [{ field: 'waybill_code', code: 'INVALID', message: 'x' }] };
  assert.equal(kind(400, 'VALIDATION_ERROR', waybill), 'waybill_invalid');
  assert.equal(kind(409, 'RECONCILIATION_NOT_REQUIRED'), 'changed');
  assert.equal(kind(409, 'VERSION_CONFLICT', { current_attempt: 2 }), 'changed');
  assert.equal(kind(503, 'SERVICE_UNAVAILABLE'), 'unknown');
  assert.equal(kind(418, 'X'), 'unknown');
});

test('D21: a settle posts the body to the reconcile route; other outcomes and lost answers are not recorded', async () => {
  const original = globalThis.fetch;
  const seen: { url: string; key: string | null; body: unknown }[] = [];
  let answer: () => Promise<Response> = async () =>
    new Response(JSON.stringify(created.json), { status: 200 });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    seen.push({ url, key: headers.get('Idempotency-Key'), body: JSON.parse(String(init.body)) });
    return answer();
  }) as typeof fetch;
  const settle = { attempt: 1, outcome: 'CREATED', waybill_code: 'GHN123ABC' } as const;
  const run = () => sendSettle('tok', manual, settle, new AbortController().signal);
  const failsAs = (kind: string) => (e: unknown) => e instanceof SettleError && e.kind === kind;
  try {
    assert.equal((await run()).status, 'CREATED');
    answer = async () => new Response(JSON.stringify(notCreated.json), { status: 200 });
    await assert.rejects(run(), failsAs('changed'));
    answer = async () => new Response(JSON.stringify(command('CREATED', 4).json), { status: 200 });
    await assert.rejects(run(), failsAs('unknown'));
    answer = async () => {
      throw new TypeError('network');
    };
    await assert.rejects(run(), failsAs('unknown'));
    answer = async () =>
      new Response(JSON.stringify(failure(409, 'RECONCILIATION_NOT_REQUIRED').json), {
        status: 409,
      });
    await assert.rejects(run(), failsAs('changed'));
    assert.equal(seen.length, 5);
    for (const s of seen) {
      assert.equal(s.url.endsWith(`/api/v1/shipment-drafts/${ID}/create/reconcile`), true);
      assert.deepEqual({ key: s.key, body: s.body }, { key: null, body: settle });
    }
  } finally {
    globalThis.fetch = original;
  }
});
