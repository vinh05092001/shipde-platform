import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkPilotDirs, judgePilotAcl, pilotRoot, readPilotAcl } from './agy-pool.mjs';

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

test('every agy user is checked in its own directory', () => {
  const seen = [];
  const results = checkPilotDirs({
    root: 'X:\\Pilot',
    read: (dir, user) => {
      seen.push([path.basename(dir), user]);
      return user === 'agy04' ? { error: 'exit 3' } : good();
    },
  });
  assert.deepEqual(
    seen.map(([d, u]) => d === u),
    Array(7).fill(true)
  );
  assert.deepEqual(
    results.filter((r) => !r.ok).map((r) => r.user),
    ['agy04']
  );
  assert.equal(pilotRoot({}), null);
  assert.equal(
    checkPilotDirs({ root: null }).every((r) => !r.ok),
    true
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
