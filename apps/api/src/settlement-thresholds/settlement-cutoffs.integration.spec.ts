import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { type Prisma, PrismaClient } from '@prisma/client';
import { MissingStatementListService } from '../missing-statements/missing-statement-list.service';
import { missingStatementHistory } from '../missing-statements/missing-statement-history';
import { sweepMissingStatements } from '../missing-statements/missing-statement-sweep';
import type { ActorContext } from '../rbac/rbac.dto';
import {
  advanceSettlementCutoffPage,
  finalizeNextSettlementCutoff,
  lockCutoffAccount,
} from './settlement-cutoffs';

const B = new Date('2026-12-01T10:00:00Z');
const NEXT = new Date('2026-12-02T10:00:00Z');
const DELIVERY = new Date('2026-12-01T03:00:00Z');
const MAX_VND = BigInt(Number.MAX_SAFE_INTEGER);
const merchants: string[] = [];
type Scope = { merchant_id: string; carrier_account_id: string };
let db: PrismaClient;
let producer: PrismaClient;

before(() => {
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !parsed ||
    !/^postgres(ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Inject DATABASE_URL for a dedicated PostgreSQL test database.');
  db = new PrismaClient({ datasources: { db: { url } } });
  producer = new PrismaClient({ datasources: { db: { url } } });
});

after(async () => {
  try {
    if (db && merchants.length) await db.merchant.deleteMany({ where: { id: { in: merchants } } });
  } finally {
    await db?.$disconnect();
    await producer?.$disconnect();
  }
});

async function merchant() {
  const id = randomUUID();
  merchants.push(id);
  await db.merchant.create({ data: { id, code: id, name: 'Cutoff fixture' } });
  return id;
}

async function threshold(scope: Scope, version: number, vnd: bigint, effective: string) {
  return db.settlementThresholdVersion.create({
    data: {
      ...scope,
      version,
      minimum_remittance_vnd: vnd,
      effective_from: new Date(effective),
      source_reference: 'Threshold fixture',
      status: 'APPROVED',
      created_by: randomUUID(),
      approved_by: randomUUID(),
      approved_at: new Date(),
    },
  });
}

async function account(shop: string, opening: bigint, approved = true) {
  const carrier = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: 'unused',
    },
  });
  const scope = { merchant_id: shop, carrier_account_id: carrier.id };
  const policy = await db.settlementPolicyVersion.create({
    data: {
      ...scope,
      version: 1,
      status: 'APPROVED',
      eligibility_days_after_delivery: 0,
      batch_weekdays: [1, 2, 3, 4, 5, 6, 7],
      batch_cutoff_time: '17:00',
      transfer_lag_business_days: 0,
      holidays: [],
      source_reference: 'Policy fixture',
      effective_from: new Date('2026-01-01Z'),
      created_by: randomUUID(),
      submitted_by: randomUUID(),
      submitted_at: new Date(),
      reviewed_by: randomUUID(),
      reviewed_at: new Date(),
    },
  });
  const min = await threshold(scope, 1, 500_000n, '2026-11-30Z');
  const seed = await db.settlementOpeningCarry.create({
    data: {
      ...scope,
      first_cutoff: B,
      opening_carry_vnd: opening,
      source_reference: 'Prior closing fixture',
      created_by: randomUUID(),
      approved_by: approved ? randomUUID() : null,
      approved_at: approved ? new Date() : null,
    },
  });
  return { scope, seed, policy, threshold: min };
}

async function shipment(
  scope: Scope,
  vnd: bigint,
  options: { delivered?: Date | null; branch?: string } = {}
) {
  const tracking = randomUUID().toUpperCase();
  const order = await db.order.create({
    data: {
      merchant_id: scope.merchant_id,
      order_code: tracking,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: DELIVERY,
    },
  });
  const row = await db.shipment.create({
    data: {
      ...scope,
      order_id: order.id,
      order_code: tracking,
      carrier_code: 'GHN',
      tracking_code: tracking,
      cod_amount: vnd,
      current_status: options.delivered === null ? 'IN_TRANSIT' : 'DELIVERED',
      delivered_at: options.delivered === undefined ? DELIVERY : options.delivered,
      branch_id: options.branch,
    },
  });
  return row.id;
}

