import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PeriodsOutcome } from '@/features/finding-cases/case-periods-api';
import {
  PERIODS_LOADING,
  afterCarry,
  carryUnsettled,
  defaultChoice,
  periodChoices,
  vnMonth,
} from '@/features/finding-cases/case-periods';

// FEAT-CAS-04 Slice B (D10, D13): the offered months and the section state after a carry.
const NOW = new Date('2026-12-04T03:00:00Z');

test('D10: the month boundary is Vietnam time', () => {
  assert.equal(vnMonth(new Date('2026-11-30T16:59:59Z')), '2026-11');
  assert.equal(vnMonth(new Date('2026-11-30T17:00:00Z')), '2026-12');
});

test('AC-CAS-04-08: after the origin, up to next Vietnam month, minus carried months', () => {
  assert.deepEqual(periodChoices('2026-10', ['2026-12'], NOW), ['2026-11', '2027-01']);
  assert.deepEqual(periodChoices('2026-12', [], NOW), ['2027-01']);
  assert.deepEqual(periodChoices('2027-01', [], NOW), []);
  assert.deepEqual(periodChoices('9999-12', [], NOW), []);
  assert.equal(periodChoices('1990-01', [], NOW).length, 120);
});

test('D10: the current Vietnam month is preselected when offered, else the latest', () => {
  assert.equal(defaultChoice(['2026-11', '2026-12', '2027-01'], NOW), '2026-12');
  assert.equal(defaultChoice(['2026-11', '2027-01'], NOW), '2027-01');
  assert.equal(defaultChoice([], NOW), null);
});

const out = (kind: PeriodsOutcome['kind']): PeriodsOutcome => ({ kind, correlationId: 'c' });

test('AC-CAS-04-08/10/11: a carry answer replaces, locks or stays as a notice', () => {
  const ready = { ...PERIODS_LOADING, list: out('periods'), carrying: '2026-12' };
  const done = afterCarry(ready, '2026-12', out('periods'));
  assert.equal(done.carrying, null);
  assert.equal(done.carry?.period, '2026-12');
  for (const kind of ['forbidden', 'not-found', 'session', 'replaced'] as const) {
    assert.deepEqual(afterCarry(ready, '2026-12', out(kind)), {
      list: out(kind),
      carrying: null,
      carry: null,
    });
  }
  const unknown = afterCarry(ready, '2026-12', out('unknown'));
  assert.equal(unknown.list, ready.list);
  assert.ok(carryUnsettled(unknown));
  assert.ok(carryUnsettled(afterCarry(ready, '2026-12', out('conflict'))));
  assert.ok(!carryUnsettled(afterCarry(ready, '2026-12', out('rejected'))));
});
