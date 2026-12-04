import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { predictEffectiveMilestones } from './effective-settlement-policy';
import { loadApprovedSettlementPolicies } from './effective-settlement-policy.repository';

const shops: string[] = [];
let db: PrismaClient;

before(() => {
  // CI copies .env.example without exporting DATABASE_URL; that database is the runner's own.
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
});
after(async () => {
  try {
    // Cascades to this run's carrier accounts and policy versions only.
    if (db && shops.length) await db.merchant.deleteMany({ where: { id: { in: shops } } });
  } finally {
    await db?.$disconnect();
  }
});

async function shopWithAccount() {
  const merchant = randomUUID();
  shops.push(merchant);
  await db.merchant.create({ data: { id: merchant, code: merchant, name: 'SET-01 A3' } });
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: 'unused',
    },
  });
  return { merchant, account: account.id };
}

async function version(
  merchant: string,
  account: string,
  n: number,
  status: 'DRAFT' | 'PENDING_REVIEW' | 'APPROVED',
  from: string,
  to: string | null
) {
  const now = new Date();
  const submitted = status !== 'DRAFT';
  const reviewed = status === 'APPROVED';
  return db.settlementPolicyVersion.create({
    data: {
      merchant_id: merchant,
      carrier_account_id: account,
      version: n,
      status,
      eligibility_days_after_delivery: 2,
      batch_weekdays: [2, 5],
      batch_cutoff_time: '17:00',
      transfer_lag_business_days: 3,
      holidays: [new Date('2026-12-25T00:00:00Z')],
      source_reference: 'Contract appendix fixture',
      effective_from: new Date(`${from}T00:00:00Z`),
      effective_to: to ? new Date(`${to}T00:00:00Z`) : null,
      created_by: randomUUID(),
      submitted_by: submitted ? randomUUID() : null,
      submitted_at: submitted ? now : null,
      reviewed_by: reviewed ? randomUUID() : null,
      reviewed_at: reviewed ? now : null,
    },
  });
}

test('AC-SET-01-15 loads only approved versions of the shop and feeds milestone prediction', async () => {
  const mine = await shopWithAccount();
  const foreign = await shopWithAccount();
  const v1 = await version(mine.merchant, mine.account, 1, 'APPROVED', '2026-01-01', '2026-11-30');
  const v2 = await version(mine.merchant, mine.account, 2, 'APPROVED', '2026-12-01', null);
  await version(mine.merchant, mine.account, 3, 'PENDING_REVIEW', '2027-01-01', null);
  await version(mine.merchant, mine.account, 4, 'DRAFT', '2027-01-01', null);
  await version(foreign.merchant, foreign.account, 1, 'APPROVED', '2026-01-01', null);

  const rows = await loadApprovedSettlementPolicies(db, mine.merchant, [
    mine.account,
    foreign.account,
  ]);
  assert.deepEqual(
    rows.map((r) => r.id),
    [v1.id, v2.id]
  );
  assert.equal(Object.hasOwn(rows[0], 'source_reference'), false);
  assert.deepEqual(
    rows[0].holidays.map((d) => d.toISOString().slice(0, 10)),
    ['2026-12-25']
  );

  const late = predictEffectiveMilestones(
    rows,
    mine.account,
    new Date('2026-11-30T23:30:00+07:00')
  );
  assert.equal(late.policy_version_id, v1.id);
  assert.ok(late.prediction.ok);
  const next = predictEffectiveMilestones(
    rows,
    mine.account,
    new Date('2027-02-01T09:00:00+07:00')
  );
  assert.equal(next.policy_version_id, v2.id, 'the pending version 3 never applies');
  const other = predictEffectiveMilestones(
    rows,
    foreign.account,
    new Date('2026-06-01T09:00:00+07:00')
  );
  assert.deepEqual(other.prediction, { ok: false, reason_code: 'NO_SETTLEMENT_POLICY' });
});
