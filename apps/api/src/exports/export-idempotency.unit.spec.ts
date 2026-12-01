import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { fixture } from './user-export.fixture';
import { ExportMaintenance } from './export-maintenance';
import type { PrismaService } from '../prisma/prisma.service';

const key = 'export-request-123';

test('AC-COM-05-16 replays the stored CSV job once per merchant', async () => {
  const f = fixture(['iam:manage_users']);
  const original = await f.create(key, { status: 'active', role: 'OWNER', clamp: true });
  const replay = await f.create(key, { clamp: true, role: 'OWNER', status: 'active' });
  assert.deepEqual(replay.data, original.data);
  assert.deepEqual(
    replay.data.row_results?.map((r) => r.entity_id),
    ['u-1']
  );
  assert.deepEqual((await f.inspect(original.data.id)).data, original.data);
  assert.equal(f.reads.files, 0, 'create, replay and inspect only read metadata');
  assert.equal(f.audits.length, 1);
  await f.download(original.data.id);
  assert.equal(f.reads.files, 1);
  assert.deepEqual(f.writes, { jobs: 1, files: 1 });
  assert.equal(f.audits.length, 2);

  const other = await f.create(key, { status: 'active', role: 'OWNER', clamp: true }, 'shop-b');
  assert.notEqual(other.data.id, original.data.id);
  assert.equal(other.data.merchant_id, 'shop-b');
  assert.deepEqual(f.writes, { jobs: 2, files: 2 });
  assert.equal(f.audits.length, 3);
});

test('AC-COM-05-16 expiry releases a suspended merchant’s key and recovers its stale jobs', async () => {
  const f = fixture(['iam:manage_users']);
  const expired = await f.create(key);
  f.job()!.expires_at = new Date(0);
  const stale = await f.create();
  const pending = f.job()!;
  pending.created_at = new Date(0);
  pending.status = 'pending';
  const other = await f.create(key, undefined, 'shop-b');
  const merchants = [
    { id: 'shop-a', status: 'suspended' },
    { id: 'shop-b', status: 'active' },
  ];
  const maintenance = new ExportMaintenance({
    merchant: {
      findMany: ({ where }: any) =>
        merchants.filter((m) => !where?.status || m.status === where.status),
    },
    exportJob: {
      updateMany: ({ where, data }: any) => {
        if (
          pending.merchant_id !== where.merchant_id ||
          pending.created_at >= where.created_at.lt ||
          !where.status.in.includes(pending.status)
        )
          return { count: 0 };
        Object.assign(pending, data);
        return { count: 1 };
      },
      deleteMany: ({ where }: any) => {
        const index = f.jobs.findIndex(
          (j) => j.merchant_id === where.merchant_id && j.expires_at < where.expires_at.lt
        );
        if (index < 0) return { count: 0 };
        f.jobs.splice(index, 1);
        return { count: 1 };
      },
    },
  } as unknown as PrismaService);
  await maintenance.runSystemMaintenance();
  assert.equal((await f.inspect(stale.data.id)).data.status, 'failed');
  assert.notEqual((await f.create(key)).data.id, expired.data.id);
  assert.equal((await f.create(key, undefined, 'shop-b')).data.id, other.data.id);
});

test('AC-COM-05-16 a key released during reservation creates one replacement export', async (t) => {
  const f = fixture(['iam:manage_users']);
  const original = await f.create(key);
  t.mock.method(
    f.db,
    '$queryRaw',
    () => {
      f.jobs.splice(0, 1);
      return [];
    },
    { times: 1 }
  );
  const replacement = await f.create(key);
  assert.notEqual(replacement.data.id, original.data.id);
  assert.equal((await f.create(key)).data.id, replacement.data.id);
  assert.deepEqual(f.writes, { jobs: 2, files: 2 });
  assert.equal(f.audits.length, 2);
});

test('AC-COM-05-17 rejects a changed body for the same key without writes', async () => {
  const f = fixture(['iam:manage_users']);
  const original = await f.create(key, { clamp: true });
  await assert.rejects(
    f.create(key, { clamp: false }),
    (err) =>
      err instanceof CanonicalApiException &&
      err.getStatus() === 409 &&
      err.code === 'IDEMPOTENCY_CONFLICT'
  );
  assert.deepEqual(f.writes, { jobs: 1, files: 1 });
  assert.equal(f.audits.length, 1);
  assert.equal(f.job()?.id, original.data.id);
});
