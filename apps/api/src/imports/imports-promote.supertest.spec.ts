import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ImportsSuite } from './imports.supertest-support.spec';

test('COM-04-07/08/09: promotion checks grants, rolls back audit failure and commits a revision once', async (t) => {
  const previous = process.env.DATABASE_URL;
  let suite: ImportsSuite | undefined;
  t.after(async () => {
    try {
      await suite?.close();
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
    }
  });
  const { startImportsSuite } = await import('./imports.supertest-support.spec.js');
  const s: ImportsSuite = await startImportsSuite();
  suite = s;
  const tenant = { merchant_id: s.merchantId };
  const corr = `promote-${s.suffix}`;
  const stage = async (lines: string[]) => {
    const upload = await s.upload(s.owner.token, lines);
    assert.equal(upload.status, 202);
    const record = await s.settled(upload.body.data.import.id, s.owner.token);
    assert.equal(record.status, 'STAGED');
    return record.id as string;
  };
  const promote = (id: string, token: string) =>
    s
      .http()
      .post(`/api/v1/imports/${id}/promote`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Correlation-Id', corr);
  const row = (code: string, def: boolean) =>
    `${code},Branch,active,${def},Contact,0900000000,Sample road,Ward,District,City`;
  const a = 'BR-A',
    b = 'BR-B';
  const id = await stage([row(a, true), row(b, false)]);
  const foreign = await promote(id, s.foreignOwner.token);
  assert.equal(foreign.status, 404);
  assert.equal(foreign.body.error.code, 'IMPORT_NOT_FOUND');
  assert.equal(foreign.body.meta.correlation_id, corr);
  assert.equal((await promote(id, s.staff.token)).status, 403);
  const grants = (store_scopes: string[]) =>
    s.prisma.user.update({
      where: { ...tenant, id: s.owner.userId },
      data: { store_scopes },
    });
  for (const scopes of [[], [a]]) {
    await grants(scopes);
    const denied = await promote(id, s.owner.token);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error.code, 'SCOPE_UNAUTHORIZED');
    assert.equal(denied.body.meta.correlation_id, corr);
    assert.ok(
      denied.body.error.fields.some(
        (f: { field: string }) => f.field === 'rows[2].scope_identifier'
      )
    );
  }
  assert.equal(await s.prisma.branch.count({ where: tenant }), 0);
  await grants([a, b]);
  const first = await promote(id, s.owner.token);
  assert.equal(first.status, 200);
  assert.equal(first.body.meta.correlation_id, corr);
  assert.equal(first.body.data.promoted_rows_count, 2);
  const nextId = await stage([row(b, true)]);
  await grants([b]);
  assert.equal((await promote(nextId, s.owner.token)).status, 403);
  const before = await s.prisma.branch.findFirstOrThrow({ where: { ...tenant, is_default: true } });
  assert.equal(before.code, a);
  await grants([before.id, b]);

  const { promoteImport } = await import('./import-promotion.js');
  const failingAudit = s.prisma.$extends({
    query: {
      auditLog: {
        create({ args, query }) {
          if (args.data.action === 'IMPORT_PROMOTED') throw new Error('Simulated audit failure');
          return query(args);
        },
      },
    },
  });
  await assert.rejects(
    promoteImport(
      failingAudit as unknown as typeof s.prisma,
      nextId,
      { userId: s.owner.userId, merchantId: s.merchantId, role: 'OWNER' },
      corr
    ),
    { code: 'INTERNAL_ERROR' }
  );
  assert.equal(
    (await s.prisma.branch.findFirstOrThrow({ where: { ...tenant, is_default: true } })).id,
    before.id
  );
  assert.equal(
    (await s.prisma.import.findFirstOrThrow({ where: { ...tenant, id: nextId } })).status,
    'STAGED'
  );
  assert.equal(
    await s.prisma.auditLog.count({ where: { ...tenant, action: 'BRANCH_UPDATED' } }),
    0
  );

  const promoted = await promote(nextId, s.owner.token);
  assert.equal(promoted.status, 200);
  assert.equal(promoted.body.data.superseded_revisions_count, 1);
  const previousRevision = await s.prisma.import.findFirstOrThrow({ where: { ...tenant, id } });
  assert.equal(previousRevision.status, 'SUPERSEDED');
  const repeat = await promote(nextId, s.owner.token);
  assert.equal(repeat.body.error.code, 'IMPORT_ALREADY_PROMOTED');
  const audit = await s.prisma.auditLog.findFirstOrThrow({
    where: { ...tenant, action: 'IMPORT_PROMOTED', entity_id: nextId },
  });
  assert.equal(audit.user_id, s.owner.userId);
  assert.equal(audit.reason, `correlation_id:${corr}`);
  const branch = await s.prisma.branch.findFirstOrThrow({ where: { ...tenant, is_default: true } });
  assert.equal(branch.code, b);
  const event = await s.prisma.auditLog.findFirstOrThrow({
    where: { ...tenant, action: 'BRANCH_UPDATED', entity_id: branch.id },
  });
  assert.doesNotMatch(JSON.stringify(event.new_value), /0900000000|Sample road/);
  assert.match(JSON.stringify(event.new_value), /\*{2,}/);
});
