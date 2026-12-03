import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeDraft, decodeVersions, isDateTime } from '@/features/shipment-drafts/draft-api';
import { formatDateTime, parseDateTime } from '@/features/shipment-drafts/date-time';
import { buildPatch, changedFields, valuesOf } from '@/features/shipment-drafts/draft-form';

// FEAT-SHP-01 Slice B (AC-SHP-01-09): closed decoding of the draft and its versions, and the
// versioned PATCH built from what the operator typed.
const ID = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
const USER = '11111111-2222-4333-8444-555555555555';
const content = {
  weight_gram: 500,
  length_cm: null,
  width_cm: null,
  height_cm: null,
  declared_value_vnd: 300000,
  cod_vnd: 250000,
  fee_payer: 'RECIPIENT' as const,
  note: null,
};
const draft = {
  id: ID,
  source_order_id: USER,
  status: 'DRAFT' as const,
  version: 3,
  ...content,
  created_by: USER,
  created_at: '2026-12-03T02:15:00.000Z',
  updated_by: USER,
  updated_at: '2026-12-03T03:15:00.000Z',
};
const envelope = (data: object) => ({ data, meta: { correlation_id: 'corr-1' } });

test('a closed draft about the asked id decodes; anything off-contract is rejected', () => {
  assert.equal(decodeDraft(envelope(draft), ID.toUpperCase())?.version, 3);
  assert.equal(decodeDraft(envelope({ ...draft, extra: 1 }), ID), null);
  assert.equal(decodeDraft(envelope(draft), USER), null);
  assert.equal(decodeDraft(envelope({ ...draft, cod_vnd: 1.5 }), ID), null);
  assert.equal(decodeDraft(envelope({ ...draft, cod_vnd: 2 ** 53 }), ID), null);
  assert.equal(decodeDraft(envelope({ ...draft, length_cm: 10 }), ID), null);
  assert.equal(decodeDraft(envelope({ ...draft, status: 'SENT' }), ID), null);
  assert.equal(decodeDraft({ data: draft, meta: {} }, ID), null);
  assert.equal(decodeDraft(envelope({ ...draft, updated_at: '2026-02-30T00:00:00Z' }), ID), null);
});

test('strict date-times reject impossible dates and leap seconds', () => {
  assert.ok(isDateTime('2028-02-29T23:59:59+07:00'));
  assert.ok(!isDateTime('2026-02-29T00:00:00Z'));
  assert.ok(!isDateTime('2026-12-03T23:59:60Z'));
  assert.ok(!isDateTime('2026-12-03 10:00:00Z'));
});

test('offsets stay within 23:59, years keep their calendar, and rendering never throws', () => {
  for (const bad of ['+99:00', '+24:00', '-07:60', '+7:00'])
    assert.ok(!isDateTime(`2026-12-03T02:15:00${bad}`), bad);
  assert.equal(parseDateTime('2026-12-03T09:15:00+07:00'), Date.parse('2026-12-03T02:15:00Z'));
  assert.equal(parseDateTime('2026-12-02T21:15:00-05:00'), Date.parse('2026-12-03T02:15:00Z'));
  assert.ok(isDateTime('0000-02-29T00:00:00Z') && isDateTime('2026-12-03T02:15:00-00:00'));
  assert.ok(!isDateTime('1900-02-29T00:00:00Z') && !isDateTime('0099-02-29T00:00:00Z'));
  assert.equal(formatDateTime('2026-12-03T02:15:00+99:00'), null);
  assert.equal(formatDateTime('2026-12-03T02:15:00.000Z'), '09:15 03/12/2026');
  const row = { version: 3, ...content, created_by: USER, created_at: '2026-12-03T02:15:00+99:00' };
  const meta = { correlation_id: 'c', page: 1, page_size: 20, total: 3, current_version: 3 };
  assert.equal(decodeVersions({ data: [row], meta }, 1, 20), null);
  assert.equal(decodeDraft(envelope({ ...draft, created_at: row.created_at }), ID), null);
});