async function match(scope: Scope, id: string) {
  const row = await db.carrierStatementImport.create({
    data: {
      ...scope,
      revision: 1,
      status: 'STAGED',
      file_name: 'fixture.csv',
      file_size_bytes: 1,
      file_sha256: '0'.repeat(64),
      storage_path: 'fixture.csv',
      mapping_version: 1,
      normalization_version: 1,
      line_count: 1,
      error_line_count: 0,
      warning_line_count: 0,
      batches: [],
      created_by: randomUUID(),
    },
  });
  await db.carrierStatementImportLine.create({
    data: {
      merchant_id: scope.merchant_id,
      import_id: row.id,
      row_number: 2,
      status: 'VALID',
      raw_payload: {},
      raw_sha256: '0'.repeat(64),
      waybill: 'FIXTURE',
      batch_ref: 'B',
      reported_on: B,
      cod_vnd: 0n,
      fee_base_vnd: 0n,
      fee_surcharge_vnd: 0n,
      fee_cod_vnd: 0n,
      fee_insurance_vnd: 0n,
      fee_return_vnd: 0n,
      fee_vat_vnd: 0n,
      fee_total_vnd: 0n,
    },
  });
  await db.waybillMatchResult.create({
    data: {
      merchant_id: scope.merchant_id,
      import_id: row.id,
      row_number: 2,
      shipment_id: id,
      waybill: 'FIXTURE',
      normalization_version: 1,
      rule: 'PRIMARY_EXACT',
      status: 'MATCHED',
      created_by: randomUUID(),
    },
  });
}

async function list(scope: Scope, qSize = 50, now = B, scoped = false) {
  const user = await db.user.create({
    data: {
      merchant_id: scope.merchant_id,
      full_name: 'Fixture',
      password_hash: 'unused',
      role: scoped ? 'ACCOUNTANT' : 'OWNER',
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: [scope.carrier_account_id],
    },
  });
  const session = await db.deviceSession.create({
    data: {
      user_id: user.id,
      merchant_id: scope.merchant_id,
      session_token_hash: randomUUID(),
      device_id: 'fixture',
      expires_at: new Date(Date.now() + 3600_000),
    },
  });
  const service = new MissingStatementListService(
    db as never,
    {
      getActorPermissions: async () => ['reconciliation:view_audit', 'shipment:view_all'],
    } as never
  );
  return service.list(
    { merchantId: scope.merchant_id, userId: user.id, sessionId: session.id } as ActorContext,
    { carrier_account_id: scope.carrier_account_id, page: 1, page_size: qSize },
    now
  );
}

