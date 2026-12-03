import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Prisma, PrismaClient } from '@prisma/client';
import { SYSTEM_ROLES } from '../rbac/rbac.constants';
import { OUTCOME_PERMISSION } from './exception-outcomes.service';

const MIGRATION =
  '../../../../prisma/migrations/20261203130000_feat_exc_05_finance_exception_view/migration.sql';
const migration = readFileSync(join(__dirname, MIGRATION), 'utf8')
  .split(/;\s*$/m)
  .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
  .filter(Boolean);
/** The Finance template before FEAT-EXC-05, as the backfill states it. */
const previousTemplate = [...(migration[0] ?? '').matchAll(/\('([a-z_:]+)'\)/g)].map((m) => m[1]);

test('AC-EXC-05-04 the backfill matches the Finance template before this feature', () => {
  assert.equal(migration.length, 1, 'one statement, so it applies atomically');
  const current = SYSTEM_ROLES.find((r) => r.code === 'FINANCE')?.permissions ?? [];
  assert.ok(current.includes(OUTCOME_PERMISSION));
  assert.deepEqual(
    [...previousTemplate].sort(),
    current.filter((code) => code !== OUTCOME_PERMISSION).sort()
  );
});

test('AC-EXC-05-04 a shop Finance role provisioned from the old template gains the view', async (t) => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!parsed || !/^postgres(?:ql)?:$/.test(parsed.protocol) || !parsed.hostname)
    throw new Error('[FAIL_CLOSED] The Finance backfill Supertest requires a PostgreSQL URL.');
  const db = new PrismaClient({ datasources: { db: { url } } });
  t.after(() => db.$disconnect());
  const shop = randomUUID();
  const rollback = new Error('rollback');
  // Everything, including the backfill's effect on other roles, is rolled back at the end.
  const outcome = await db
    .$transaction(
      async (tx) => {
        await tx.merchant.create({ data: { id: shop, code: shop, name: 'Backfill shop' } });
        const ids = new Map<string, string>();
        for (const code of [...previousTemplate, OUTCOME_PERMISSION]) {
          const create = { id: randomUUID(), code, name: code, category: 'IAM' };
          const row = await tx.permission.upsert({ where: { code }, update: {}, create });
          ids.set(code, row.id);
        }
        const role = (name: string, codes: string[]) =>
          tx.role.create({
            data: {
              merchant_id: shop,
              name,
              name_lower: name,
              is_system: false,
              permissions: { create: codes.map((code) => ({ permission_id: ids.get(code)! })) },
            },
          });
        const old = await role('finance old', previousTemplate);
        const partial = await role('finance partial', previousTemplate.slice(1));
        const held = (role_id: string) =>
          tx.rolePermission.count({ where: { role_id, permission: { code: OUTCOME_PERMISSION } } });
        const audits = () =>
          tx.auditLog.findMany({
            where: { merchant_id: shop },
            select: { action: true, entity_id: true },
          });
        await tx.$executeRaw(Prisma.raw(migration[0]));
        assert.equal(await held(old.id), 1, 'the old-template role views exceptions');
        assert.equal(await held(partial.id), 0, 'a role without the whole template is untouched');
        assert.deepEqual(await audits(), [
          { action: 'ROLE_PERMISSIONS_BACKFILLED', entity_id: old.id },
        ]);
        // Re-applying grants and audits nothing new.
        await tx.$executeRaw(Prisma.raw(migration[0]));
        assert.equal((await audits()).length, 1);
        throw rollback;
      },
      { timeout: 30_000 }
    )
    .catch((error: unknown) => error);
  if (outcome !== rollback) throw outcome;
});
