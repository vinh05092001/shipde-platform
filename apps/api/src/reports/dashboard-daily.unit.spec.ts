import assert from 'node:assert/strict';
import { test } from 'node:test';
import { businessWindows, pastDayWindows } from './dashboard.service';

const DAY = 24 * 3600 * 1000;

test('D21 the six earlier days are whole Ho Chi Minh days, oldest first, ending at today', () => {
  // 2026-12-10 08:00 in Ho Chi Minh City.
  const now = new Date('2026-12-10T01:00:00Z');
  const days = pastDayWindows(now);
  assert.equal(days.length, 6);
  assert.equal(days[0].gte.toISOString(), '2026-12-03T17:00:00.000Z');
  assert.equal(days[5].gte.toISOString(), '2026-12-08T17:00:00.000Z');
  for (const day of days) assert.equal(day.lt.getTime() - day.gte.getTime(), DAY);
});

test('D21 the earlier days and today partition the last-7-days window with no gap or overlap', () => {
  for (const iso of [
    '2026-12-09T16:59:59.999Z',
    '2026-12-09T17:00:00.000Z',
    '2026-12-10T12:34:56Z',
  ]) {
    const now = new Date(iso);
    const w = businessWindows(now);
    const days = pastDayWindows(now);
    assert.equal(days[0].gte.getTime(), w.week.gte.getTime(), iso);
    for (let i = 1; i < days.length; i++)
      assert.equal(days[i].gte.getTime(), days[i - 1].lt.getTime(), iso);
    // The last closed day ends exactly where today's window starts.
    assert.equal(days[5].lt.getTime(), w.today.gte.getTime(), iso);
    assert.equal(w.today.lte, now);
  }
});
