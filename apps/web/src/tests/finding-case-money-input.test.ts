import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FindingCase } from '@shipde/contracts';
import { draftsOf, isClosed, moneyChange, parseVnd } from '@/features/finding-cases/case-money';
import { caseData } from './finding-case-fixtures';

// FEAT-CAS-02 Slice B (D11, D12): what the money form sends, or why it sends nothing.
const theCase = (overrides: Record<string, unknown> = {}) =>
  caseData(overrides) as unknown as FindingCase;

test('AC-CAS-02-06: plain or grouped whole VND, with an optional đ, reads as the integer', () => {
  assert.equal(parseVnd('1250000'), 1250000);
  assert.equal(parseVnd(' 1.250.000 '), 1250000);
  assert.equal(parseVnd('1 250 000 đ'), 1250000);
  assert.equal(parseVnd('0'), 0);
  assert.equal(parseVnd('9007199254740991'), Number.MAX_SAFE_INTEGER);
  assert.equal(parseVnd(''), null);
});

test('AC-CAS-02-07: fractions, signs, letters and unsafe amounts are refused, never rounded', () => {
  for (const text of [
    '1,5',
    '1.5',
    '12.50',
    '-100',
    '+100',
    '1e3',
    'abc',
    '1.2345',
    '9007199254740992',
  ])
    assert.equal(parseVnd(text), undefined, text);
});

test('AC-CAS-02-06: only the levels that differ from the case are sent, as integers', () => {
  const findingCase = theCase({ accepted_vnd: 300000 });
  assert.deepEqual(
    moneyChange({ verified_vnd: '1.000.000', accepted_vnd: '300.000' }, findingCase),
    {
      kind: 'send',
      levels: { verified_vnd: 1000000 },
    }
  );
  assert.deepEqual(moneyChange({ verified_vnd: '0', accepted_vnd: '450000' }, findingCase), {
    kind: 'send',
    levels: { verified_vnd: 0, accepted_vnd: 450000 },
  });
});

test('AC-CAS-02-07: nothing changed, or an empty never-recorded level, sends nothing', () => {
  const findingCase = theCase({ verified_vnd: 1000000 });
  assert.deepEqual(moneyChange(draftsOf(findingCase), findingCase), { kind: 'unchanged' });
  assert.deepEqual(draftsOf(findingCase), { verified_vnd: '1.000.000', accepted_vnd: '' });
});

test('AC-CAS-02-07: a bad amount or an emptied recorded level is a field error; nothing is sent', () => {
  const findingCase = theCase({ verified_vnd: 1000000 });
  const change = moneyChange({ verified_vnd: '', accepted_vnd: '1.5' }, findingCase);
  assert.equal(change.kind, 'invalid');
  assert.deepEqual(Object.keys(change.kind === 'invalid' ? change.errors : {}).sort(), [
    'accepted_vnd',
    'verified_vnd',
  ]);
});

test('AC-CAS-02-07: dismissed and closed cases offer no form', () => {
  for (const status of ['DISMISSED', 'CLOSED_RECOVERED', 'CLOSED_UNRECOVERED'])
    assert.equal(isClosed(theCase({ status })), true, status);
  for (const status of ['SUSPECTED', 'CARRIER_ACCEPTED_PARTIAL', 'RECOVERED_FULL'])
    assert.equal(isClosed(theCase({ status })), false, status);
});
