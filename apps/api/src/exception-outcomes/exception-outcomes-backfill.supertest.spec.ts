import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Prisma, PrismaClient } from '@prisma/client';
import { SYSTEM_ROLES } from '../rbac/rbac.constants';
import { OUTCOME_PERMISSION } from './exception-outcomes.service';

const MIGRATION =
  '../../../../prisma/migrations/20261206460000_feat_exc_05_finance_exception_view/migration.sql';
const migration = readFileSync(join(__dirname, MIGRATION), 'utf8')
  .split(/;\s*$/m)
  .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
  .filter(Boolean);
/** The Finance template before FEAT-EXC-05 (the current one without the view). */
const previousTemplate = (SYSTEM_ROLES.find((r) => r.code === 'FINANCE')?.permissions ?? []).filter(
  (code) => code !== OUTCOME_PERMISSION
);
// A permission outside the FINANCE template (the template now holds audit:view, FEAT-ADM-03).
const EXTRA_PERMISSION = 'test:exc05-extra-permission';

test('AC-EXC-05-04 the backfill is one statement and names only the FINANCE system role', () => {
  assert.equal(migration.length, 1, 'one statement, so it applies atomically');
  assert.ok(
    SYSTEM_ROLES.find((r) => r.code === 'FINANCE')?.permissions.includes(OUTCOME_PERMISSION)
  );
  assert.match(migration[0], /r\.is_system = true/);
  assert.match(migration[0], /r\.code = 'FINANCE'/);
  assert.doesNotMatch(migration[0], /is_system = false/);
});

test('AC-EXC-05-04 the FINANCE system role gains the view; no shop role is widened', async (t) => {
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
  // Everything, including the backfill's effect on the system role, is rolled back at the end.
  const outcome = await db
    .$transaction(
      async (tx) => {
        await tx.merchant.create({ data: { id: shop, code: shop, name: 'Backfill shop' } });
        const ids = new Map<string, string>();
        for (const code of [...previousTemplate, OUTCOME_PERMISSION, EXTRA_PERMISSION]) {
          const create = { id: randomUUID(), code, name: code, category: 'IAM' };
          const row = await tx.permission.upsert({ where: { code }, update: {}, create });
          ids.set(code, row.id);
        }
        const perms = (codes: string[]) => ({
          create: codes.map((code) => ({ permission_id: ids.get(code)! })),
        });
        // The FINANCE system role as an earlier deployment left it: the old template, no view.
        const system = await tx.role.upsert({
          where: { code: 'FINANCE' },
          update: {},
          create: { code: 'FINANCE', name: 'Finance', name_lower: 'finance', is_system: true },
        });
        await tx.rolePermission.deleteMany({ where: { role_id: system.id } });
        await tx.role.update({
          where: { id: system.id },
          data: { permissions: perms(previousTemplate) },
        });
        const role = (name: string, codes: string[]) =>
          tx.role.create({
            data: {
              merchant_id: shop,
              name,
              name_lower: name,
              is_system: false,
              permissions: perms(codes),
            },
          });
        // A shop role holding exactly the old template, and one holding it plus another permission
        // while deliberately leaving the view out: neither proves template origin.
        const copy = await role('finance copy', previousTemplate);
        const custom = await role('finance custom', [...previousTemplate, EXTRA_PERMISSION]);
        const held = (role_id: string) =>
          tx.rolePermission.count({ where: { role_id, permission: { code: OUTCOME_PERMISSION } } });
        const audits = () =>
          tx.auditLog.findMany({
            where: {
              action: 'ROLE_PERMISSIONS_BACKFILLED',
              OR: [{ merchant_id: shop }, { entity_id: system.id }],
            },
            select: { merchant_id: true, entity_id: true },
          });
        const before = (await audits()).length;
        await tx.$executeRaw(Prisma.raw(migration[0]));
        assert.equal(await held(system.id), 1, 'the FINANCE system role views exceptions');
        assert.equal(await held(copy.id), 0, 'a shop role is never widened');
        assert.equal(await held(custom.id), 0, 'a custom role that left the view out keeps it out');
        const after = await audits();
        assert.equal(after.length, before + 1);
        assert.ok(after.some((a) => a.entity_id === system.id && a.merchant_id === null));
        assert.ok(!after.some((a) => a.merchant_id === shop));
        // Re-applying grants and audits nothing new.
        await tx.$executeRaw(Prisma.raw(migration[0]));
        assert.equal((await audits()).length, before + 1);
        throw rollback;
      },
      { timeout: 30_000 }
    )
    .catch((error: unknown) => error);
  if (outcome !== rollback) throw outcome;
});