test('A3 independently locks full account cohorts, replays frozen terms, and shares evidence with reads and history', async () => {
  const shop = await merchant();
  const remit = await account(shop, 0n);
  const held = await account(shop, 50_000n);
  const foreign = await account(await merchant(), 0n);
  const target = await shipment(remit.scope, 200_000n, {
    delivered: new Date(DELIVERY.getTime() - 1000),
    branch: 'fixture-branch',
  });
  const matched = await shipment(remit.scope, 100_000n, { delivered: null });
  const unassigned = await shipment(remit.scope, 200_000n);
  await db.shipmentEvent.create({
    data: {
      shipment_id: matched,
      raw_status: 'FIXTURE_DELIVERED',
      normalized_status: 'DELIVERED',
      occurred_at: DELIVERY,
      source: 'POLLING',
    },
  });
  await match(remit.scope, matched);
  const heldId = await shipment(held.scope, 200_000n);
  const hiddenId = await shipment(foreign.scope, 900_000n);

  assert.equal((await list(remit.scope)).items[0]?.reason_code, 'NO_LOCKED_REMITTANCE');
  await advanceSettlementCutoffPage(db, B, null);
  const decisions = await db.settlementCutoff.findMany({
    where: { merchant_id: { in: [shop, foreign.scope.merchant_id] } },
    include: { members: true },
  });
  const sent = decisions.find((d) => d.carrier_account_id === remit.scope.carrier_account_id)!;
  assert.equal(sent.expected_cod_vnd, 500_000n);
  assert.equal(sent.closing_carry_vnd, 0n);
  assert.equal(sent.held, false);
  assert.deepEqual(
    new Set(sent.members.map((m) => m.shipment_id)),
    new Set([target, matched, unassigned])
  );
  const carried = decisions.find((d) => d.carrier_account_id === held.scope.carrier_account_id)!;
  assert.equal(carried.closing_carry_vnd, 250_000n);
  assert.equal(carried.threshold_version_id, held.threshold.id);
  assert.deepEqual(
    decisions
      .find((d) => d.merchant_id === foreign.scope.merchant_id)
      ?.members.map((m) => m.shipment_id),
    [hiddenId]
  );

  await threshold(held.scope, 2, 100_000n, '2026-12-01Z');
  assert.equal(await finalizeNextSettlementCutoff(db, held.scope, B), null);
  assert.deepEqual(
    await db.settlementCutoff.findMany({ where: held.scope, include: { members: true } }),
    [carried]
  );
  await assert.rejects(
    db.settlementCutoff.updateMany({ where: held.scope, data: { closing_carry_vnd: 1n } })
  );
  const page = await list(remit.scope, 1);
  assert.deepEqual(
    page.items.map((row) => [row.shipment_id, row.state]),
    [[target, 'BATCH_CLOSED_WAITING_TRANSFER']]
  );
  assert.equal(page.has_more, true);
  const scopedPage = await list(remit.scope, 50, B, true);
  assert.deepEqual(
    scopedPage.items.map((row) => [row.shipment_id, row.state]),
    [[target, 'BATCH_CLOSED_WAITING_TRANSFER']]
  );
  const shown = (await list(held.scope)).items[0];
  assert.equal(shown?.state, 'VALID_EXCLUSION');
  await sweepMissingStatements(db, { scope: { merchant_id: shop }, now: B });
  const [history] = await missingStatementHistory(db, shop, heldId);
  assert.equal(history.outcome, shown?.state);
  assert.equal(history.milestone_b, shown?.milestones?.b);
  assert.equal(history.policy_version_id, shown?.policy_version_id);
  assert.deepEqual(await missingStatementHistory(db, shop, hiddenId), []);

  const later = await finalizeNextSettlementCutoff(db, held.scope, NEXT);
  assert.equal(later?.predecessor_cutoff?.toISOString(), B.toISOString());
  assert.equal(later?.opening_carry_vnd, 250_000n);
  assert.equal(later?.expected_cod_vnd, 0n, 'an empty cutoff advances the chain');
  assert.equal(later?.closing_carry_vnd, 0n, 'the new threshold releases the carried amount');
});

test('A3 a draft cannot supply zero, and both overflow modes leave no decision or membership', async () => {
  const shop = await merchant();
  const draft = await account(shop, 0n, false);
  const memberOverflow = await account(shop, 0n);
  const carryOverflow = await account(shop, MAX_VND);
  for (const { scope } of [draft, memberOverflow, carryOverflow]) await shipment(scope, 1n);
  await shipment(memberOverflow.scope, MAX_VND);
  assert.equal(await finalizeNextSettlementCutoff(db, draft.scope, NEXT), null);
  assert.equal((await list(draft.scope)).items[0]?.reason_code, 'NO_LOCKED_REMITTANCE');
  for (const { scope } of [memberOverflow, carryOverflow]) {
    await assert.rejects(finalizeNextSettlementCutoff(db, scope, B), RangeError);
    assert.equal(await db.settlementCutoffMember.count({ where: scope }), 0);
    assert.equal(await db.settlementCutoff.count({ where: scope }), 0);
  }
});

