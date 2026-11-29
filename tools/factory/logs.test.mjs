import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { bound, createLogSink, makePrivateDir, redact } from './logs.mjs';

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

test('the sink redacts and caps output while it streams', () => {
  const file = path.join(os.tmpdir(), `sink-${Date.now()}.log`);
  const sink = createLogSink(file, { maxBytes: 200 });
  // A secret split across two chunks is still redacted.
  sink.write('stdout', Buffer.from('start key sk-' + 'a'.repeat(15)));
  sink.write('stdout', Buffer.from('b'.repeat(15) + ' end\n'));
  for (let i = 0; i < 50; i += 1)
    sink.write('stdout', Buffer.from(`line ${i} ${'x'.repeat(20)}\n`));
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
    const { spawnSync } = await import('node:child_process');
    const dir = path.join(os.tmpdir(), `private-${Date.now()}`);
    fs.mkdirSync(dir);
    const foreign = spawnSync('icacls', [dir, '/grant', '*S-1-1-0:(OI)(CI)RX'], {
      encoding: 'utf8',
    });
    assert.equal(foreign.status, 0, foreign.stderr);
    const result = makePrivateDir(dir);
    assert.equal(result.ok, true, JSON.stringify(result));
    const acl = spawnSync('icacls', [dir], { encoding: 'utf8' }).stdout;
    assert.doesNotMatch(acl, /Authenticated Users|BUILTIN\\Users|Everyone/i);
    assert.match(acl, new RegExp(process.env.USERNAME, 'i'));
  }
);

test('split UTF-8 and redaction stay on their own streams through end', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-log-streams-'));
  const file = path.join(dir, 'stream.log');
  const sink = createLogSink(file);
  const text = Buffer.from('café');
  sink.write('stdout', text.subarray(0, text.length - 1));
  sink.write('stderr', Buffer.from('GITHUB_TOKEN=fixture-value\n'));
  sink.write('stdout', text.subarray(text.length - 1));
  assert.equal(sink.end().stdoutTail, 'café\n');
  assert.equal(fs.readFileSync(file, 'utf8'), 'GITHUB_TOKEN=[REDACTED]\ncafé\n');
});

test('log caps include markers and never append to an existing log', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-log-cap-'));
  for (const cap of [8, 128]) {
    const file = path.join(dir, String(cap));
    const sink = createLogSink(file, { maxBytes: cap });
    sink.write('stdout', Buffer.from('x'.repeat(150)));
    sink.write('stdout', Buffer.from('discarded suffix\nOK\n'));
    const result = sink.end();
    assert.ok(result.dropped > 0);
    assert.ok(fs.statSync(file).size <= cap);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /discarded suffix/);
    if (cap === 128) assert.match(fs.readFileSync(file, 'utf8'), /^OK\n/);
    assert.throws(() => createLogSink(file, { maxBytes: cap }), { code: 'EEXIST' });
  }
});

test('a complete oversized stdout line cannot prove structured usage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-log-incomplete-'));
  const sink = createLogSink(path.join(dir, 'stream.log'), { maxBytes: 128 });
  sink.write('stdout', Buffer.from('x'.repeat(200) + '\n'));
  assert.equal(sink.end().stdoutTruncated, true);
});

test(
  'the private-dir proof works when a POSIX whoami comes first on PATH (Git Bash)',
  { skip: process.platform !== 'win32' && 'Windows-only' },
  async () => {
    const { execFileSync, spawnSync } = await import('node:child_process');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    // Git for Windows ships its POSIX tools in <git>/usr/bin, next to mingw64.
    const execPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
    const posixBin = path.resolve(execPath, '..', '..', '..', 'usr', 'bin');
    if (!fs.existsSync(path.join(posixBin, 'whoami.exe'))) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sid-path-'));
    const logs = new URL('./logs.mjs', import.meta.url).href;
    const r = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { makePrivateDir } = await import(${JSON.stringify(logs)});` +
          `console.log(JSON.stringify(makePrivateDir(${JSON.stringify(dir)})));`,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${posixBin}${path.delimiter}${process.env.PATH}` },
      }
    );
    assert.equal(r.status, 0, r.stderr);
    const result = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.equal(result.ok, true, result.reason);
  }
);

