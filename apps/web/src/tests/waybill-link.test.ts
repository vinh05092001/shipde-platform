import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkLinkForm,
  decodeLink,
  failureOf,
  LinkError,
  linkWaybill,
  type LinkInput,
} from '@/features/waybill-link/api';
import { afterAnswer } from '@/features/waybill-link/outcome';

// FEAT-SHP-04 Slice B (AC-SHP-04-06, D10): the link form's request, decoder and answer rules.
const DRAFT = '5a0e7c1d-3b2f-4a6e-9c8d-7f6e5d4c3b2a';
const ACCOUNT = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
const UID = '11111111-2222-4333-8444-555555555555';
const sent: LinkInput = {
  version: 3,
  carrier_account_id: ACCOUNT,
  waybill_code: 'ghn-123.a_b',
  source: 'CARRIER_PORTAL',
};
const link = (over: object = {}) => ({
  shipment_id: UID,
  draft_id: DRAFT,
  source_order_id: UID,
  status: 'CREATED',
  draft_version: 3,
  carrier_account_id: ACCOUNT,
  carrier_code: 'GHN',
  waybill_code: 'GHN-123.A_B',
  source: 'CARRIER_PORTAL',
  linked_by: UID,
  linked_at: '2026-12-04T08:00:00Z',
  ...over,
});
const envelope = (data: object = link()) => ({ data, meta: { correlation_id: 'corr-1' } });

test('validates every field the API checks, at once and without trimming', () => {
  const ok = { accountId: ACCOUNT, waybill: 'GHN123', source: 'MANUAL' };
  assert.deepEqual(checkLinkForm(ok), []);
  assert.deepEqual(checkLinkForm({ accountId: '', waybill: '', source: '' }), [
    'carrier_account_id',
    'waybill_code',
    'source',
  ]);
  for (const waybill of [' GHN1', 'GHN 1', '-GHN', 'A'.repeat(65), 'MÃ1'])
    assert.deepEqual(checkLinkForm({ ...ok, waybill }), ['waybill_code'], waybill);
  assert.deepEqual(checkLinkForm({ ...ok, waybill: 'A'.repeat(64) }), []);
  assert.deepEqual(checkLinkForm({ ...ok, source: 'PHONE' }), ['source']);
});

test('accepts only the closed link of this draft with the values that were sent', () => {
  assert.equal(decodeLink(envelope(), DRAFT.toUpperCase(), sent)?.waybill_code, 'GHN-123.A_B');
  const bad: [string, unknown][] = [
    ['another draft', envelope(link({ draft_id: UID }))],
    ['another waybill', envelope(link({ waybill_code: 'GHN-999' }))],
    ['another version', envelope(link({ draft_version: 4 }))],
    ['another account', envelope(link({ carrier_account_id: UID }))],
    ['another source', envelope(link({ source: 'MANUAL' }))],
    ['not created', envelope(link({ status: 'DRAFT' }))],
    ['unknown carrier', envelope(link({ carrier_code: 'DHL' }))],
    ['bad time', envelope(link({ linked_at: '2026-02-30T00:00:00Z' }))],
    ['extra key', envelope(link({ note: 'x' }))],
    ['no meta', { data: link() }],
  ];
  for (const [name, body] of bad) assert.equal(decodeLink(body, DRAFT, sent), null, name);
});

