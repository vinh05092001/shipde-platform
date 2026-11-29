import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { confirmedRed, modelLadder, needsModelChoice, stepForRound } from './model-choice.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => JSON.parse(fs.readFileSync(path.join(HERE, name), 'utf8'));

test('every adapter that asks for a model has a valid ladder for every risk level', () => {
  const adapters = read('adapters.json');
  const tiers = read('model-tiers.json');
  const asking = Object.entries(adapters).filter(([, a]) => needsModelChoice(a));
  assert.deepEqual(asking.map(([name]) => name).sort(), ['claude', 'codex']);
  for (const [name] of asking) {
    for (const risk of ['L1', 'L2', 'L3', 'L4']) {
      const chosen = modelLadder(tiers, name, risk);
      assert.equal(chosen.error, undefined, `${name} ${risk}: ${chosen.error}`);
    }
  }
});

test('L3 and L4 must use the top step on every round', () => {
  const top = { model: 'big', effort: 'high' };
  const tiers = (ladder) => ({ adapters: { a: { top, ladders: { L4: ladder } } } });
  assert.deepEqual(modelLadder(tiers([top, top]), 'a', 'L4').ladder, [top, top]);
  assert.match(
    modelLadder(tiers([{ model: 'small', effort: 'high' }, top]), 'a', 'L4').error,
    /must use the top model/
  );
  assert.match(
    modelLadder({ adapters: { a: { ladders: { L3: [top] } } } }, 'a', 'L3').error,
    /no top step/
  );
});

test('a ladder with a missing field or an effort the CLI rejects is refused', () => {
  const ladder = (step) => ({
    adapters: { a: { efforts: ['low', 'high'], ladders: { L1: [step] } } },
  });
  assert.match(modelLadder(ladder({ model: 'm' }), 'a', 'L1').error, /without model and effort/);
  assert.match(
    modelLadder(ladder({ model: 'm', effort: 'ultra' }), 'a', 'L1').error,
    /effort ultra/
  );
  assert.match(modelLadder({}, 'a', 'L1').error, /no entry for adapter a/);
});

test('the step moves up one per round and stays on the last', () => {
  const l = ['s0', 's1'];
  assert.deepEqual(
    [0, 1, 2, 5].map((r) => stepForRound(l, r)),
    ['s0', 's1', 's1', 's1']
  );
});

test('only catalog checks that ran and failed count as a confirmed RED', () => {
  assert.equal(confirmedRed(['VERIFY_FAILED: unit exit 1', 'VERIFY_COUNTS: unit pass 3/4']), true);
  for (const f of [
    [],
    ['VERIFY_TIMEOUT: unit'],
    ['WRITER_TIMEOUT: killed at the wall-time budget'],
    ['WRITER_EXIT: 1'],
    ['VERIFY_NO_COUNTS: unit printed no test summary'],
    ['OUT_OF_SCOPE: other.txt'],
    ['VERIFY_FAILED: unit exit 1', 'ITEM_DEADLINE: no time left before e2e'],
  ])
    assert.equal(confirmedRed(f), false, JSON.stringify(f));
});
