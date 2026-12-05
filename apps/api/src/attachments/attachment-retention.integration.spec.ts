import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import type { AttachmentRetention } from './attachment-retention';

// Every run here is scoped to one of this suite's own fresh merchants, so a concurrent instance of
// the suite (or any other spec) never has its rows claimed. Eligibility and leases use the database
// clock; an elapsed lease is simulated by moving the claim instant back.
const EXPIRED = new Date('1970-01-01T00:00:00.000Z');
const FUTURE = new Date('2999-01-01T00:00:00.000Z');

describe('FEAT-COM-06 A4a attachment retention purge and orphan reconciliation', () => {
  let db: PrismaService;
  let job: AttachmentRetention;
  const previousUrl = process.env.DATABASE_URL;
  const merchants = [randomUUID(), randomUUID()];
  const [shop, other] = merchants;
  const deleted: string[] = [];
  const failing = new Set<string>();
  const key = (name: string) => `merchants/${shop}/attachments/${randomUUID()}/${name}.png`;

  before(async () => {
    // CI copies .env.example without exporting DATABASE_URL; anywhere else the URL must be injected.
    const ciUrl =
      process.env.GITHUB_ACTIONS === 'true'
        ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
        : undefined;
    const url = process.env.DATABASE_URL?.trim() || ciUrl;
    const parsed = url && URL.canParse(url) ? new URL(url) : null;
    assert.ok(
      parsed &&
        parsed.protocol.startsWith('postgres') &&
        parsed.hostname &&
        parsed.pathname.length > 1,
      '[FAIL_CLOSED] Inject DATABASE_URL for a dedicated PostgreSQL test database'
    );
    process.env.DATABASE_URL = url;
    const { PrismaService } = await import('../prisma/prisma.service.js');
    const { AttachmentRetention } = await import('./attachment-retention.js');
    db = new PrismaService({ datasourceUrl: url });
    const storage = {
      discardObject: (path: string) => {
        if ([...failing].some((k) => path.endsWith(k))) return Promise.resolve(false);
        deleted.push(path);
        return Promise.resolve(true);
      },
    };
    job = new AttachmentRetention(db, storage as unknown as StorageService);
    await db.merchant.createMany({
      data: merchants.map((id) => ({ id, code: id, name: 'Retention fixture' })),
    });
  });

  after(async () => {
    try {
      const merchant_id = { in: merchants };
      await db.auditLog.deleteMany({ where: { merchant_id } });
      await db.attachment.deleteMany({ where: { merchant_id } });
      await db.attachmentOrphanCleanup.deleteMany({ where: { merchant_id } });
      await db.merchant.deleteMany({ where: { id: merchant_id } });
      assert.equal(await db.attachment.count({ where: { merchant_id } }), 0);
    } finally {
      await db.$disconnect();
      if (previousUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousUrl;
    }
  });

  async function attachment(merchant_id: string, storage_key: string, expires_at: Date) {
    const row = await db.attachment.create({
      data: {
        merchant_id,
        file_name: 'evidence.png',
        file_size: 67n,
        mime_type: 'image/png',
        checksum_sha256: '0'.repeat(64),
        storage_key,
        storage_bucket: 'evidence',
        entity_type: 'RETURN',
        entity_id: 'RET-FIXTURE',
        uploaded_by: 'fixture',
        status: 'ACTIVE',
        retention_days: 1,
        expires_at,
      },
    });
    return row.id;
  }

  async function intentRow(storage_key: string, status: string) {
    const row = await db.attachmentOrphanCleanup.create({
      data: { merchant_id: shop, storage_key, storage_bucket: 'evidence', status },
    });
    await db.$executeRaw`UPDATE attachment_orphan_cleanups
      SET created_at = ${EXPIRED}, updated_at = ${EXPIRED} WHERE id = ${row.id}::uuid`;
    return row.id;
  }

  it('AC-COM-06-19/22/24 purges only expired rows, audits each, and keeps a failed row claimed', async () => {
    const dueKey = key('due');
    const failKey = key('fail');
    const due = await attachment(shop, dueKey, EXPIRED);
    const failed = await attachment(shop, failKey, EXPIRED);
    const live = await attachment(shop, key('live'), FUTURE);
    const foreign = await attachment(other, key('foreign'), EXPIRED);
    failing.add(failKey);

    const report = await job.run({ merchantId: shop });
    const mine = new Set([due, failed, live, foreign]);
    const outcome = (id: string) => report.results.find((r) => r.id === id);
    assert.equal(outcome(due)?.outcome, 'DELETED');
    // A run scoped to one merchant never touches another merchant's rows.
    assert.equal(outcome(foreign), undefined);
    assert.equal((await db.attachment.findUnique({ where: { id: foreign } }))?.status, 'ACTIVE');
    assert.deepEqual(
      (await job.run({ merchantId: other })).results.map((r) => [r.id, r.outcome]),
      [[foreign, 'DELETED']]
    );
    assert.deepEqual(outcome(failed), {
      id: failed,
      kind: 'RETENTION',
      outcome: 'FAILED',
      error_code: 'STORAGE_UNAVAILABLE',
    });
    assert.equal(outcome(live), undefined);
    assert.deepEqual(report.failed_ids, [failed]);

    const rows = await db.attachment.findMany({
      where: { id: { in: [...mine] } },
      select: { id: true, status: true, deleted_at: true },
    });
    const status = Object.fromEntries(rows.map((r) => [r.id, r.status]));
    assert.deepEqual(status, {
      [due]: 'DELETED',
      [foreign]: 'DELETED',
      [failed]: 'PURGING',
      [live]: 'ACTIVE',
    });
    assert.ok(rows.find((r) => r.id === due)?.deleted_at);
    assert.ok(deleted.includes(`s3://evidence/${dueKey}`));

    const audits = await db.auditLog.findMany({
      where: { merchant_id: { in: merchants }, action: 'ATTACHMENT_DELETED' },
    });
    assert.deepEqual(
      audits.map((a) => [a.merchant_id, a.entity_id, a.actor]).sort(),
      [
        [shop, due, 'SYSTEM'],
        [other, foreign, 'SYSTEM'],
      ].sort()
    );
    assert.doesNotMatch(JSON.stringify(audits), /evidence\.png|merchants\//);

    // The failed row is not retried inside its lease; once the lease (measured from its claim)
    // has elapsed, a working store settles it.
    assert.equal(
      (await job.run({ merchantId: shop })).results.find((r) => r.id === failed),
      undefined
    );
    await db.$executeRaw`UPDATE attachments SET updated_at = updated_at - INTERVAL '31 minutes'
      WHERE id = ${failed}::uuid AND merchant_id = ${shop}::uuid`;
    failing.clear();
    const retry = await job.run({ merchantId: shop });
    assert.equal(retry.results.find((r) => r.id === failed)?.outcome, 'DELETED');
    assert.equal((await db.attachment.findUnique({ where: { id: failed } }))?.status, 'DELETED');
  });

  it('AC-COM-06-24 closes abandoned intents and never deletes an object an attachment owns', async () => {
    const abandonedKey = key('abandoned');
    const ownedKey = key('owned');
    await attachment(shop, ownedKey, FUTURE);
    const abandoned = await intentRow(abandonedKey, 'PENDING');
    const owned = await intentRow(ownedKey, 'ORPHANED');
    const done = await intentRow(key('done'), 'DONE');

    const report = await job.run({ merchantId: shop });
    const outcome = (id: string) => report.results.find((r) => r.id === id)?.outcome;
    assert.equal(outcome(abandoned), 'DELETED');
    assert.equal(outcome(owned), 'KEPT');
    assert.equal(outcome(done), undefined);
    assert.ok(deleted.includes(`s3://evidence/${abandonedKey}`));
    assert.ok(!deleted.some((path) => path.endsWith(ownedKey)));

    const rows = await db.attachmentOrphanCleanup.findMany({
      where: { id: { in: [abandoned, owned, done] } },
      select: { id: true, status: true, error_code: true, attempts: true },
    });
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    // A keyed replay of the abandoned upload now ends as a failed key, not a pending one.
    assert.deepEqual(byId[abandoned], {
      id: abandoned,
      status: 'DONE',
      error_code: 'UPLOAD_FAILED',
      attempts: 1,
    });
    assert.equal(byId[owned].status, 'DONE');
    assert.deepEqual(byId[done], { id: done, status: 'DONE', error_code: null, attempts: 0 });
  });
});
