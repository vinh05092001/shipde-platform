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
