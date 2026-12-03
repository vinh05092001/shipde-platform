import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { NOW, snapshotInput } from './quote-snapshot.fixtures';
import type { QuoteSnapshotsService } from './quote-snapshots.service';

// FEAT-QTE-03 A1 against PostgreSQL: immutability trigger, composite tenant keys, replay key.
const PURGE = `SELECT set_config('shipde.quote_snapshot_purge', 'on', true)`;
const shop = randomUUID();
const other = randomUUID();
const actor = randomUUID();
const original = process.env.DATABASE_URL;
let db: PrismaService;
let service: QuoteSnapshotsService;
const fixture = { order: '', account: '', otherOrder: '', otherAccount: '' };

async function seed(merchant: string) {
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      source_type: 'manual',
      order_code: `QTE03-${randomUUID()}`,
      created_at: new Date(),
      recipient_name: 'Fixture',
      recipient_phone: '0900000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
    },
  });
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: 'fixture',
    },
  });
  return { order: order.id, account: account.id };
}

const ids = (o = fixture.order, a = fixture.account) => ({
  merchant: shop,
  order: o,
  account: a,
  actor,
});

before(async () => {
  const url =
    process.env.DATABASE_URL?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !parsed ||
    !parsed.protocol.startsWith('postgres') ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Quote snapshot Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { QuoteSnapshotsService } = await import('./quote-snapshots.service.js');
  db = new PrismaService();
  await db.$connect();
  service = new QuoteSnapshotsService(db);
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Quote snapshot shop' })),
  });
  Object.assign(fixture, await seed(shop));
  const foreign = await seed(other);
  fixture.otherOrder = foreign.order;
  fixture.otherAccount = foreign.account;
});

after(async () => {
  try {
    if (db) {
      await db.$transaction(async (tx) => {
        await tx.$queryRaw(Prisma.raw(PURGE));
        await tx.quoteSnapshot.deleteMany({ where: { merchant_id: { in: [shop, other] } } });
      });
      await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
    }
  } finally {
    await db?.$disconnect();
    if (original === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = original;
  }
});

test('AC-QTE-03-06 stores the snapshot once and the database refuses any change or plain delete', async () => {
  const recorded = await service.record(
    snapshotInput(ids(), { capture_key: `k-${randomUUID()}` }),
    NOW
  );
  assert.equal(recorded.ok, true, JSON.stringify(recorded));
  const id = (recorded as Extract<typeof recorded, { ok: true }>).snapshot.id;
  const before = await db.quoteSnapshot.findFirstOrThrow({ where: { id, merchant_id: shop } });
  assert.equal(before.carrier_code, 'GHN');
  assert.equal(before.total_payable_vnd, 70400n);
  await assert.rejects(
    db.$executeRaw`UPDATE quote_snapshots SET response_body = '{}' WHERE id = ${id}::uuid`,
    /immutable/
  );
  await assert.rejects(
    db.$executeRaw`UPDATE quote_snapshots SET total_payable_vnd = 1 WHERE id = ${id}::uuid`,
    /immutable/
  );
  await assert.rejects(
    db.quoteSnapshot.deleteMany({ where: { id, merchant_id: shop } }),
    /immutable/
  );
  assert.deepEqual(
    await db.quoteSnapshot.findFirstOrThrow({ where: { id, merchant_id: shop } }),
    before
  );
  const view = await service.find(shop, id);
  assert.equal(view?.integrity, 'VERIFIED');
  assert.equal(await service.find(other, id), null);
  assert.equal(await service.find(shop, '%FF'), null);
});

test('AC-QTE-03-07 another shop order or account is refused and the key replays', async () => {
  const count = () => db.quoteSnapshot.count({ where: { merchant_id: shop } });
  const before = await count();
  const foreignOrder = await service.record(
    snapshotInput(ids(fixture.otherOrder), { capture_key: `k-${randomUUID()}` }),
    NOW
  );
  assert.deepEqual({ ...foreignOrder }, { ok: false, reason_code: 'NOT_FOUND', field: 'order_id' });
  const foreignAccount = await service.record(
    snapshotInput(ids(fixture.order, fixture.otherAccount), { capture_key: `k-${randomUUID()}` }),
    NOW
  );
  assert.deepEqual(
    { ...foreignAccount },
    { ok: false, reason_code: 'NOT_FOUND', field: 'carrier_account_id' }
  );
  assert.equal(await count(), before);
  const key = `k-${randomUUID()}`;
  const [a, b] = await Promise.all([
    service.record(snapshotInput(ids(), { capture_key: key }), NOW),
    service.record(snapshotInput(ids(), { capture_key: key }), NOW),
  ]);
  assert.equal(a.ok && b.ok, true);
  assert.equal(
    (a as Extract<typeof a, { ok: true }>).snapshot.id,
    (b as Extract<typeof b, { ok: true }>).snapshot.id
  );
  assert.equal(await count(), before + 1);
});
