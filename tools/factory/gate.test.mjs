import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTestCounts } from './gate.mjs';

const block = ({ pass, fail = 0, skip = 0, todo = 0, ran }) =>
  [
    'bun test v1.4.5 (a7733435c)',
    '',
    ` ${pass} pass`,
    skip ? ` ${skip} skip` : null,
    todo ? ` ${todo} todo` : null,
    ` ${fail} fail`,
    `Ran ${ran} tests across 1 file. [12.00ms]`,
  ]
    .filter((line) => line !== null)
    .join('\n');

test('chained bun test runs: counts are summed over every summary block', () => {
  const text = [
    block({ pass: 4, ran: 4 }),
    block({ pass: 2, skip: 1, ran: 3 }),
    block({ pass: 5, fail: 1, todo: 1, ran: 7 }),
  ].join('\n');
  assert.deepEqual(parseTestCounts(text), {
    tests: 14,
    pass: 11,
    fail: 1,
    skipped: 1,
    todo: 1,
    cancelled: 0,
  });
});

test('a skip only in a later chained file is still reported', () => {
  const text = [block({ pass: 3, ran: 3 }), block({ pass: 1, skip: 1, ran: 2 })].join('\n');
  const counts = parseTestCounts(text);
  assert.equal(counts.skipped, 1);
  assert.equal(counts.tests, 5);
  assert.equal(counts.pass, 4);
});

test('bun errors outside a test count as failures; no summary gives null', () => {
  const text = ` 2 pass\n 0 fail\n 1 error\nRan 2 tests across 1 file. [1.00ms]`;
  assert.equal(parseTestCounts(text).fail, 1);
  assert.equal(parseTestCounts('nothing here'), null);
});

test('node --test summary is unchanged', () => {
  const text = 'ℹ tests 3\nℹ pass 3\nℹ fail 0\nℹ skipped 0\nℹ todo 0\nℹ cancelled 0\n';
  assert.deepEqual(parseTestCounts(text), {
    tests: 3,
    pass: 3,
    fail: 0,
    skipped: 0,
    todo: 0,
    cancelled: 0,
  });
});