test('versions must come newest first, within the page and the current version', () => {
  const row = (version: number) => ({
    version,
    ...content,
    created_by: USER,
    created_at: draft.created_at,
  });
  const meta = { correlation_id: 'c', page: 1, page_size: 20, total: 3, current_version: 3 };
  const ok = decodeVersions({ data: [row(3), row(2), row(1)], meta }, 1, 20);
  assert.deepEqual(
    ok?.versions.map((v) => v.version),
    [3, 2, 1]
  );
  assert.equal(decodeVersions({ data: [row(1), row(2)], meta }, 1, 20), null);
  assert.equal(decodeVersions({ data: [row(4)], meta }, 1, 20), null);
  assert.equal(decodeVersions({ data: [row(3)], meta: { ...meta, page: 2 } }, 1, 20), null);
  assert.equal(decodeVersions({ data: [{ ...row(3), merchant_id: USER }], meta }, 1, 20), null);
});

test('the PATCH carries the start version and only the changed fields', () => {
  const values = valuesOf(draft);
  assert.equal(buildPatch(values, draft).patch, null);
  const changed = buildPatch({ ...values, cod_vnd: '260000', note: '  ' }, draft);
  assert.deepEqual(changed.patch, { version: 3, cod_vnd: 260000 });
  const dims = buildPatch({ ...values, length_cm: '10', width_cm: '20', height_cm: '5' }, draft);
  assert.deepEqual(dims.patch, { version: 3, length_cm: 10, width_cm: 20, height_cm: 5 });
});

test('a field is changed only when its value differs from the base, never by its text', () => {
  const values = valuesOf(draft);
  const same = { ...values, cod_vnd: '0250000', weight_gram: ' 500 ', note: '   ' };
  assert.deepEqual(changedFields(same, draft), []);
  assert.equal(buildPatch(same, draft).patch, null);
  assert.deepEqual(changedFields({ ...values, cod_vnd: '1x' }, draft), ['cod_vnd']);
  assert.deepEqual(changedFields({ ...values, note: ' Gọi trước ' }, draft), ['note']);
  const sized = { ...draft, length_cm: 10, width_cm: 20, height_cm: 5 };
  const oneDim = { ...valuesOf(sized), width_cm: '020' };
  assert.deepEqual(changedFields(oneDim, sized), []);
  assert.deepEqual(changedFields({ ...oneDim, height_cm: '6' }, sized), [
    'length_cm',
    'width_cm',
    'height_cm',
  ]);
});

test('every invalid field is reported at once and nothing is sent', () => {
  const values = valuesOf(draft);
  const { problems, patch } = buildPatch(
    { ...values, weight_gram: '1.5', cod_vnd: '-1', declared_value_vnd: '1e5', length_cm: '10' },
    draft
  );
  assert.equal(patch, null);
  assert.deepEqual(Object.keys(problems).sort(), [
    'cod_vnd',
    'declared_value_vnd',
    'dimensions',
    'weight_gram',
  ]);
  assert.ok(buildPatch({ ...values, cod_vnd: '9007199254740992' }, draft).problems.cod_vnd);
});

// Review round 5: the note limit is 500 Unicode code points after NFC, exactly as the API counts
// (shipment-draft-input.ts), never 500 UTF-16 units; over the limit is a field error, not a cut.
test('the note is counted in NFC code points, as the API counts it', () => {
  const values = valuesOf(draft);
  const emoji = '😀'.repeat(300); // 600 UTF-16 units, 300 code points: valid
  assert.deepEqual(buildPatch({ ...values, note: emoji }, draft).patch, {
    version: 3,
    note: emoji,
  });
  const decomposed = 'é'.repeat(300); // 600 code points, 300 after NFC: valid
  assert.deepEqual(buildPatch({ ...values, note: decomposed }, draft).patch, {
    version: 3,
    note: decomposed,
  });
  const over = buildPatch({ ...values, note: '😀'.repeat(501) }, draft);
  assert.equal(over.patch, null);
  assert.match(over.problems.note ?? '', /500/);
  assert.equal(buildPatch({ ...values, note: 'x'.repeat(501) }, draft).patch, null);
  // Round 6: 501 spaces over an existing note is an error, never a PATCH that clears the note.
  const blank = buildPatch({ ...values, note: ' '.repeat(501) }, draft);
  assert.equal(blank.patch, null);
  assert.match(blank.problems.note ?? '', /500/);
  // A blank note within the limit still clears it.
  assert.equal(buildPatch({ ...values, note: '   ' }, draft).problems.note, undefined);
});
