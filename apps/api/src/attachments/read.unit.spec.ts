import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { png } from './upload.unit-support';
import { matches, readFixture } from './read.unit-support';
import { returnScopes, rowInScope, scopeFilter } from './return-scope';
import { attachmentListQuery } from './read-query';

const rejectsWith = (status: number, code: string) => (e: unknown) =>
  e instanceof CanonicalApiException && e.getStatus() === status && e.code === code;

test('AC-COM-06-07 lists a page of return evidence found by tracking code', async () => {
  const f = readFixture();
  const first = f.add();
  f.add();
  f.add({ entity_id: 'another-return' });
  f.add({}, randomUUID());
  const page = await f.service.list(
    f.actor,
    attachmentListQuery({ entity_id: 'TRK-1', page: '2', page_size: '1' })
  );
  assert.equal(page.total, 2);
  assert.deepEqual(
    page.data.map((row) => row.id),
    [first.id]
  );
  assert.throws(
    () => attachmentListQuery({ page_size: '101' }),
    rejectsWith(400, 'VALIDATION_ERROR')
  );
});

test('AC-COM-06-08/09 lists only assigned warehouses and nothing for empty scopes', async () => {
  const f = readFixture();
  const own = f.add();
  f.add({ warehouse_id: 'wh-b' });
  f.add({ warehouse_id: null });
  f.scopes.warehouse_scopes = ['wh-a'];
  const scoped = await f.service.list(f.actor, attachmentListQuery({}));
  assert.deepEqual(
    scoped.data.map((row) => row.id),
    [own.id]
  );
  f.scopes.warehouse_scopes = [];
  f.scopes.store_scopes = [];
  assert.deepEqual(await f.service.list(f.actor, attachmentListQuery({})), { data: [], total: 0 });
});

test('AC-COM-06-08 the list filter and the single-row check agree', async () => {
  const f = readFixture();
  const lists = [[], ['*'], ['wh-a'], ['br-a']];
  for (const warehouse_scopes of lists)
    for (const store_scopes of lists)
      for (const permissions of [[], ['iam:shop_config']]) {
        Object.assign(f.scopes, { warehouse_scopes, store_scopes });
        const rbac = {
          getActorPermissions: async () => ['shipment:receive_return', ...permissions],
        };
        const scopes = await returnScopes(
          { user: { findFirst: async () => ({ status: 'active', ...f.scopes }) } } as never,
          rbac as never,
          f.actor
        );
        for (const warehouse_id of [null, 'wh-a', 'wh-b'])
          for (const branch_id of [null, 'br-a']) {
            const row = { warehouse_id, branch_id };
            assert.equal(matches(row, { AND: scopeFilter(scopes) }), rowInScope(row, scopes));
          }
      }
});

test('AC-COM-06-10/11/12/23 reads metadata only inside the tenant and actor scope', async () => {
  const f = readFixture();
  const row = f.add();
  const foreign = f.add({}, randomUUID());
  const result = await f.service.get(f.actor, row.id);
  assert.equal(result.id, row.id);
  assert.ok(!('storage_bucket' in result));
  await assert.rejects(
    f.service.get(f.actor, foreign.id),
    rejectsWith(404, 'ATTACHMENT_NOT_FOUND')
  );
  for (const id of ['not-a-uuid', ` ${row.id}`, `${row.id}\t`])
    await assert.rejects(f.service.get(f.actor, id), rejectsWith(400, 'VALIDATION_ERROR'));
  f.scopes.warehouse_scopes = ['wh-b'];
  await assert.rejects(f.service.get(f.actor, row.id), rejectsWith(403, 'SCOPE_FORBIDDEN'));
});

test('AC-COM-06-13/14/22 downloads verified bytes with one masked access audit', async () => {
  const f = readFixture();
  const row = f.add();
  const correlation = '5b8e1f2a-3c4d-4e6f-9a0b-1c2d3e4f5a6b';
  const result = await f.service.download(f.actor, row.id, '203.0.113.9', correlation);
  assert.deepEqual(result.bytes, png);
  assert.equal(f.audits.length, 1);
  assert.equal(f.audits[0].action, 'ATTACHMENT_ACCESSED');
  assert.equal(f.audits[0].entity_id, row.id);
  assert.equal(f.audits[0].merchant_id, f.actor.merchantId);
  assert.equal(f.audits[0].reason, `correlation_id:${correlation}`);
  assert.ok(!JSON.stringify(f.audits).includes('203.0.113.9'));
  f.scopes.warehouse_scopes = ['wh-b'];
  await assert.rejects(
    f.service.download(f.actor, row.id, '203.0.113.9', 'corr-denied'),
    rejectsWith(403, 'SCOPE_FORBIDDEN')
  );
  assert.equal(f.audits.length, 1);
});

test('AC-COM-06-24 storage, integrity and clearance failures release nothing and audit nothing', async () => {
  const f = readFixture();
  const row = f.add();
  const uncleared = f.add({ metadata: { scan_status: 'QUARANTINED' } });
  const download = (id: string) => f.service.download(f.actor, id, '127.0.0.1', 'corr');
  await assert.rejects(download(uncleared.id), rejectsWith(409, 'ATTACHMENT_NOT_CLEARED'));
  f.objects.set(row.storage_key, Buffer.from(png).fill(0, 20, 24));
  await assert.rejects(download(row.id), rejectsWith(500, 'ATTACHMENT_INTEGRITY_FAILED'));
  f.storage.readPrivateObject = async () => {
    throw Error('s3 secret timeout');
  };
  await assert.rejects(download(row.id), (e) => {
    assert.ok(rejectsWith(503, 'STORAGE_UNAVAILABLE')(e));
    assert.ok(!String((e as Error).message).includes('secret'));
    return true;
  });
  assert.equal(f.audits.length, 0);
});

test('AC-COM-06-11/14 rejects an ended session or a different storage owner before reading bytes', async () => {
  const f = readFixture();
  const row = f.add();
  let reads = 0;
  f.storage.readPrivateObject = async () => {
    reads++;
    return png;
  };
  const ended = { ...f.actor, sessionId: randomUUID() };
  await assert.rejects(
    f.service.download(ended, row.id, '', ''),
    rejectsWith(401, 'SESSION_INVALID')
  );
  for (const invalid of [
    f.add({ storage_bucket: 'another-bucket' }),
    f.add({ storage_key: row.storage_key }),
  ]) {
    await assert.rejects(
      f.service.download(f.actor, invalid.id, '', ''),
      rejectsWith(404, 'ATTACHMENT_NOT_FOUND')
    );
  }
  assert.equal(reads, 0);
  assert.equal(f.audits.length, 0);
});
