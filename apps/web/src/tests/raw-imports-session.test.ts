import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { emitAuthTokenChange } from '@/context/auth-events';
import {
  readSessionEnd,
  reportSessionEnd,
  resetSessionEnd,
  selectSessionEnd,
} from '@/features/raw-imports/session-end';

// FEAT-IMP-01 Slice B1 (D22): the 401 record survives sign-out, a stale tab signs nobody out.
const storage = new Map<string, string>();
const localStorage = { getItem: (k: string) => storage.get(k) ?? null };
Object.assign(globalThis, { localStorage, window: { localStorage } });

let logouts = 0;
const logout = () => {
  logouts += 1;
  storage.delete('shipde_session_ref');
  emitAuthTokenChange(null);
};

beforeEach(() => {
  resetSessionEnd();
  storage.clear();
  logouts = 0;
});

test('AC-IMP-01-21: a 401 on the stored session signs out and keeps its correlation id', () => {
  storage.set('shipde_session_ref', 'tab-token');
  reportSessionEnd('tab-token', 'corr-401', logout);
  assert.equal(logouts, 1);
  const shown = selectSessionEnd(readSessionEnd(), null);
  assert.equal(shown?.correlationId, 'corr-401');
  assert.equal(shown?.stale, false);
  // A repeat report for the same token neither signs out again nor changes the record.
  reportSessionEnd('tab-token', 'corr-other', logout);
  assert.equal(logouts, 1);
  // The next sign-in clears it.
  emitAuthTokenChange('next-token');
  assert.equal(readSessionEnd(), null);
});

test('AC-IMP-01-21: a stale tab is not signed out and sees the reload notice', () => {
  storage.set('shipde_session_ref', 'newer-token');
  reportSessionEnd('old-token', 'corr-stale', logout);
  assert.equal(logouts, 0);
  assert.equal(storage.get('shipde_session_ref'), 'newer-token');
  assert.equal(selectSessionEnd(readSessionEnd(), 'old-token')?.stale, true);
  assert.equal(selectSessionEnd(readSessionEnd(), null), null);
  assert.equal(selectSessionEnd(readSessionEnd(), 'newer-token'), null);
});
