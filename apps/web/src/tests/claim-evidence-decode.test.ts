import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeEvidence } from '@/features/claim-evidence/evidence-decode';
import {
  CLAIM,
  checklist,
  items,
  ok,
  partialItems,
  source,
  unknownChecklist,
} from './claim-evidence-fixture';

// FEAT-CLM-02 Slice B (D12): only an exact, self-consistent ClaimEvidenceChecklistResponse is used.
const decoded = (data: unknown, meta?: unknown) => decodeEvidence(ok(data, meta), CLAIM);

test('AC-CLM-02-10: on-contract partial, complete and unknown checklists decode', () => {
  assert.equal(decoded(checklist())?.checklist.completeness.verdict, 'INCOMPLETE');
  assert.equal(decoded(checklist())?.evaluatedAt, '2026-12-04T05:00:00.123Z');
  const all = items(
    {
      DELIVERY_PROOF: [source('TRACKING_EVENT', 1)],
      RETURN_RECEIPT_PHOTO: [source('RETURN_ATTACHMENT', 2)],
    },
    ['DELIVERY_PROOF', 'RETURN_RECEIPT_PHOTO']
  );
  const complete = checklist({
    items: all,
    completeness: {
      ...checklist().completeness,
      verdict: 'COMPLETE',
      required_count: 2,
      missing: [],
    },
  });
  assert.equal(decoded(complete)?.checklist.completeness.verdict, 'COMPLETE');
  // 20 sources with `truncated` is on contract; the claim id compares without case.
  const full = Array.from({ length: 20 }, (_, n) => source('TRACKING_EVENT', n + 10));
  const truncated = items({ ...{ DELIVERY_PROOF: full } });
  truncated[3].truncated = true;
  const many = unknownChecklist();
  assert.ok(decoded({ ...many, items: truncated, available_count: 1 }));
  assert.ok(decodeEvidence(ok(checklist()), CLAIM.toUpperCase()));
});

test('AC-CLM-02-11: an UNKNOWN verdict decodes for each reason, with nothing required', () => {
  for (const reason of [
    'NO_APPROVED_POLICY',
    'POLICY_CONFLICT',
    'UNSUPPORTED_CLAIM_TYPE',
    'UNSUPPORTED_CARRIER',
    'POLICY_UNREADABLE',
  ])
    assert.ok(decoded(unknownChecklist(reason)), reason);
  assert.equal(decoded(unknownChecklist('OTHER')), null);
});

test('AC-CLM-02-12: every off-contract 200 is refused', () => {
  const base = checklist();
  const c = base.completeness;
  const swapped = partialItems();
  [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  const tooMany = partialItems();
  tooMany[3].sources = Array.from({ length: 21 }, (_, n) => source('TRACKING_EVENT', n + 10));
  const hollow = partialItems();
  hollow[0].available = true;
  const early = partialItems();
  early[3].truncated = true;
  const badSource = partialItems();
  badSource[3].sources = [{ ...source('TRACKING_EVENT', 1), file_name: 'x.jpg' }];
  const badKind = partialItems();
  badKind[3].sources = [source('UPLOAD', 1)];
  const badTime = partialItems();
  badTime[3].sources = [source('TRACKING_EVENT', 1, '2026-02-30T00:00:00Z')];
  const cases: [string, unknown, unknown?][] = [
    ['extra data key', { ...base, evidence_pack_url: null }],
    ['other claim', { ...base, claim_id: '99999999-9999-4999-8999-999999999999' }],
    ['unknown status', { ...base, claim_status: 'OPEN' }],
    ['six items', { ...base, items: partialItems().slice(1) }],
    ['out of order', { ...base, items: swapped }],
    ['21 sources', { ...base, items: tooMany }],
    ['available without source', { ...base, items: hollow, available_count: 3 }],
    ['truncated below 20', { ...base, items: early }],
    ['extra source key', { ...base, items: badSource }],
    ['unknown source kind', { ...base, items: badKind }],
    ['invalid source time', { ...base, items: badTime }],
    ['wrong available count', { ...base, available_count: 3 }],
    ['verdict against items', { ...base, completeness: { ...c, verdict: 'COMPLETE' } }],
    ['missing not recomputed', { ...base, completeness: { ...c, missing: ['INVOICE'] } }],
    ['wrong required count', { ...base, completeness: { ...c, required_count: 2 } }],
    ['reason with a verdict', { ...base, completeness: { ...c, reason: 'POLICY_CONFLICT' } }],
    ['no policy with a verdict', { ...base, completeness: { ...c, policy: null } }],
    ['invalid day', { ...base, completeness: { ...c, policy_day: '2026-02-30' } }],
    [
      'range ends first',
      { ...base, completeness: { ...c, policy: { ...c.policy, effective_to: '2026-10-01' } } },
    ],
    ['version 0', { ...base, completeness: { ...c, policy: { ...c.policy, version: 0 } } }],
    ['unknown with a required item', { ...unknownChecklist(), items: items({}, ['INVOICE']) }],
    ['extra meta key', base, { correlation_id: 'c', evaluated_at: '2026-12-04T05:00:00Z', x: 1 }],
    ['invalid evaluated_at', base, { correlation_id: 'c', evaluated_at: 'yesterday' }],
  ];
  for (const [name, data, meta] of cases) assert.equal(decoded(data, meta), null, name);
  assert.equal(decodeEvidence({ data: base }, CLAIM), null);
  assert.equal(decodeEvidence(null, CLAIM), null);
});
