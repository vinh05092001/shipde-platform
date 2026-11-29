import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { materializeArgs, modelFor, needsModelChoice } from './model-choice.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => JSON.parse(fs.readFileSync(path.join(HERE, name), 'utf8'));

test('every adapter that asks for a model has a valid choice for every risk level', () => {
  const adapters = read('adapters.json');
  const tiers = read('model-tiers.json');
  const asking = Object.entries(adapters).filter(([, a]) => needsModelChoice(a));
  assert.deepEqual(asking.map(([name]) => name).sort(), ['claude', 'codex']);
  for (const [name] of asking)
    for (const risk of ['L1', 'L2', 'L3', 'L4']) {
      const chosen = modelFor(tiers, name, risk);
      assert.equal(chosen.error, undefined, `${name} ${risk}: ${chosen.error}`);
    }
});

test('the real adapters get the documented CLI flags', () => {
  const adapters = read('adapters.json');
  const tiers = read('model-tiers.json');
  const codex = materializeArgs('codex', adapters.codex, { tiers, risk: 'L3' }).args;
  const top = tiers.adapters.codex.top;
  assert.deepEqual(codex.slice(codex.indexOf('-m'), codex.indexOf('-m') + 4), [
    '-m',
    top.model,
    '-c',
    'model_reasoning_effort=' + top.effort,
  ]);
  const claude = materializeArgs('claude', adapters.claude, { tiers, risk: 'L1' }).args;
  const l1 = tiers.adapters.claude.risks.L1;
  assert.deepEqual(claude.slice(-4), ['--model', l1.model, '--effort', l1.effort]);
});

test('L3 and L4 must use the top step', () => {
  const top = { model: 'big', effort: 'high' };
  const tiers = (step) => ({ adapters: { a: { top, risks: { L4: step } } } });
  assert.deepEqual(modelFor(tiers(top), 'a', 'L4'), top);
  assert.match(modelFor(tiers({ model: 'small', effort: 'high' }), 'a', 'L4').error, /top model/);
  assert.match(
    modelFor({ adapters: { a: { risks: { L3: top } } } }, 'a', 'L3').error,
    /no top step/
  );
});

test('a missing field, an effort the CLI rejects or an unknown risk is refused', () => {
  const one = (step) => ({ adapters: { a: { efforts: ['low', 'high'], risks: { L1: step } } } });
  assert.match(modelFor(one({ model: 'm' }), 'a', 'L1').error, /no L1 model and effort/);
  assert.match(modelFor(one({ model: 'm', effort: 'ultra' }), 'a', 'L1').error, /effort ultra/);
  assert.match(modelFor(one({ model: 'm', effort: 'low' }), 'a', 'L9').error, /unknown risk/);
  assert.match(modelFor({}, 'a', 'L1').error, /no entry for adapter a/);
});

test('argv is never built with a model or effort placeholder left in it', () => {
  const adapter = { args: ['--model', '{model}', '--effort', '{effort}', '{briefFile}'] };
  const tiers = { adapters: { a: { risks: { L1: { model: 'm', effort: 'low' } } } } };
  assert.deepEqual(
    materializeArgs('a', adapter, { tiers, risk: 'L1', values: { briefFile: 'b' } }).args,
    ['--model', 'm', '--effort', 'low', 'b']
  );
  assert.match(materializeArgs('a', adapter, { tiers: {}, risk: 'L1' }).error, /no entry/);
  // An adapter without placeholders is passed through unchanged.
  assert.deepEqual(materializeArgs('x', { args: ['exec'] }, {}).args, ['exec']);
});
