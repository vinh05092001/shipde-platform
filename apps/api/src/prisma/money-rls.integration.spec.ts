import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createLocalTestDatabase } from '@shipde/testkit';
import { moneyConnectionRoleReady, PrismaService } from './prisma.service';
import { runWithTenant } from './tenant-context';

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

test('money RLS scopes injected Prisma delegates, raw queries and both transaction forms', async () => {
  // Full migration history on disposable embedded PostgreSQL. SET ROLE below gives Prisma an
  // ordinary role; fixture construction as the local bootstrap owner is not the assertion role.
  const db = await createLocalTestDatabase(PrismaService, { TEST_DB: 'local', NODE_ENV: 'test' });
  const { prisma } = db;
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
    const [flags] = await prisma.$queryRaw<{ enforced: bigint }[]>`
      SELECT COUNT(*) AS enforced FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid
      WHERE c.relrowsecurity AND c.relforcerowsecurity AND p.polname = 'money_tenant'
    `;
    assert.equal(flags.enforced, 21n);
    await prisma.$executeRaw`CREATE ROLE money_test_api NOLOGIN NOSUPERUSER NOBYPASSRLS`;
    await prisma.$executeRaw`CREATE ROLE money_test_operator NOLOGIN NOSUPERUSER NOBYPASSRLS`;
    await prisma.$executeRaw`GRANT shipde_money_bypass TO money_test_operator`;
    await prisma.$executeRaw`GRANT USAGE ON SCHEMA public TO money_test_api, money_test_operator`;
    await prisma.$executeRaw`
      GRANT SELECT, INSERT, UPDATE, DELETE ON
        bank_statement_imports, bank_statement_import_lines, carrier_statements, statement_rows
      TO money_test_api, money_test_operator
    `;
    await prisma.$executeRaw`SET ROLE money_test_api`;
    const [role] = await prisma.$queryRaw<{ who: string; privileged: boolean }[]>`
      SELECT current_user::text AS who,
             (rolsuper OR rolbypassrls OR pg_has_role(current_user, 'shipde_money_bypass', 'MEMBER')) AS privileged
      FROM pg_roles WHERE rolname = current_user
    `;
    assert.deepEqual(role, { who: 'money_test_api', privileged: false });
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
    await prisma.$executeRaw`SET ROLE money_test_operator`;
    assert.equal(await moneyConnectionRoleReady(prisma, true), 'up');
    assert.equal(await moneyConnectionRoleReady(prisma, false), 'down');
    assert.equal(await prisma.bankStatementImport.count(), 3);
    assert.equal(await prisma.statementRow.count(), 2);
    await prisma.$executeRaw`RESET ROLE`;
  } finally {
    await db.close();
  }
});
