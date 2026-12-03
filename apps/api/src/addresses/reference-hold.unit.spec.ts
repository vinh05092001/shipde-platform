import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import { activeReference, resolveCanonical } from './canonical-address';
import { AddressReferenceStore, type ReferenceWriter } from './reference-store';

/**
 * FEAT-ADR-01 A2 review round 4 (D15.3): the write holds the EXACT version it matches against
 * until it commits. The fake models PostgreSQL READ COMMITTED row locks: a plain read sees the
 * last committed rows; a locking read waits for a row's writer and then returns the row's latest
 * committed version; a locking read filtered on `status` re-checks the filter after the wait and
 * skips a row that no longer matches; an activation waits for every share lock on the old row.
 */

type Row = { id: string; label: string; status: string };
const unit = (version: string, ward: string) =>
  [
    {
      code: '79',
      level: 'PROVINCE',
      unit_type: 'Thành phố',
      name: 'Hồ Chí Minh',
      parent_code: null,
    },
    { code: ward, level: 'WARD', unit_type: 'Phường', name: 'Bến Nghé', parent_code: '79' },
  ].map((u) => ({ ...u, version_id: version, aliases: u.level === 'PROVINCE' ? ['hcm'] : [] }));
const UNITS = [...unit('ver-1', '26740'), ...unit('ver-2', '26750'), ...unit('ver-3', '26760')];
const label = (n: number) => `v2.${n}.0+${String(n).repeat(12)}`;
const TEXT = { province: 'HCM', district: null, ward: 'Bến Nghé' };
const choice = (n: number, ward: string) => ({
  reference_version: label(n),
  province_code: '79',
  district_code: null,
  ward_code: ward,
});

function rowLockDatabase(active: number | null = 1) {
  const rows = new Map<string, Row>(
    [1, 2, 3].map((n) => [
      `ver-${n}`,
      { id: `ver-${n}`, label: label(n), status: n === active ? 'ACTIVE' : 'IMPORTED' },
    ])
  );
  const exclusive = new Map<string, string>();
  const shared = new Map<string, Set<string>>();
  const log: string[] = [];
  let wake: (() => void)[] = [];
  const changed = () => {
    const waiting = wake;
    wake = [];
    for (const resolve of waiting) resolve();
  };
  const until = async (ready: () => boolean) => {
    while (!ready()) await new Promise<void>((resolve) => wake.push(resolve));
  };
  const copy = (row: Row | undefined) => (row ? { ...row } : undefined);
  const activeRow = () => [...rows.values()].find((row) => row.status === 'ACTIVE');

  /** A writer's transaction client; `commit` releases its share locks. */
  function writer(name: string) {
    const share = async (id: string) => {
      await until(() => !exclusive.has(id));
      shared.set(id, (shared.get(id) ?? new Set()).add(name));
      log.push(`${name}:share(${id})`);
      changed();
    };
    const tx = {
      addressReferenceVersion: {
        findFirst: async () => copy(activeRow()) ?? null,
      },
      addressReferenceUnit: {
        findMany: async ({ where }: { where: { version_id: string } }) =>
          UNITS.filter((u) => u.version_id === where.version_id),
      },
      $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
        const text = sql.join('?');
        assert.ok(text.includes('address_reference_versions') && text.includes('FOR SHARE'));
        if (/WHERE\s+id\s*=/.test(text)) {
          const id = String(values[0]);
          if (!rows.has(id)) return [];
          log.push(`${name}:wait(${id})`);
          await share(id);
          return [copy(rows.get(id))];
        }
        // `WHERE status = 'ACTIVE' FOR SHARE`: the statement snapshot's rows, re-checked after
        // each wait; a row that no longer matches is skipped and nothing newer is seen.
        const locked: Row[] = [];
        for (const id of [...rows.values()].filter((r) => r.status === 'ACTIVE').map((r) => r.id)) {
          log.push(`${name}:wait(${id})`);
          await until(() => !exclusive.has(id));
          if (rows.get(id)?.status !== 'ACTIVE') continue;
          await share(id);
          locked.push({ ...(rows.get(id) as Row) });
        }
        return locked;
      },
    };
    return {
      tx: tx as unknown as ReferenceWriter,
      commit: () => {
        for (const holders of shared.values()) holders.delete(name);
        log.push(`${name}:commit`);
        changed();
      },
    };
  }

  /** An activation from `from` to `to`: takes the old row's write lock, then commits. */
  async function activate(name: string, from: number, to: number) {
    const id = `ver-${from}`;
    await until(() => !exclusive.has(id) && !shared.get(id)?.size);
    exclusive.set(id, name);
    log.push(`${name}:locked(${id})`);
    return () => {
      (rows.get(id) as Row).status = 'INACTIVE';
      (rows.get(`ver-${to}`) as Row).status = 'ACTIVE';
      exclusive.delete(id);
      log.push(`${name}:commit`);
      changed();
    };
  }

  const store = new AddressReferenceStore({} as PrismaService);
  return { writer, activate, log, store, rows };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test('round 4 repro: V1->V2 during the wait, then V2->V3 waits for the write to commit', async () => {
  const db = rowLockDatabase();
  const commitA1 = await db.activate('A1', 1, 2);
  const w = db.writer('W');
  const pending = activeReference(db.store, w.tx);
  await settle();
  assert.deepEqual(db.log, ['A1:locked(ver-1)', 'W:wait(ver-1)'], 'the write waits on V1');
  commitA1();
  const set = await pending;
  assert.equal(set.version, label(2), 'the write matches against the version it holds');
  const codes = resolveCanonical(TEXT, choice(2, '26750'), set, 'canonical_address');
  assert.equal(codes.ward_code, '26750');
  assert.equal(codes.reference_version, label(2));

  // A second activation after matching must wait until the write commits.
  let a2Locked = false;
  const a2 = db.activate('A2', 2, 3).then((commit) => {
    a2Locked = true;
    return commit;
  });
  await settle();
  assert.equal(a2Locked, false, 'V2 -> V3 waits for the share lock on V2');
  w.commit();
  (await a2)();
  const tail = db.log.slice(db.log.indexOf('A1:commit'));
  assert.deepEqual(tail, [
    'A1:commit',
    'W:share(ver-1)',
    'W:wait(ver-2)',
    'W:share(ver-2)',
    'W:commit',
    'A2:locked(ver-2)',
    'A2:commit',
  ]);
});

