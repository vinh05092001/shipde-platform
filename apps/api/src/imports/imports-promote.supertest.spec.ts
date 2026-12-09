import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import type { PromoteImportResponse } from '@shipde/contracts';
import { narrowOwner } from '../../test-support/scoped-owner';
import type { ImportsSuite } from './imports.supertest-support.spec';

test('COM-04-07/08/09: warehouse promotion enforces effective scope on both the new and old default', async (t) => {
  const { startImportsSuite } = await import('./imports.supertest-support.spec.js');
  const s = await startImportsSuite();
  t.after(() => s.close());
  const tenant = { merchant_id: s.merchantId };
  const user = { ...tenant, id: s.owner.userId };
  const authorized = (method: 'post', path: string, token = s.owner.token) =>
    s.http()[method](path).set('Authorization', `Bearer ${token}`);
  const stage = async (code: string) => {
    const result = await authorized('post', '/api/v1/imports/upload').send({
      template_type: 'warehouses',
      file_name: 'warehouses.csv',
      content:
        'code,name,status,is_default,contact_name,contact_phone,address_line,ward,district,city\n' +
        `${code},Warehouse,active,true,Example Contact,0900000000,Example Road,,District,City`,
    });
    assert.equal(result.status, 202);
    const imp = await s.settled(result.body.data.import.id, s.owner.token);
    assert.equal(imp.status, 'STAGED');
    return imp.id as string;
  };
  const promote = (id: string, token?: string) =>
    authorized('post', `/api/v1/imports/${id}/promote`, token);
  // The system Owner is shop-wide; a full-permission custom role holds it to stored scopes.
  await narrowOwner(s.prisma, s.merchantId, s.owner.userId);
  const first = await stage('WH-FIRST');
  assert.equal((await promote(first, s.foreignOwner.token)).status, 404);
  const denied = await promote(first);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, 'SCOPE_UNAUTHORIZED');

  await s.prisma.user.update({ where: user, data: { warehouse_scopes: ['WH-FIRST'] } });
  assert.equal((await promote(first)).status, 200);
  const firstWarehouse = await s.prisma.warehouse.findFirstOrThrow({
    where: { ...tenant, is_default: true },
  });
  assert.equal(firstWarehouse.code, 'WH-FIRST');
  assert.equal(firstWarehouse.status, 'active');

  const second = await stage('WH-SECOND');
  await s.prisma.user.update({ where: user, data: { warehouse_scopes: ['WH-SECOND'] } });
  const disallowedReplacement = await promote(second);
  assert.equal(disallowedReplacement.status, 403);
  assert.equal(disallowedReplacement.body.error.code, 'SCOPE_UNAUTHORIZED');
  assert.equal(await s.prisma.warehouse.count({ where: tenant }), 1);
  await s.prisma.user.update({
    where: user,
    data: { warehouse_scopes: ['WH-SECOND', firstWarehouse.id] },
  });
  const promoted = await promote(second);
  assert.equal(promoted.status, 200);
  assert.equal(promoted.body.data.promoted_rows_count, 1);
  assert.equal(promoted.body.data.superseded_revisions_count, 1);
  const warehouses = await s.prisma.warehouse.findMany({ where: tenant, orderBy: { code: 'asc' } });
  assert.deepEqual(
    warehouses.map(({ code, is_default }) => [code, is_default]),
    [
      ['WH-FIRST', false],
      ['WH-SECOND', true],
    ]
  );
  assert.equal(await s.prisma.branch.count({ where: tenant }), 0);
  const audits = await s.prisma.auditLog.findMany({
    where: { ...tenant, entity_type: 'warehouse' },
  });
  assert.equal(audits.length, 3);
  assert.doesNotMatch(JSON.stringify(audits), /0900000000|Example (Contact|Road)/);
});

test('COM-04-07/08/09: an owner promotes without grants, audit failure rolls back and a revision commits once', async (t) => {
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
  const corr = randomUUID();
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
  // Owners are unrestricted like BranchesService; scope denials are covered by the unit spec.
  await s.prisma.user.update({
    where: { ...tenant, id: s.owner.userId },
    data: { store_scopes: [] },
  });
  const first = await promote(id, s.owner.token);
  assert.equal(first.status, 200);
  assert.equal(first.body.meta.correlation_id, corr);
  assert.equal(first.body.data.promoted_rows_count, 2);
  assert.equal(first.body.data.superseded_revisions_count, 0);
  const nextId = await stage([row(b, true)]);
  const before = await s.prisma.branch.findFirstOrThrow({ where: { ...tenant, is_default: true } });
  assert.equal(before.code, a);

  const { promoteImport } = await import('./import-promotion.js');
  let attemptedImportAudit = false;
  const failingAudit = {
    $transaction(
      apply: (tx: Prisma.TransactionClient) => Promise<PromoteImportResponse>,
      options: { timeout: number }
    ) {
      return s.prisma.$transaction((tx) => {
        // Intercept the delegate inside the transaction where promotion actually writes.
        const auditLog = {
          create(args: Prisma.AuditLogCreateArgs) {
            if (args.data.action === 'IMPORT_PROMOTED') {
              attemptedImportAudit = true;
              throw new Error('Simulated audit failure');
            }
            return tx.auditLog.create(args);
          },
        };
        const failingTx = new Proxy(tx, {
          get(target, key) {
            return key === 'auditLog' ? auditLog : Reflect.get(target, key);
          },
        });
        return apply(failingTx);
      }, options);
    },
  };
  await assert.rejects(
    promoteImport(
      failingAudit as unknown as typeof s.prisma,
      s.rbac,
      nextId,
      { userId: s.owner.userId, merchantId: s.merchantId, role: 'OWNER' },
      corr
    ),
    { code: 'INTERNAL_ERROR' }
  );
  assert.equal(attemptedImportAudit, true);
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
