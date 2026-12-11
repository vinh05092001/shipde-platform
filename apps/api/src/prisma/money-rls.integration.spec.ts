import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import { createLocalTestDatabase } from '@shipde/testkit';
import { moneyConnectionRoleReady, PrismaService } from './prisma.service';
import {
  moneyRlsMode,
  runAsMoneyOperator,
  runWithTenant,
  type MoneyRlsMode,
} from './tenant-context';

function bankImport(merchantId: string, revision: number) {
  return {
    merchant_id: merchantId,
    revision,
    status: 'STAGED',
    file_name: 'fixture.csv',
    file_size_bytes: 1,
    file_sha256: revision.toString(16).padStart(64, '0'),
    storage_path: 'fixture/statement',
    mapping_version: 1,
    normalization_version: 1,
    line_count: 1,
    error_line_count: 0,
    warning_line_count: 0,
    duplicate_line_count: 0,
    candidate_line_count: 1,
    created_by: randomUUID(),
  };
}

test('money RLS defaults off and rejects invalid rollout configuration', () => {
  assert.equal(moneyRlsMode({ NODE_ENV: 'production' }), 'off');
  assert.equal(moneyRlsMode({ DB_RLS_MODE: 'audit' }), 'audit');
  assert.equal(moneyRlsMode({ DB_RLS_MODE: 'enforce' }), 'enforce');
  assert.throws(() => moneyRlsMode({ DB_RLS_MODE: 'typo' }), /DB_RLS_MODE/);
});

async function databaseInMode(mode: MoneyRlsMode) {
  const priorMode = process.env.DB_RLS_MODE;
  const priorOperator = process.env.MONEY_RLS_OPERATOR_DATABASE_URL;
  process.env.DB_RLS_MODE = mode;
  delete process.env.MONEY_RLS_OPERATOR_DATABASE_URL;
  try {
    return await createLocalTestDatabase(PrismaService, { TEST_DB: 'local', NODE_ENV: 'test' });
  } finally {
    // The PrismaService takes a startup snapshot; do not change other fixture processes.
    if (priorMode === undefined) delete process.env.DB_RLS_MODE;
    else process.env.DB_RLS_MODE = priorMode;
    if (priorOperator === undefined) delete process.env.MONEY_RLS_OPERATOR_DATABASE_URL;
    else process.env.MONEY_RLS_OPERATOR_DATABASE_URL = priorOperator;
  }
}

test('off mode probes the ordinary connection and keeps the legacy operator call path', async () => {
  const { prisma, close } = await databaseInMode('off');
  try {
    assert.equal(await prisma.checkReadiness(), 'up');
    const shop = await prisma.merchant.create({ data: { code: 'RLS-OFF', name: 'Fixture' } });
    await prisma.bankStatementImport.create({ data: bankImport(shop.id, 1) });
    assert.equal(await runAsMoneyOperator(() => prisma.bankStatementImport.count()), 1);
    await runWithTenant(shop.id, async () => {
      const [row] = (await prisma.extended.$transaction(
        (tx: Prisma.TransactionClient) => tx.$queryRaw<
          { order_scope: string; money_scope: string | null }[]
        >`SELECT current_setting('app.tenant_id', true) AS order_scope,
               current_setting('app.current_merchant_id', true) AS money_scope`
      )) as { order_scope: string; money_scope: string | null }[];
      assert.deepEqual(row, { order_scope: shop.id, money_scope: null });
    });
  } finally {
    await close();
  }
});

