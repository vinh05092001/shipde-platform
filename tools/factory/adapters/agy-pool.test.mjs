import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AGY_USERS,
  checkPilotDirs,
  isRealDirectory,
  judgePilotAcl,
  pilotRoot,
  readPilotAcl,
} from './agy-pool.mjs';

const ME = 'S-1-5-21-1-2-3-1001';
const AGY = 'S-1-5-21-1-2-3-1002';
const entry = (sid, rights) => ({ sid, type: 'Allow', rights, inherited: false });
const good = () => ({
  me: ME,
  agy: AGY,
  owner: ME,
  protected: true,
  entries: [
    entry('S-1-5-18', 'FullControl'),
    entry('S-1-5-32-544', 'FullControl'),
    entry(ME, 'FullControl'),
    entry(AGY, 'Modify, Synchronize'),
  ],
});

test('the provisioned ACL is accepted exactly', () => {
  assert.equal(judgePilotAcl(good()).ok, true);
});

test('any extra, inherited, denied or wider entry fails closed', () => {
  const cases = [
    (a) => a.entries.push(entry('S-1-5-11', 'ReadAndExecute')), // Authenticated Users
    (a) => (a.entries[3] = entry(AGY, 'FullControl')), // agy user may not own the ACL
    (a) => (a.entries[3] = { ...a.entries[3], inherited: true }),
    (a) => (a.entries[0] = { ...a.entries[0], type: 'Deny' }),
    (a) => a.entries.splice(1, 1), // Administrators missing
    (a) => (a.owner = AGY),
    (a) => (a.protected = false),
    (a) => (a.agy = undefined),
  ];
  for (const change of cases) {
    const acl = good();
    change(acl);
    assert.equal(judgePilotAcl(acl).ok, false, JSON.stringify(acl));
  }
  assert.match(
    judgePilotAcl({ error: 'exit 3, ObjectNotFound IOException' }).reason,
    /cannot read/
  );
});

const rootAcl = () => {
  const a = good();
  a.agy = null;
  a.entries = a.entries.slice(0, 3);
  return a;
};

test('every agy user is checked in its own directory under a private root', () => {
  const seen = [];
  const results = checkPilotDirs({
    root: 'X:\\Pilot',
    realDir: () => true,
    read: (dir, user) => {
      seen.push(user);
      if (user === null) return rootAcl();
      return user === 'agy04' ? { error: 'exit 3' } : good();
    },
  });
  // agy08 coordinates and is never a worker.
  const workers = [1, 2, 3, 4, 5, 6, 7, 9].map((n) => 'agy0' + n).concat('agy10');
  assert.deepEqual(AGY_USERS, workers);
  assert.deepEqual(seen, [null, ...workers]);
  assert.deepEqual(
    results.filter((r) => !r.ok).map((r) => r.user),
    ['agy04']
  );
  assert.match(results[0].reason, /^ACL only/);
  assert.equal(pilotRoot({}), null);
  assert.equal(
    checkPilotDirs({ root: null }).every((r) => !r.ok),
    true
  );
});

test('a root with an extra entry, or a link instead of a directory, blocks every agy user', () => {
  const widerRoot = () => {
    const a = rootAcl();
    a.entries.push(entry('S-1-5-11', 'ReadAndExecute'));
    return a;
  };
  for (const [read, realDir, reason] of [
    [
      (dir, user) => (user === null ? widerRoot() : good()),
      () => true,
      /pilot root: unexpected entry/,
    ],
    [
      (dir, user) => (user === null ? rootAcl() : good()),
      (dir) => dir === 'X:\\Pilot',
      /not a real directory/,
    ],
    [() => good(), () => false, /pilot root is not a real directory/],
  ]) {
    const results = checkPilotDirs({ root: 'X:\\Pilot', read, realDir });
    assert.equal(results.length, 9);
    assert.ok(results.every((r) => !r.ok));
    assert.match(results[0].reason, reason);
  }
  const link = { isDirectory: () => true, isSymbolicLink: () => true };
  assert.equal(
    isRealDirectory('x', () => link),
    false
  );
  assert.equal(
    isRealDirectory('x', () => {
      throw new Error('ENOENT');
    }),
    false
  );
});

test(
  'a real directory with an unknown agy user reads back as an error without its path',
  { skip: process.platform !== 'win32' },
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pilot-secret-'));
    const acl = readPilotAcl(dir, 'no-such-user-shipde-test');
    assert.ok(acl.error, JSON.stringify(acl));
    assert.ok(!acl.error.includes(dir) && !acl.error.includes('agy-pilot-secret'));
    assert.equal(judgePilotAcl(acl).ok, false);
  }
);
