import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { filterWhere } from './exceptions-filters';
import { summaryQuery, workboxQuery } from './exceptions-input';
import { groupCounts, stateWhere } from './exceptions.service';

// FEAT-EXC-02 Slice A3 (D20-D22): tab groups, waybill search and the summary query.
const NOW = new Date('2026-12-10T10:00:00.000Z');

function fieldOf(parse: () => unknown) {
  try {
    parse();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET|%%|GHN_X/);
    return err.fields?.[0]?.field;
  }
  return undefined;
}

test('AC-EXC-02-16 q is normalised like a typed waybill and matched literally', () => {
  assert.equal(workboxQuery({ q: ' ghn 12\u00a0ab.c-9 ' }).q, 'GHN12AB.C-9');
  assert.equal(summaryQuery({ q: 'abc' }).q, 'ABC');
  assert.deepEqual(filterWhere({ q: 'ABC' }, NOW, null), [
    { tracking_code: { contains: 'ABC', mode: 'insensitive' } },
  ]);
  assert.equal(Object.hasOwn(workboxQuery({}), 'q'), false);
});

test('AC-EXC-02-16 q refuses wildcards, other characters and lengths outside 3..64', () => {
  const backslash = `AB${String.fromCharCode(92)}C`;
  for (const bad of ['ab', ' a b ', 'x'.repeat(65), '%%SECRET', 'GHN_X', backslash, 'ABC*', 'Đơn1'])
    assert.equal(
      fieldOf(() => workboxQuery({ q: bad })),
      'q',
      bad
    );
  assert.equal(
    fieldOf(() => workboxQuery({ q: ['ABC', 'DEF'] })),
    'q'
  );
  assert.equal(
    fieldOf(() => summaryQuery({ q: 'A_C' })),
    'q'
  );
  assert.equal(workboxQuery({ q: 'x'.repeat(64) }).q, 'X'.repeat(64));
});

test('AC-EXC-02-17 status_group picks the tab states; status and status_group never both', () => {
  assert.deepEqual(stateWhere(workboxQuery({})), {
    status: { notIn: ['RESCUED', 'RETURNED', 'UNRESOLVED'] },
  });
  assert.deepEqual(stateWhere(workboxQuery({ status_group: 'NEEDS_ACTION' })), {
    status: { notIn: ['RESCUED', 'RETURNED', 'UNRESOLVED'] },
  });
  assert.deepEqual(stateWhere(workboxQuery({ status_group: 'WAITING_REATTEMPT' })), {
    status: { in: ['REATTEMPT_REQUESTED', 'WAITING_REATTEMPT'] },
  });
  assert.deepEqual(stateWhere(workboxQuery({ status_group: 'RESCUED' })), {
    status: { in: ['RESCUED'] },
  });
  assert.deepEqual(stateWhere(workboxQuery({ status_group: 'RETURNS' })), {
    status: { in: ['RETURNING', 'RETURNED'] },
  });
  const all = stateWhere(workboxQuery({ status_group: 'ALL' })) as { status: { in: string[] } };
  assert.equal(all.status.in.length, 10);
  assert.deepEqual(stateWhere(workboxQuery({ status: 'CONTACTING' })), { status: 'CONTACTING' });
  assert.equal(
    fieldOf(() => workboxQuery({ status: 'OPEN', status_group: 'ALL' })),
    'status_group'
  );
  assert.equal(
    fieldOf(() => workboxQuery({ status_group: 'OPEN' })),
    'status_group'
  );
  assert.equal(
    fieldOf(() => workboxQuery({ status_group: ['ALL', 'ALL'] })),
    'status_group'
  );
});

test('AC-EXC-02-18 the summary query takes the list filters but no paging or state', () => {
  assert.deepEqual(summaryQuery({}), {});
  assert.deepEqual(summaryQuery({ type: 'PICKUP_DELAY', due_state: 'OVERDUE', cod_min: '5' }), {
    type: 'PICKUP_DELAY',
    due_state: 'OVERDUE',
    cod_min: 5,
  });
  for (const key of ['page', 'page_size', 'status', 'status_group', 'other'])
    assert.equal(
      fieldOf(() => summaryQuery({ [key]: '1' })),
      'query',
      key
    );
  assert.equal(
    fieldOf(() => summaryQuery({ cod_min: '9', cod_max: '1' })),
    'cod_max'
  );
});

test('AC-EXC-02-18 tab counts come from the per-state counts', () => {
  const counts = groupCounts(
    new Map([
      ['OPEN', 4],
      ['WAITING_REATTEMPT', 2],
      ['REATTEMPT_REQUESTED', 1],
      ['RETURNING', 3],
      ['RETURNED', 5],
      ['RESCUED', 6],
      ['UNRESOLVED', 7],
    ])
  );
  assert.deepEqual(counts, {
    NEEDS_ACTION: 10,
    WAITING_REATTEMPT: 3,
    RESCUED: 6,
    RETURNS: 8,
    ALL: 28,
  });
  assert.deepEqual(groupCounts(new Map()), {
    NEEDS_ACTION: 0,
    WAITING_REATTEMPT: 0,
    RESCUED: 0,
    RETURNS: 0,
    ALL: 0,
  });
});
