import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { contractErrors } from '../../e2e/openapi-response';
import { ID, failure } from '../../e2e/shipment-draft-fixtures';
import { update, weighed } from '../../e2e/shipment-update-fixtures';
import {
  UpdateError,
  decodeUpdate,
  newUpdateKey,
  sendUpdate,
  updateFailureOf,
} from '@/features/shipment-update/update-api';
import {
  commandText,
  keepsUpdateKey,
  updateFailureText,
} from '@/features/shipment-update/update-outcome';

// FEAT-SHP-05 Slice B (AC-SHP-05-10, D15, D16): only the command of this draft and body is a
// recorded answer, every error has a fixed-text kind, and the key is released only when the answer
// proves nothing was recorded.
const note = { version: 3, note: 'Gọi trước khi giao' };
const weight = { version: 3, weight_gram: 900, confirm_requote: true as const };

test('the browser stubs are answers the OpenAPI contract allows', () => {
  for (const s of ['UPDATING', 'UPDATED', 'UPDATE_FAILED', 'UPDATE_OUTCOME_UNKNOWN'] as const)
    assert.deepEqual(contractErrors('updateCreatedShipment', 200, update(s, 3).json), [], s);
  assert.deepEqual(contractErrors('updateCreatedShipment', 200, weighed(3, 41000).json), []);
  const past = failure(409, 'SHIPMENT_NOT_UPDATABLE', { next_action: 'CONTACT_CARRIER' });
  assert.deepEqual(contractErrors('updateCreatedShipment', 409, past.json), []);
  const requote = failure(409, 'REQUOTE_REQUIRED', { price_affecting_fields: ['cod_vnd'] });
  assert.deepEqual(contractErrors('updateCreatedShipment', 409, requote.json), []);
  const bad = update('UPDATED', 3, { status: 'DONE' }).json;
  assert.notDeepEqual(contractErrors('updateCreatedShipment', 200, bad), []);
});

test('a 200 is a recorded command only when it is this draft and body, consistently', () => {
  assert.equal(decodeUpdate(update('UPDATED', 3).json, ID, note)?.new_version, 4);
  assert.equal(decodeUpdate(weighed(3, 41000).json, ID, weight)?.fee_vnd, 41000);
  assert.equal(decodeUpdate(weighed(3, null).json, ID, weight)?.next_action, 'REQUOTE');
  const wrong: Record<string, unknown>[] = [
    { base_version: 2 },
    { new_version: 3 },
    { draft_id: '22222222-3333-4444-8555-666666666666' },
    { changed_fields: ['weight_gram'] },
    { changed_fields: ['note', 'note'] },
    { requote_status: 'REQUOTED', fee_vnd: 1 },
    { next_action: 'REQUOTE' },
    { failure_code: 'CARRIER_REJECTED' },
    { extra: 1 },
  ];
  for (const extra of wrong)
    assert.equal(
      decodeUpdate(update('UPDATED', 3, extra).json, ID, note),
      null,
      JSON.stringify(extra)
    );
  // A price-affecting change the screen did not confirm, or a fee that is not a safe integer.
  assert.equal(decodeUpdate(weighed(3, 41000).json, ID, { version: 3, weight_gram: 900 }), null);
  assert.equal(decodeUpdate(weighed(3, 1.5).json, ID, weight), null);
  assert.equal(
    decodeUpdate(update('UPDATE_FAILED', 3, { failure_code: null }).json, ID, note),
    null
  );
  assert.equal(decodeUpdate({ data: update('UPDATED', 3).json }, ID, note), null);
});

test('each error maps to its kind; past pickup is told apart; anything unlisted is unknown', () => {
  const of = (status: number, code: string, extra: object = {}) =>
    updateFailureOf(status, failure(status, code, extra).json, null);
  assert.equal(of(401, 'SESSION_INVALID').kind, 'unauthenticated');
  assert.equal(of(403, 'SCOPE_FORBIDDEN').kind, 'forbidden');
  assert.equal(of(404, 'RESOURCE_NOT_FOUND').kind, 'not_found');
  assert.equal(of(400, 'VALIDATION_ERROR').kind, 'rejected');
  const unusable = { fields: [{ field: 'carrier_account_id', code: 'ACCOUNT_NOT_USABLE' }] };
  assert.equal(of(400, 'VALIDATION_ERROR', unusable).kind, 'account_not_usable');
  assert.equal(of(409, 'VERSION_CONFLICT', { current_version: 5 }).currentVersion, 5);
  const requote = of(409, 'REQUOTE_REQUIRED', { price_affecting_fields: ['cod_vnd', 'bogus'] });
  assert.deepEqual([requote.kind, requote.fields], ['requote', ['cod_vnd']]);
  const contact = { next_action: 'CONTACT_CARRIER' };
  assert.equal(of(409, 'SHIPMENT_NOT_UPDATABLE', contact).kind, 'past_pickup');
  const reload = { next_action: 'RELOAD_SHIPMENT' };
  assert.equal(of(409, 'SHIPMENT_NOT_UPDATABLE', reload).kind, 'not_updatable');
  assert.equal(of(409, 'SHIPMENT_UPDATE_IN_PROGRESS').kind, 'in_progress');
  assert.equal(of(409, 'IDEMPOTENCY_CONFLICT').kind, 'key_conflict');
  assert.equal(of(409, 'SOMETHING_NEW').kind, 'unknown');
  assert.equal(of(422, 'CARRIER_UNSUPPORTED').kind, 'unsupported');
  assert.equal(of(422, 'CARRIER_UNAVAILABLE').kind, 'carrier_unavailable');
  assert.equal(of(503, 'SERVICE_UNAVAILABLE').kind, 'unknown');
});