test('a choice naming the version replaced during the wait is REFERENCE_CHANGED', async () => {
  const db = rowLockDatabase();
  const commitA1 = await db.activate('A1', 1, 2);
  const pending = activeReference(db.store, db.writer('W').tx);
  await settle();
  commitA1();
  const set = await pending;
  assert.throws(
    () => resolveCanonical(TEXT, choice(1, '26740'), set, 'canonical_address'),
    (error: unknown) => {
      assert.ok(error instanceof CanonicalApiException);
      const body = error.getResponse() as { error: { fields: { code: string }[] } };
      assert.deepEqual(
        body.error.fields.map((f) => f.code),
        ['REFERENCE_CHANGED']
      );
      return true;
    }
  );
});

test('a version that keeps changing is a retryable 503 after a bounded number of tries', async () => {
  const db = rowLockDatabase();
  const reads: string[] = [];
  // Every locking read finds the row it just read already replaced.
  const tx = {
    addressReferenceVersion: {
      findFirst: async () => {
        reads.push('read');
        return { id: 'ver-1', label: label(1) };
      },
    },
    addressReferenceUnit: { findMany: async () => [] },
    $queryRaw: async () => [{ id: 'ver-1', label: label(1), status: 'INACTIVE' }],
  } as unknown as ReferenceWriter;
  await assert.rejects(activeReference(db.store, tx), (error: unknown) => {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.getStatus(), 503);
    const body = error.getResponse() as { error: { retryable: boolean } };
    assert.equal(body.error.retryable, true);
    return true;
  });
  assert.equal(reads.length, 3);
});

test('without an active version the seed answers and nothing is locked', async () => {
  const db = rowLockDatabase(null);
  const set = await activeReference(db.store, db.writer('W').tx);
  assert.equal(set.units.length > 0, true);
  assert.deepEqual(db.log, []);
});
