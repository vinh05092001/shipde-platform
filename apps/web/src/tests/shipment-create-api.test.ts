import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { contractErrors } from '../../e2e/openapi-response';
import { ACCOUNT, command } from '../../e2e/shipment-create-fixtures';
import { ID, failure } from '../../e2e/shipment-draft-fixtures';
import {
  CreateError,
  decodeCommand,
  failureOf,
  newCreateKey,
  sendCreate,
} from '@/features/shipment-create/create-api';

// FEAT-SHP-02 Slice B (AC-SHP-02-10, D17): only the command of this draft and body is a recorded
// answer; every other answer has a failure kind, and a resend carries exactly the frozen key and body.
const body = { version: 3, carrier_account_id: ACCOUNT };

test('the browser stubs are answers the OpenAPI contract allows', () => {
  for (const s of ['CREATED', 'CREATE_FAILED', 'CREATING', 'CREATE_OUTCOME_UNKNOWN'] as const)
    assert.deepEqual(contractErrors('createShipmentFromDraft', 200, command(s, 3).json), [], s);
  // Not vacuous: a status the contract does not list is reported.
  const bad = command('CREATED', 3, { status: 'DONE' }).json;
  assert.notDeepEqual(contractErrors('createShipmentFromDraft', 200, bad), []);
});

test('a 200 is a recorded command only when it is this draft, version and account, consistently', () => {
  assert.equal(decodeCommand(command('CREATED', 3).json, ID, body)?.waybill_code, 'GHN123ABC');
  const wrong: Record<string, unknown>[] = [
    { draft_version: 4 },
    { carrier_account_id: ID },
    { draft_id: ACCOUNT },
    { waybill_code: null },
    { next_action: 'REMOTE_RECONCILIATION' },
    { attempt: 4 },
    { extra: 1 },
  ];
  for (const extra of wrong)
    assert.equal(
      decodeCommand(command('CREATED', 3, extra).json, ID, body),
      null,
      JSON.stringify(extra)
    );
  assert.equal(
    decodeCommand(command('CREATE_FAILED', 3, { failure_code: null }).json, ID, body),
    null
  );
  assert.equal(decodeCommand({ data: command('CREATED', 3).json }, ID, body), null);
});

test('each error status maps to its kind; anything unlisted is unknown', () => {
  const kind = (status: number, code: string, extra: object = {}) =>
    failureOf(status, failure(status, code, extra).json, null).kind;
  assert.equal(kind(401, 'SESSION_INVALID'), 'unauthenticated');
  assert.equal(kind(403, 'SCOPE_FORBIDDEN'), 'forbidden');
  assert.equal(kind(404, 'RESOURCE_NOT_FOUND'), 'not_found');
  assert.equal(kind(400, 'VALIDATION_ERROR'), 'rejected');
  const unusable = { fields: [{ field: 'carrier_account_id', code: 'ACCOUNT_NOT_USABLE' }] };
  assert.equal(kind(400, 'VALIDATION_ERROR', unusable), 'account_not_usable');
  assert.equal(
    failureOf(409, failure(409, 'VERSION_CONFLICT', { current_version: 5 }).json, null)
      .currentVersion,
    5
  );
  assert.equal(kind(409, 'SHIPMENT_CREATE_EXISTS'), 'exists');
  assert.equal(kind(409, 'IDEMPOTENCY_CONFLICT'), 'key_conflict');
  assert.equal(kind(422, 'CARRIER_UNSUPPORTED'), 'unsupported');
  assert.equal(kind(422, 'CARRIER_UNAVAILABLE'), 'carrier_unavailable');
  assert.equal(kind(503, 'SERVICE_UNAVAILABLE'), 'unknown');
  assert.equal(kind(418, 'X'), 'unknown');
});

test('a send carries the frozen key and body; a lost connection or a foreign 200 is unknown', async () => {
  const original = globalThis.fetch;
  const seen: { url: string; key: string | null; body: unknown }[] = [];
  let answer: () => Promise<Response> = async () =>
    new Response(JSON.stringify(command('CREATED', 3).json), { status: 200 });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    seen.push({ url, key: headers.get('Idempotency-Key'), body: JSON.parse(String(init.body)) });
    return answer();
  }) as typeof fetch;
  try {
    const selected = { ...body, quote_snapshot_id: '11111111-1111-4111-8111-111111111111' };
    const frozen = { key: newCreateKey(), body: selected };
    assert.match(frozen.key, /^[A-Za-z0-9_-]{16,128}$/);
    const ok = await sendCreate('tok', ID, frozen, new AbortController().signal, () => {});
    assert.equal(ok.status, 'CREATED');
    answer = async () => {
      throw new TypeError('network');
    };
    await assert.rejects(
      sendCreate('tok', ID, frozen, new AbortController().signal, () => {}),
      (e: unknown) => e instanceof CreateError && e.kind === 'unknown'
    );
    answer = async () => new Response(JSON.stringify(command('CREATED', 4).json), { status: 200 });
    await assert.rejects(
      sendCreate('tok', ID, frozen, new AbortController().signal, () => {}),
      (e: unknown) => e instanceof CreateError && e.kind === 'unknown'
    );
    assert.equal(seen.length, 3);
    for (const s of seen) {
      assert.equal(s.url.endsWith(`/api/v1/shipment-drafts/${ID}/create`), true);
      assert.deepEqual({ key: s.key, body: s.body }, { key: frozen.key, body: selected });
    }
  } finally {
    globalThis.fetch = original;
  }
});