test('A3 rolls back membership when cutoff insertion fails after the first write', async () => {
  const { scope } = await account(await merchant(), 0n);
  await shipment(scope, 1n);
  const failAfterMembership = {
    $transaction: (run: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
      db.$transaction(
        (tx) =>
          run(
            new Proxy(tx, {
              get(target, key) {
                if (key !== 'settlementCutoff') return Reflect.get(target, key);
                return {
                  findFirst: target.settlementCutoff.findFirst.bind(target.settlementCutoff),
                  create: async () => {
                    assert.equal(await tx.settlementCutoffMember.count({ where: scope }), 1);
                    assert.equal(await producer.settlementCutoffMember.count({ where: scope }), 0);
                    assert.equal(await producer.settlementCutoff.count({ where: scope }), 0);
                    throw new Error('fixture failure after membership');
                  },
                };
              },
            })
          ),
        { isolationLevel: 'ReadCommitted' }
      ),
  } as unknown as PrismaClient;
  await assert.rejects(
    finalizeNextSettlementCutoff(failAfterMembership, scope, B),
    /fixture failure after membership/
  );
  assert.equal(await db.settlementCutoffMember.count({ where: scope }), 0);
  assert.equal(await db.settlementCutoff.count({ where: scope }), 0);
});

test('A3 finalization waits for the second connection and observes its committed delivery', async () => {
  const { scope } = await account(await merchant(), 0n);
  await shipment(scope, 200_000n);
  const pending = await shipment(scope, 300_000n, { delivered: null });
  let announceWrite!: (backendPid: number) => void;
  const written = new Promise<number>((resolve) => {
    announceWrite = resolve;
  });
  let allowCommit!: () => void;
  const commit = new Promise<void>((resolve) => {
    allowCommit = resolve;
  });
  const ingestion = producer.$transaction(
    async (tx) => {
      const [{ backend_pid }] = await tx.$queryRaw<
        { backend_pid: number }[]
      >`SELECT pg_backend_pid() AS backend_pid`;
      await tx.shipmentEvent.create({
        data: {
          shipment_id: pending,
          raw_status: 'DELIVERY_FIXTURE',
          normalized_status: 'DELIVERED',
          occurred_at: DELIVERY,
          source: 'POLLING',
        },
      });
      announceWrite(backend_pid);
      await commit;
      return backend_pid;
    },
    { timeout: 15_000 }
  );
  const pid = await Promise.race([written, ingestion]);
  const finalization = finalizeNextSettlementCutoff(db, scope, B);
  try {
    let blocked = false;
    for (let attempt = 0; attempt < 50 && !blocked; attempt += 1) {
      const [row] = await db.$queryRaw<{ waiting: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))
        ) AS waiting`;
      blocked = row.waiting;
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(blocked, true, 'the finalizer waits on the source transaction');
    assert.equal(await db.settlementCutoff.count({ where: scope }), 0);
  } finally {
    allowCommit();
  }
  await ingestion;
  assert.equal((await finalization)?.expected_cod_vnd, 500_000n);

  // If finalization commits first, a later source insert is retained but cannot modify old evidence.
  const late = await shipment(scope, 50_000n, { delivered: null });
  await producer.$transaction(async (tx) => {
    assert.equal(await lockCutoffAccount(tx, scope), true);
    await tx.shipmentEvent.create({
      data: {
        shipment_id: late,
        raw_status: 'LATE_DELIVERY_FIXTURE',
        normalized_status: 'DELIVERED',
        occurred_at: DELIVERY,
        source: 'POLLING',
      },
    });
  });
  assert.equal(await finalizeNextSettlementCutoff(db, scope, NEXT), null);
  assert.equal(
    (await list(scope)).items.find((row) => row.shipment_id === late)?.reason_code,
    'NO_LOCKED_REMITTANCE'
  );
});
