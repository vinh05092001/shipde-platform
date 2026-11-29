import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAdapter } from './contract.mjs';

const FAKE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'test-fixtures',
  'fake-cli.mjs'
);
const fake = (mode, extra = {}) => ({
  command: process.execPath,
  versionArgs: [FAKE, '--version'],
  args: [FAKE],
  env: { FAKE_CLI_MODE: mode },
  ...extra,
});

test('a CLI that prints a version passes the cheap check', async () => {
  const r = await checkAdapter('fake', fake('ok'));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.version, 'fake-cli 1.2.3');
});

test('a CLI that cannot report a version fails', async () => {
  const r = await checkAdapter('fake', fake('no-version'));
  assert.equal(r.ok, false);
  assert.ok(r.reasons.some((x) => x.includes('no version number')));
});

test('the live check reads usage with the declared parser, or fails', async () => {
  const good = await checkAdapter('fake', fake('ok', { usageParser: 'json-usage' }), {
    live: true,
  });
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.equal(good.live.upstreamModel, 'fake-model-2');
  const bad = await checkAdapter('fake', fake('no-usage', { usageParser: 'json-usage' }), {
    live: true,
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.reasons.some((x) => x.includes('found no usage')));
});
