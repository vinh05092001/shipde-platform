import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import { createAccount } from './carrier-account-store';
import type { CarrierVault } from './carrier-vault';
import type { SealIntent } from './carrier-account-input';
import type { VerificationQueue } from './verification-queue';

const root = join(__dirname, '../../../../prisma');
const NAME = '20261205140000_feat_car_02_a2b_legacy_accounts';
const sql = readFileSync(join(root, 'migrations', NAME, 'migration.sql'), 'utf8');
const code = sql.replace(/--.*$/gm, '');
const schema = readFileSync(join(root, 'schema.prisma'), 'utf8');

test('AC-CAR-02-10 legacy rows keep their IDs, become unverified once and alias is unique per carrier', async () => {
  // Additive and rerunnable: no row or table is removed, and each step is guarded.
  assert.doesNotMatch(code, /\b(DELETE|TRUNCATE|DROP\s+TABLE|DROP\s+COLUMN)\b/i);
  assert.match(code, /ADD COLUMN IF NOT EXISTS "legacy_status"/);
  // The backfill touches only legacy rows (no environment) and only once.
  assert.match(
    code,
    /SET "legacy_status" = "status", "status" = 'DRAFT'\s+WHERE "environment" IS NULL AND "legacy_status" IS NULL;/
  );
  // The tenant + carrier + alias key exists before the tenant + alias key is dropped.
  const create = code.indexOf(
    'CREATE UNIQUE INDEX IF NOT EXISTS "carrier_accounts_merchant_id_carrier_code_label_key"'
  );
  const drop = code.indexOf('DROP INDEX IF EXISTS "carrier_accounts_merchant_id_label_key"');
  assert.ok(create >= 0 && drop > create);
  assert.match(code, /\("merchant_id", "carrier_code", "label"\)/);
  assert.match(schema, /@@unique\(\[merchant_id, carrier_code, label\]\)/);
  assert.doesNotMatch(schema, /@@unique\(\[merchant_id, label\]\)/);
  assert.match(schema, /legacy_status\s+String\?\s+@db\.VarChar\(32\)/);

  // The connect alias check matches the key: per tenant and carrier.
  const lookups: unknown[] = [];
  const tx = {
    carrierAccount: {
      findFirst: async (args: unknown) => (lookups.push(args), { id: 'taken' }),
    },
  } as unknown as Prisma.TransactionClient;
  const intent = { carrier_code: 'GHN', alias: 'Kho chính' } as SealIntent;
  const deps = { vault: {} as CarrierVault, queue: {} as VerificationQueue };
  const caller = { merchantId: 'm-1', userId: 'u-1', correlationId: 'c-1' };
  await assert.rejects(
    createAccount(tx, deps, caller, intent, { key_hash: 'k', fingerprint: 'f' }),
    (err: { code?: string }) => err.code === 'CARRIER_ACCOUNT_ALIAS_CONFLICT'
  );
  assert.deepEqual(lookups, [
    {
      where: { merchant_id: 'm-1', carrier_code: 'GHN', label: 'Kho chính' },
      select: { id: true },
    },
  ]);
});