test('the key is let go only for a first send whose answer proves nothing was recorded', () => {
  for (const k of ['requote', 'past_pickup', 'in_progress', 'stale', 'unsupported'] as const) {
    assert.equal(keepsUpdateKey(k, false), false, k);
    assert.equal(keepsUpdateKey(k, true), true, k);
  }
  assert.equal(keepsUpdateKey('unknown', false), true);
  assert.equal(keepsUpdateKey(null, false), true);
});

test('outcomes read from status and codes in fixed words, never the server message', () => {
  const read = (stub: { json: unknown }, body: object = note) => {
    const c = decodeUpdate(stub.json, ID, body as typeof note);
    assert.ok(c);
    return commandText(c);
  };
  assert.match(read(weighed(3, 41000), weight), /phiên bản 4.*41\.000 ₫/);
  assert.match(read(weighed(3, null), weight), /cần báo giá lại/);
  const notApplied = update('UPDATE_FAILED', 3, { failure_code: 'UPDATE_NOT_APPLIED' });
  assert.match(read(notApplied), /vẫn giữ giá trị cũ.*phiên bản 3/);
  assert.match(read(update('UPDATE_OUTCOME_UNKNOWN', 3)), /đang tự đối soát/);
  const manual = update('UPDATE_OUTCOME_UNKNOWN', 3, { next_action: 'MANUAL_RECONCILIATION' });
  assert.match(read(manual), /đối chiếu trực tiếp với hãng/);
  assert.match(updateFailureText('past_pickup', false, null, []), /Liên hệ hãng vận chuyển/);
  assert.match(updateFailureText('requote', false, null, ['cod_vnd']), /tiền thu hộ cod/);
  assert.match(updateFailureText('unknown', true, null, []), /chỉ kiểm tra lại đúng yêu cầu/);
  for (const kind of ['past_pickup', 'requote', 'unknown'] as const)
    assert.doesNotMatch(updateFailureText(kind, true, null, []), /backend diagnostic/);
});

test('a send carries the frozen key and body; a lost connection or a foreign 200 is unknown', async () => {
  const original = globalThis.fetch;
  const seen: { url: string; key: string | null; body: unknown }[] = [];
  let answer = async () => new Response(JSON.stringify(update('UPDATED', 3).json), { status: 200 });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    seen.push({ url, key: headers.get('Idempotency-Key'), body: JSON.parse(String(init.body)) });
    return answer();
  }) as typeof fetch;
  try {
    const frozen = { key: newUpdateKey(), body: note };
    assert.match(frozen.key, /^[A-Za-z0-9_-]{16,128}$/);
    const signal = new AbortController().signal;
    assert.equal((await sendUpdate('tok', ID, frozen, signal, () => {})).status, 'UPDATED');
    answer = async () => {
      throw new TypeError('network');
    };
    const unknown = (e: unknown) => e instanceof UpdateError && e.kind === 'unknown';
    await assert.rejects(
      sendUpdate('tok', ID, frozen, signal, () => {}),
      unknown
    );
    answer = async () => new Response(JSON.stringify(update('UPDATED', 4).json), { status: 200 });
    await assert.rejects(
      sendUpdate('tok', ID, frozen, signal, () => {}),
      unknown
    );
    assert.equal(seen.length, 3);
    for (const s of seen) {
      assert.equal(s.url.endsWith(`/api/v1/shipment-drafts/${ID}/update`), true);
      assert.deepEqual({ key: s.key, body: s.body }, { key: frozen.key, body: note });
    }
  } finally {
    globalThis.fetch = original;
  }
});
