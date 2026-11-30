import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkCodexProfile } from './codex-profiles.mjs';
import { judgePoolRootAcl, readPoolRootAcl } from './codex-pool-acl.mjs';

const ME = 'S-1-5-21-1-2-3-1001';
const GROUP = 'S-1-5-21-1-2-3-1003';
const entry = (sid, rights, flags = 'ContainerInherit, ObjectInherit', extra = {}) => ({
  sid,
  type: 'Allow',
  rights,
  inherited: false,
  flags,
  ...extra,
});
const root = (extra = []) => ({
  me: ME,
  group: GROUP,
  owner: ME,
  protected: true,
  entries: [entry('S-1-5-18', 'FullControl'), entry(ME, 'FullControl'), ...extra],
});

test('the pool root may be operator and SYSTEM only, or add a non-inheriting sandbox read', () => {
  assert.equal(judgePoolRootAcl(root()).ok, true);
  assert.equal(
    judgePoolRootAcl(root([entry(GROUP, 'ReadAndExecute, Synchronize', 'None')])).ok,
    true
  );
});

test('the sandbox read with inheritance, more rights, or any other entry fails closed', () => {
  for (const extra of [
    // The entry Codex's elevated sandbox added on this machine: it reaches every profile.
    [entry(GROUP, 'ReadAndExecute, Synchronize')],
    [entry(GROUP, 'Modify, Synchronize', 'None')],
    [entry(GROUP, 'ReadAndExecute', 'None', { type: 'Deny' })],
    [entry(GROUP, 'ReadAndExecute', 'None', { inherited: true })],
    [entry('S-1-5-11', 'ReadAndExecute', 'None')], // Authenticated Users
  ])
    assert.equal(judgePoolRootAcl(root(extra)).ok, false, JSON.stringify(extra));
  // Without a sandbox group on the machine, its SID is just another foreign entry.
  assert.equal(
    judgePoolRootAcl({ ...root([entry(GROUP, 'ReadAndExecute', 'None')]), group: null }).ok,
    false
  );
  assert.equal(judgePoolRootAcl({ ...root(), owner: GROUP }).ok, false);
  assert.equal(judgePoolRootAcl({ ...root(), protected: false }).ok, false);
  assert.equal(judgePoolRootAcl({ ...root(), entries: [entry(ME, 'FullControl')] }).ok, false);
  assert.match(judgePoolRootAcl({ error: 'exit 3, ObjectNotFound' }).reason, /cannot read/);
});

test('a profile is refused when the pool root fails, before the profile is looked at', () => {
  const calls = [];
  const r = checkCodexProfile('codex-1', 'X:\\nowhere', {
    rootCheck: (dir) => {
      calls.push(dir);
      return {
        ok: false,
        reason: 'the sandbox group may only read the pool root, without inheritance',
      };
    },
  });
  assert.equal(r.ok, false);
  assert.match(r.reason, /only read the pool root/);
  assert.deepEqual(calls, ['X:\\nowhere']);
  assert.equal(checkCodexProfile('codex-9', 'X:\\nowhere').ok, false);
});

test(
  'a real directory reads back with rights and inheritance flags',
  { skip: process.platform !== 'win32' },
  (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-root-secret-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const acl = readPoolRootAcl(dir);
    assert.equal(acl.error, undefined, JSON.stringify(acl));
    assert.ok(
      acl.entries.every((e) => typeof e.flags === 'string' && typeof e.rights === 'string')
    );
    // A fresh temp directory inherits, so it is not an acceptable pool root.
    assert.equal(judgePoolRootAcl(acl).ok, false);
    const missing = readPoolRootAcl(path.join(dir, 'missing'));
    assert.ok(missing.error && !missing.error.includes('pool-root-secret'));
  }
);
