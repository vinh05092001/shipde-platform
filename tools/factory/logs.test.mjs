import test from 'node:test';
import assert from 'node:assert/strict';
import { bound, redact } from './logs.mjs';

test('common token shapes and secret-named variables are redacted', () => {
  const text = [
    `key sk-${'a'.repeat(30)}`,
    `gh ghp_${'b'.repeat(36)}`,
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz',
    'GITHUB_TOKEN=abc123 DB_PASSWORD: hunter2 PLAIN=visible',
  ].join('\n');
  const out = redact(text);
  assert.doesNotMatch(out, /a{30}|b{36}|abcdefghijklmnop|abc123|hunter2/);
  assert.match(out, /Bearer \[REDACTED\]/);
  assert.match(out, /GITHUB_TOKEN=\[REDACTED\]/);
  assert.match(out, /PLAIN=visible/);
});

test('test summaries survive redaction', () => {
  const summary = 'ℹ tests 3\nℹ pass 3\nℹ fail 0';
  assert.equal(redact(summary), summary);
});

test('large logs keep their head and tail', () => {
  const text = 'HEAD' + 'x'.repeat(3 * 1024 * 1024) + 'TAIL';
  const out = bound(text);
  assert.ok(Buffer.byteLength(out) < 2.2 * 1024 * 1024);
  assert.ok(out.startsWith('HEAD'));
  assert.ok(out.endsWith('TAIL'));
  assert.match(out, /bytes dropped by the runner/);
});

test('the sink redacts and caps output while it streams', async () => {
  const { createLogSink } = await import('./logs.mjs');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const file = path.join(os.tmpdir(), `sink-${Date.now()}.log`);
  const sink = createLogSink(file, { maxBytes: 200 });
  // A secret split across two chunks is still redacted.
  sink.write(Buffer.from('start key sk-' + 'a'.repeat(15)));
  sink.write(Buffer.from('b'.repeat(15) + ' end\n'));
  for (let i = 0; i < 50; i += 1) sink.write(Buffer.from(`line ${i} ${'x'.repeat(20)}\n`));
  const { written, dropped } = sink.end();
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /\[REDACTED\]/);
  assert.doesNotMatch(text, /sk-a{15}b{15}/);
  assert.ok(written <= 200);
  assert.ok(dropped > 0);
  assert.match(text, /bytes dropped by the runner at write time/);
});

test(
  'the state directory is private to this user',
  { skip: process.platform !== 'win32' && 'icacls is Windows-only' },
  async () => {
    const { makePrivateDir } = await import('./logs.mjs');
    const { spawnSync } = await import('node:child_process');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = path.join(os.tmpdir(), `private-${Date.now()}`);
    assert.equal(makePrivateDir(dir), true);
    const acl = spawnSync('icacls', [dir], { encoding: 'utf8' }).stdout;
    assert.doesNotMatch(acl, /Authenticated Users|BUILTIN\\Users|Everyone/i);
    assert.match(acl, new RegExp(process.env.USERNAME, 'i'));
  }
);