test('reads failures from the status line and contract fields only', () => {
  const err = (code: string, extra: object = {}) => ({ error: { code, message: 'S', ...extra } });
  const invalid = failureOf(
    400,
    err('VALIDATION_ERROR', {
      fields: [
        { field: 'carrier_account_id', code: 'ACCOUNT_NOT_USABLE' },
        { field: 'secret_column', code: 'X' },
      ],
    }),
    'c'
  );
  assert.equal(invalid.kind, 'invalid');
  assert.deepEqual(invalid.fields, ['carrier_account_id']);
  assert.equal(invalid.accountNotUsable, true);
  const conflict = failureOf(409, err('VERSION_CONFLICT', { current_version: 5 }), null);
  assert.equal(conflict.kind, 'version_conflict');
  assert.equal(conflict.currentVersion, 5);
  assert.equal(failureOf(409, err('WAYBILL_ALREADY_LINKED'), null).kind, 'waybill_taken');
  assert.equal(failureOf(409, err('SHIPMENT_ALREADY_LINKED'), null).kind, 'already_linked');
  assert.equal(failureOf(409, err('SHIPMENT_NOT_EDITABLE'), null).kind, 'not_editable');
  assert.equal(failureOf(409, err('SOMETHING_NEW'), null).kind, 'unknown');
  assert.equal(failureOf(401, null, null).kind, 'expired');
  assert.equal(failureOf(403, null, null).kind, 'forbidden');
  assert.equal(failureOf(404, null, null).kind, 'not_found');
  assert.equal(failureOf(503, null, null).kind, 'unknown');
});

test('a first answer settles; a resend settles only on answers given after the replay check', () => {
  const answer = { link: link() as never, correlationId: 'c' };
  assert.equal(afterAnswer(sent, false, answer).kind, 'linked');
  assert.equal(afterAnswer(sent, true, answer).kind, 'linked');
  const table: [LinkError['kind'], string, string][] = [
    // kind, first send, resend of an unknown link
    ['unknown', 'unknown', 'unknown'],
    ['invalid', 'editing', 'unknown'],
    ['expired', 'editing', 'unknown'],
    ['forbidden', 'ended', 'ended:unsure'],
    ['not_found', 'ended', 'ended:unsure'],
    ['version_conflict', 'editing', 'editing'],
    ['waybill_taken', 'editing', 'editing'],
    ['already_linked', 'ended', 'ended'],
    ['not_editable', 'ended', 'ended'],
  ];
  const label = (p: ReturnType<typeof afterAnswer>) =>
    p.kind === 'ended' && p.unsure ? 'ended:unsure' : p.kind;
  for (const [kind, first, resend] of table) {
    const error = new LinkError(kind, null);
    assert.equal(label(afterAnswer(sent, false, error)), first, `${kind} first`);
    const next = afterAnswer(sent, true, error);
    assert.equal(label(next), resend, `${kind} resend`);
    if (next.kind === 'unknown') assert.deepEqual(next.sent, sent);
  }
});

test('posts the exact body and treats no answer or an off-contract 2xx as unknown', async () => {
  const real = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  const answer = (status: number, body: unknown) =>
    (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
  const signal = new AbortController().signal;
  const seen: number[] = [];
  try {
    globalThis.fetch = answer(201, envelope());
    const ok = await linkWaybill('tok', DRAFT, sent, (s) => seen.push(s), signal);
    assert.equal(ok.link.shipment_id, UID);
    assert.match(calls[0].url, new RegExp(`/api/v1/shipment-drafts/${DRAFT}/waybill-link$`));
    assert.equal(calls[0].init.method, 'POST');
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), sent);
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer tok');

    globalThis.fetch = answer(200, envelope(link({ waybill_code: 'OTHER' })));
    await assert.rejects(
      linkWaybill('tok', DRAFT, sent, () => {}, signal),
      { kind: 'unknown' }
    );
    globalThis.fetch = (async () => {
      throw new TypeError('network');
    }) as unknown as typeof fetch;
    await assert.rejects(
      linkWaybill('tok', DRAFT, sent, () => {}, signal),
      { kind: 'unknown' }
    );
    globalThis.fetch = answer(403, { error: { code: 'FORBIDDEN' } });
    await assert.rejects(
      linkWaybill('tok', DRAFT, sent, (s) => seen.push(s), signal),
      {
        kind: 'forbidden',
      }
    );
    assert.deepEqual(seen, [201, 403]);
  } finally {
    globalThis.fetch = real;
  }
});