test('money RLS rolls from legacy to audit to enforcement and rolls back', async () => {
  // Full migrations on disposable PostgreSQL (PGlite). CI uses the enforced Prisma path;
  // SET ROLE gives Prisma the ordinary role rather than the privileged fixture connection.
  const db = await databaseInMode('enforce');
  const { prisma } = db;
  const rolloutSql = await readFile(
    join(__dirname, '../../../../infra/prod/db/rls-roles.sql'),
    'utf8'
  );
  // Run the checked-in DBA script the way a DBA does: whole, in one transaction with the mode set.
  function rollout(mode: MoneyRlsMode) {
    return db.execSql(
      `BEGIN;\nSELECT set_config('shipde.money_rollout_mode', '${mode}', true);\n${rolloutSql}\nCOMMIT;`
    );
  }
  async function seed(code: string) {
    const shop = await prisma.merchant.create({ data: { code, name: code } });
    const imp = await prisma.bankStatementImport.create({ data: bankImport(shop.id, 1) });
    const line = await prisma.bankStatementImportLine.create({
      data: {
        merchant_id: shop.id,
        import_id: imp.id,
        row_number: 1,
        status: 'VALID',
        transaction_id: code,
        posted_at: new Date('2026-12-01T00:00:00Z'),
        canonical_sha256: '1'.repeat(64),
        raw_payload: {},
        raw_sha256: '0'.repeat(64),
        amount_vnd: 12_345n,
        direction: 'CREDIT',
        is_duplicate: false,
      },
    });
    const carrier = await prisma.carrierAccount.create({
      data: {
        merchant_id: shop.id,
        carrier_code: 'GHN',
        label: 'Fixture',
        encrypted_credentials: '{}',
      },
    });
    const statement = await prisma.carrierStatement.create({
      data: {
        merchant_id: shop.id,
        carrier_account_id: carrier.id,
        period_start: new Date('2026-12-01T00:00:00Z'),
        period_end: new Date('2026-12-02T00:00:00Z'),
        checksum: '0'.repeat(64),
        file_storage_key: 'fixture/statement',
      },
    });
    const row = await prisma.statementRow.create({
      data: {
        statement_id: statement.id,
        line_number: 1,
        tracking_code: 'FIXTURE',
        fee_type: 'COD',
        raw_data: {},
        cod_collected: 12_345n,
      },
    });
    return { shop, imp, line, statement, row };
  }

  try {
    const a = await seed('RLS-A');
    const b = await seed('RLS-B');
    const flags = async () =>
      (
        await prisma.$queryRaw<{ active: bigint; total: bigint }[]>`
        SELECT COUNT(*) FILTER (WHERE c.relrowsecurity AND c.relforcerowsecurity) AS active,
               COUNT(*) AS total
        FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid
        WHERE p.polname = 'money_tenant'
      `
      )[0];
    assert.deepEqual(await flags(), { active: 0n, total: 21n });
    await prisma.$executeRaw`CREATE ROLE money_test_legacy NOLOGIN NOSUPERUSER NOBYPASSRLS`;
    await prisma.$executeRaw`GRANT USAGE ON SCHEMA public TO money_test_legacy`;
    await prisma.$executeRaw`GRANT SELECT ON bank_statement_imports TO money_test_legacy`;
    await prisma.$executeRaw`SET ROLE money_test_legacy`;
    assert.equal(await prisma.bankStatementImport.count(), 2);
    await prisma.$executeRaw`RESET ROLE`;
    assert.equal(await prisma.checkReadiness(), 'down', 'enforce requires an operator DSN');
    assert.throws(() => runAsMoneyOperator(() => prisma.bankStatementImport), /tạm thời/);

    await rollout('audit');
    await rollout('audit'); // Idempotent, including policy attachment.
    await prisma.$executeRaw`SET ROLE shipde_money_api`;
    assert.equal(await moneyConnectionRoleReady(prisma, false, 'audit'), 'up');
    assert.equal(await moneyConnectionRoleReady(prisma, false, 'enforce'), 'down');
    await runWithTenant(a.shop.id, () =>
      prisma.$transaction(async (tx) => {
        assert.equal(await tx.bankStatementImport.count(), 2, 'audit does not filter rows');
        const [row] = await tx.$queryRaw<{ noted: string }[]>`
          SELECT current_setting('shipde.money_audit_logged', true) AS noted
        `;
        assert.equal(row.noted, '1', 'the audit predicate recorded a would-be denial');
      })
    );
    await prisma.$executeRaw`RESET ROLE`;

    await rollout('enforce');
    await rollout('enforce');
    assert.deepEqual(await flags(), { active: 21n, total: 21n });
    await prisma.$executeRaw`SET ROLE shipde_money_api`;
    const [role] = await prisma.$queryRaw<{ who: string; privileged: boolean }[]>`
      SELECT current_user::text AS who,
             (rolsuper OR rolbypassrls OR pg_has_role(current_user, 'shipde_money_bypass', 'MEMBER')) AS privileged
      FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(role, { who: 'shipde_money_api', privileged: false });
    assert.equal(await moneyConnectionRoleReady(prisma, false), 'up');
    assert.equal(await moneyConnectionRoleReady(prisma, true), 'down');
    assert.deepEqual(await prisma.bankStatementImport.findMany(), []);
    assert.deepEqual(await prisma.statementRow.findMany(), []);
    assert.equal(
      (await prisma.bankStatementImport.updateMany({ data: { status: 'IGNORED' } })).count,
      0
    );

    await runWithTenant(a.shop.id, async () => {
      assert.deepEqual(await prisma.bankStatementImport.findMany({ select: { id: true } }), [
        { id: a.imp.id },
      ]);
      assert.equal(await prisma.bankStatementImport.findUnique({ where: { id: b.imp.id } }), null);
      assert.deepEqual(await prisma.$queryRaw`SELECT id FROM bank_statement_import_lines`, [
        { id: a.line.id },
      ]);
      const [debit, carrier] = await prisma.$transaction([
        prisma.bankStatementImportLine.findMany({ select: { id: true, amount_vnd: true } }),
        prisma.carrierStatement.findMany({ include: { rows: true } }),
      ]);
      assert.deepEqual(debit, [{ id: a.line.id, amount_vnd: 12_345n }]);
      assert.deepEqual(
        carrier.flatMap(({ rows }) => rows.map(({ id }) => id)),
        [a.row.id]
      );
      await prisma.$transaction(async (tx) => {
        assert.deepEqual(await tx.statementRow.findMany({ select: { id: true } }), [
          { id: a.row.id },
        ]);
        assert.equal(
          (
            await tx.bankStatementImportLine.updateMany({
              where: { id: b.line.id },
              data: { amount_vnd: 9n },
            })
          ).count,
          0
        );
        assert.equal(
          (await tx.statementRow.deleteMany({ where: { statement_id: b.statement.id } })).count,
          0
        );
      });
      const own = await prisma.bankStatementImport.create({ data: bankImport(a.shop.id, 2) });
      assert.equal(own.merchant_id, a.shop.id);
      await assert.rejects(
        prisma.bankStatementImport.create({ data: bankImport(b.shop.id, 2) }),
        /row.level security/i
      );
      await assert.rejects(
        prisma.statementRow.create({
          data: {
            statement_id: b.statement.id,
            line_number: 2,
            tracking_code: 'OTHER',
            fee_type: 'COD',
            raw_data: {},
          },
        }),
        /row.level security/i
      );
    });

    // Local GUC clears after commit/rollback even when reusing the same backend.
    assert.deepEqual(await prisma.bankStatementImport.findMany(), []);
    await runWithTenant(b.shop.id, async () => {
      assert.deepEqual(await prisma.bankStatementImport.findMany({ select: { id: true } }), [
        { id: b.imp.id },
      ]);
      assert.equal((await prisma.bankStatementImportLine.findFirst())?.amount_vnd, 12_345n);
    });
    await prisma.$executeRaw`RESET ROLE`;
    await prisma.$executeRaw`SET ROLE shipde_money_operator`;
    assert.equal(await moneyConnectionRoleReady(prisma, true), 'up');
    assert.equal(await moneyConnectionRoleReady(prisma, false), 'down');
    assert.equal(await prisma.bankStatementImport.count(), 3);
    assert.equal(await prisma.statementRow.count(), 2);
    await prisma.$executeRaw`RESET ROLE`;
    await rollout('off');
    assert.deepEqual(await flags(), { active: 0n, total: 21n });
    await prisma.$executeRaw`SET ROLE money_test_legacy`;
    assert.equal(await prisma.bankStatementImport.count(), 3);
    await prisma.$executeRaw`RESET ROLE`;
  } finally {
    await db.close();
  }
});
