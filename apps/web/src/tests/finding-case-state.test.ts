import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FindingCase } from '@shipde/contracts';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  LOADING,
  afterOpen,
  afterRead,
  canOpen,
  openUnsettled,
} from '@/features/finding-cases/case-panel-state';
import type { CaseKind, CaseOutcome } from '@/features/finding-cases/finding-case-api';
import { caseData } from './finding-case-fixtures';

// FEAT-CAS-01 Slice B (D13, D14): the panel state after reads and opens.
const out = (kind: CaseKind, extra: Partial<CaseOutcome> = {}): CaseOutcome => ({
  kind,
  correlationId: `corr-${kind}`,
  ...extra,
});
const empty = afterRead(out('not-opened'));
const sending = { ...empty, opening: true };

test('AC-CAS-01-08: only a finding without a case offers the open, and not while sending', () => {
  assert.equal(canOpen(LOADING), false);
  assert.equal(canOpen(empty), true);
  assert.equal(canOpen(sending), false);
  assert.equal(canOpen(afterRead(out('case'))), false);
  assert.equal(canOpen(afterRead(out('forbidden'))), false);
});

test('AC-CAS-01-08: a case answer replaces the empty state and keeps its notice', () => {
  const findingCase = caseData() as unknown as FindingCase;
  const next = afterOpen(sending, out('case', { findingCase, created: true }));
  assert.equal(next.read?.kind, 'case');
  assert.equal(next.open?.created, true);
  assert.equal(next.opening, false);
});

test('AC-CAS-01-09/10: forbidden, session and replaced lock the panel', () => {
  for (const kind of ['forbidden', 'session', 'replaced'] as const) {
    const next = afterOpen(sending, out(kind));
    assert.equal(next.read?.kind, kind);
    assert.equal(next.open, null);
  }
});

test('AC-CAS-01-09: a 404 on the open keeps the read view and offers no open', () => {
  const next = afterOpen(sending, out('not-found'));
  assert.equal(next.read?.kind, 'not-opened');
  assert.equal(next.open?.kind, 'not-found');
  assert.equal(canOpen(next), false);
});

test('AC-CAS-01-11: 409, 5xx or network leave the open unknown and retryable', () => {
  for (const kind of ['conflict', 'unknown', 'not-opened'] as const) {
    const next = afterOpen(sending, out(kind));
    assert.equal(next.read?.kind, 'not-opened');
    assert.equal(openUnsettled(next), true, kind);
    assert.equal(canOpen(next), true);
  }
});

test('D14: integer VND with dot grouping; null is not recorded, never 0', () => {
  assert.equal(formatVnd(0), '0 đ');
  assert.equal(formatVnd(1250000), '1.250.000 đ');
  assert.equal(formatVnd(9007199254740991), '9.007.199.254.740.991 đ');
  assert.equal(formatVnd(null), 'Chưa ghi nhận');
});