test('Windows tools resolve under SystemRoot only; without it there is no trusted path', async () => {
  const path = await import('node:path');
  const { systemTool } = await import('./logs.mjs');
  assert.equal(
    systemTool(['icacls.exe'], { SYSTEMROOT: 'X:\Win' }),
    path.join('X:\Win', 'System32', 'icacls.exe')
  );
  assert.equal(systemTool(['icacls.exe'], { PATH: '/usr/bin' }), null);
});

test('a failed ACL readback reports exit code and error category, not paths or output', async () => {
  const { aclEntries } = await import('./logs.mjs');
  const failed = aclEntries('C:\secret-path', {
    run: () => ({
      status: 3,
      stdout: '',
      stderr: 'ACL_ERROR PermissionDenied UnauthorizedAccessException\nat C:\secret-path',
    }),
  });
  assert.deepEqual(failed, { error: 'exit 3, PermissionDenied UnauthorizedAccessException' });
  const notJson = aclEntries('C:\secret-path', {
    run: () => ({ status: 0, stdout: 'C:\secret-path warning text', stderr: '' }),
  });
  assert.deepEqual(notJson, { error: 'output is not JSON' });
});

test(
  'the ACL readback returns SIDs for a real directory',
  { skip: process.platform !== 'win32' && 'Windows-only' },
  async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { aclEntries } = await import('./logs.mjs');
    const r = aclEntries(fs.mkdtempSync(path.join(os.tmpdir(), 'acl-read-')));
    assert.equal(r.error, undefined, r.error);
    assert.match(r.owner, /^S-1-/);
    assert.ok(r.entries.length > 0);
    for (const e of r.entries) assert.match(e.sid, /^S-1-/);
  }
);

test(
  'ACL readback works with PowerShell module autoloading disabled',
  { skip: process.platform !== 'win32' && 'Windows-only' },
  async () => {
    const { aclEntries, systemTool } = await import('./logs.mjs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acl-no-autoload-'));
    try {
      const result = aclEntries(dir, {
        run(parts, args) {
          const script = "$PSModuleAutoLoadingPreference = 'None'; " + args.at(-1);
          return spawnSync(systemTool(parts), [...args.slice(0, -1), script], {
            encoding: 'utf8',
            windowsHide: true,
          });
        },
      });
      assert.equal(result.error, undefined, result.error);
      assert.match(result.owner, /^S-1-/);
      assert.ok(result.entries.length);
    } finally {
      fs.rmdirSync(dir);
    }
  }
);

test(
  'ACL provisioning normalizes the Windows Administrators owner and verifies the result',
  { skip: process.platform !== 'win32' && 'Windows-only' },
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acl-admin-owner-'));
    const user = 'S-1-5-21-10-20-30-1001';
    const admin = 'S-1-5-32-544';
    const system = 'S-1-5-18';
    const entries = [user, system].map((sid) => ({ sid, type: 'Allow', inherited: false }));
    try {
      for (const [original, readOnly, updateSticks, expected] of [
        [admin, false, true, true],
        [admin, false, false, false],
        [admin, true, true, false],
        ['S-1-5-21-10-20-30-2001', false, true, false],
      ]) {
        let owner = original;
        let writes = 0;
        let ownerWrites = 0;
        const result = makePrivateDir(dir, {
          readOnly,
          run(parts, args) {
            if (parts[0] === 'icacls.exe') {
              writes++;
              if (args[1] === '/setowner') {
                assert.deepEqual(args, [dir, '/setowner', '*' + user]);
                ownerWrites++;
                if (updateSticks) owner = user;
              }
              return { status: 0, stdout: '' };
            }
            const stdout = args.at(-1).includes('WindowsIdentity')
              ? user
              : JSON.stringify({ owner, protected: true, entries });
            return { status: 0, stdout };
          },
        });
        assert.equal(result.ok, expected, result.reason);
        assert.equal(ownerWrites, original === admin && !readOnly ? 1 : 0);
        if (readOnly) assert.equal(writes, 0);
      }
    } finally {
      fs.rmdirSync(dir);
    }
  }
);
