import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import type { BulkActionBatch, Prisma } from '@prisma/client';
import type { BulkActionResponseData } from '@shipde/contracts';
import { BulkService } from './bulk.service';
import type { ValidatedBulkActionDto } from './bulk.dto';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { SessionService } from '../session/session.service';
import { CanonicalApiException } from '../auth/auth.service';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
export const capabilities = capabilityStore();

type Row = {
  id: string;
  merchant_id: string;
  code: string;
  name: string;
  status: string;
  is_default: boolean;
  phone: string | null;
  contact_name: string;
  contact_phone: string;
  district: string;
  city: string;
  created_at: Date;
};
type Where = {
  id?: string | { in: string[] };
  merchant_id: string;
  OR?: { id?: { in: string[] }; code?: { in: string[] } }[];
};

/** In-memory tenant with branches and warehouses; the caller holds `permission` only. */
function shopFixture(permission = 'iam:shop_config') {
  const merchantId = randomUUID();
  const row = (code: string, status: string, is_default = false, merchant_id = merchantId) => ({
    id: randomUUID(),
    merchant_id,
    code,
    name: `Shop ${code}`,
    status,
    is_default,
    phone: '0901234567',
    contact_name: 'Nguyễn Văn An',
    contact_phone: '0907654321',
    district: 'Quận 1',
    city: 'Hồ Chí Minh',
    created_at: new Date('2026-12-01T00:00:00.000Z'),
  });
  const branches: Row[] = [
    row('main', 'ACTIVE', true),
    row('north', 'ACTIVE'),
    row('south', 'INACTIVE'),
    row('north', 'INACTIVE', false, randomUUID()),
  ];
  const warehouses: Row[] = [
    row('hcm', 'active', true),
    row('north', 'inactive'),
    row('south', 'inactive'),
    row('north', 'inactive', false, randomUUID()),
  ];
  const owner = { id: randomUUID(), role: 'OWNER', store_scopes: ['*'], warehouse_scopes: ['*'] };
  const staff = {
    id: randomUUID(),
    role: 'WAREHOUSE',
    store_scopes: ['north'],
    warehouse_scopes: [warehouses[1].id],
  };
  const users = [owner, staff].map((u) => ({ ...u, merchant_id: merchantId, status: 'active' }));
  const audits: Prisma.AuditLogUncheckedCreateInput[] = [];
  const batches: BulkActionBatch[] = [];
  const matches = (r: Row, where: Where) =>
    r.merchant_id === where.merchant_id &&
    (typeof where.id !== 'object' || where.id.in.includes(r.id)) &&
    (typeof where.id !== 'string' || where.id === r.id) &&
    (!where.OR ||
      where.OR.some((c) => c.id?.in.includes(r.id) || c.code?.in.includes(r.code) === true));
  const table = (rows: Row[]) => ({
    findMany: ({ where }: { where: Where }) => rows.filter((r) => matches(r, where)),
    findFirst: ({ where }: { where: Where }) => rows.find((r) => matches(r, where)) ?? null,
    updateMany: ({ where, data }: { where: Where; data: { status: string } }) =>
      rows.filter((r) => matches(r, where)).forEach((r) => Object.assign(r, data)),
  });
  const tx = {
    productCapability: capabilities,
    shopLimit: { findUnique: async () => null },
    $queryRaw: () => undefined,
    $executeRaw: () => undefined,
    user: {
      findFirst: ({ where }: { where: { id: string; merchant_id: string } }) =>
        users.find((u) => u.id === where.id && u.merchant_id === where.merchant_id) ?? null,
    },
    branch: table(branches),
    warehouse: table(warehouses),
    auditLog: {
      create: ({ data }: { data: Prisma.AuditLogUncheckedCreateInput }) => audits.push(data),
    },
    bulkActionBatch: {
      findUnique: ({
        where,
      }: {
        where: { merchant_id_idempotency_key: { idempotency_key: string } };
      }) =>
        batches.find(
          (b) => b.idempotency_key === where.merchant_id_idempotency_key.idempotency_key
        ),
      create: ({ data }: { data: BulkActionBatch }) => batches.push({ ...data }),
      update: ({ where, data }: { where: { id: string }; data: Partial<BulkActionBatch> }) =>
        Object.assign(batches.find((b) => b.id === where.id) ?? {}, data),
    },
  };
  const prisma = {
    $transaction: (run: (t: typeof tx) => unknown) => run(tx),
  } as unknown as PrismaService;
  const rbac = {
    actorHasPermissions: async (_actor: unknown, perms: string[]) =>
      perms.length === 1 && perms[0] === permission,
    lockAndAuthorizeActor: async (_tx: unknown, actor: unknown, perms: string[]) => {
      if (perms[0] !== permission)
        throw new CanonicalApiException(403, 'FORBIDDEN', 'No authority');
      return { actorSnapshot: actor };
    },
  } as unknown as RbacService;
  const service = new BulkService(prisma, rbac, new SessionService(prisma));
  async function execute(
    dto: Partial<ValidatedBulkActionDto> & Pick<ValidatedBulkActionDto, 'entity_type' | 'ids'>,
    caller: { id: string; role: string } = owner,
    clientIp = ''
  ): Promise<BulkActionResponseData> {
    const actor = { userId: caller.id, merchantId, role: caller.role };
    const full = { action: 'activate' as const, ...dto };
    return (await service.executeBulkAction(merchantId, actor, full, clientIp, 'not-a-uuid')).data;
  }
  return { branches, warehouses, owner, staff, users, audits, execute };
}

test('BR-COM03-09 keeps the default branch, deactivates the others and audits each change', async () => {
  const f = shopFixture();
  const [main, north, south, foreign] = f.branches;
  const ids = [main.id, north.id, south.id, foreign.id];
  const data = await f.execute({
    entity_type: 'branches',
    action: 'deactivate',
    confirm: true,
    ids,
  });
  assert.deepEqual(
    data.results.map((r) => r.error?.code ?? (r.data as { note?: string }).note ?? r.status),
    ['CANNOT_DEACTIVATE_DEFAULT_BRANCH', 'SUCCEEDED', 'ALREADY_INACTIVE', 'ITEM_NOT_FOUND']
  );
  assert.deepEqual(data.succeeded_ids, [north.id, south.id]);
  assert.equal(data.is_partial_failure, true);
  assert.deepEqual([main.status, north.status, foreign.status], ['ACTIVE', 'INACTIVE', 'INACTIVE']);
  assert.equal(f.audits.length, 1);
  assert.equal(f.audits[0].action, 'BRANCH_DEACTIVATED');
  assert.equal(f.audits[0].entity_id, north.id);
  assert.equal(f.audits[0].reason, null, 'a non-UUID correlation id is never stored');
});

test('AC-COM-03-05 a scoped caller changes only the rows its grants resolve to', async () => {
  const f = shopFixture();
  const [hcm, north, south] = f.warehouses;
  const data = await f.execute(
    { entity_type: 'warehouses', ids: [north.id, south.id, hcm.id] },
    f.staff
  );
  assert.deepEqual(
    data.results.map((r) => r.error?.code ?? r.status),
    ['SUCCEEDED', 'SCOPE_FORBIDDEN', 'SCOPE_FORBIDDEN']
  );
  assert.deepEqual([north.status, south.status], ['active', 'inactive']);
  assert.equal(f.audits[0].action, 'WAREHOUSE_ACTIVATED');
  // A branch grant by code resolves to this shop's row only; an empty grant denies every row.
  const [, branch] = f.branches;
  const scoped = await f.execute({ entity_type: 'branches', ids: [branch.id] }, f.staff);
  assert.equal(scoped.success_count, 1);
  f.users[1].warehouse_scopes = [];
  const denied = await f.execute({ entity_type: 'warehouses', ids: [north.id] }, f.staff);
  assert.equal(denied.results[0].error?.code, 'SCOPE_FORBIDDEN');
});

test('BR-COM03-09 never deactivates the default warehouse', async () => {
  const f = shopFixture();
  const [hcm] = f.warehouses;
  const data = await f.execute({
    entity_type: 'warehouses',
    action: 'deactivate',
    confirm: true,
    ids: [hcm.id],
  });
  assert.equal(data.results[0].error?.code, 'CANNOT_DEACTIVATE_DEFAULT_WAREHOUSE');
  assert.equal(hcm.status, 'active');
  assert.equal(f.audits.length, 0);
});

test('AC-COM-03-04 branch and warehouse actions need iam:shop_config, not iam:manage_users', async () => {
  const f = shopFixture('iam:manage_users');
  await assert.rejects(
    f.execute({ entity_type: 'branches', ids: [f.branches[1].id] }),
    (err: unknown) => err instanceof CanonicalApiException && err.getStatus() === 403
  );
  assert.equal(f.audits.length, 0);
});

test('AC-COM-03-12 exports selected rows as masked, formula-safe CSV with one audit', async () => {
  const f = shopFixture();
  const [main, north, , foreign] = f.branches;
  north.name = '=HYPERLINK("x")';
  const data = (await f.execute({
    entity_type: 'branches',
    action: 'export_csv',
    ids: [north.id, main.id, foreign.id],
  })) as BulkActionResponseData & { csv: string };
  const lines = data.csv.split('\r\n');
  assert.equal(lines[0], 'id,name,code,phone_masked,status,is_default,created_at');
  assert.equal(lines[1].split(',')[0], north.id);
  assert.ok(lines[1].includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(!data.csv.includes('0901234567'));
  assert.equal(lines.length, 4, 'two rows and the final CRLF');
  assert.deepEqual(data.failed_ids, [foreign.id]);
  assert.equal(f.audits.length, 1);
  assert.equal(f.audits[0].action, 'BRANCHES_BULK_EXPORTED');
  assert.deepEqual((f.audits[0].new_value as { exported_ids: string[] }).exported_ids, [
    north.id,
    main.id,
  ]);

  const wh = (await f.execute({
    entity_type: 'warehouses',
    action: 'export_csv',
    ids: [f.warehouses[1].id],
  })) as BulkActionResponseData & { csv: string };
  const [header, line] = wh.csv.split('\r\n');
  assert.equal(
    header,
    'id,name,code,contact_name_masked,contact_phone_masked,district,city,status,is_default,created_at'
  );
  assert.ok(line.includes(',N*** V*** A***,'));
  assert.ok(!wh.csv.includes('0907654321') && !wh.csv.includes('Nguyễn'));
});

test('AC-COM-03-06 a keyed replay returns the stored outcome rechecked against current scope', async () => {
  const f = shopFixture();
  const [, north] = f.branches;
  const dto = {
    entity_type: 'branches' as const,
    action: 'deactivate' as const,
    confirm: true,
    ids: [north.id],
    idempotency_key: 'shop-key',
  };
  assert.equal((await f.execute(dto, f.staff)).success_count, 1);
  north.status = 'ACTIVE';
  assert.equal((await f.execute(dto, f.staff)).success_count, 1);
  assert.equal(north.status, 'ACTIVE', 'a replay never mutates again');
  f.users[1].store_scopes = ['south'];
  const replay = await f.execute(dto, f.staff);
  assert.equal(replay.results[0].error?.code, 'SCOPE_FORBIDDEN');
  assert.equal(f.audits.length, 1);
});

test('BR-WH-07 status and export audits store the client IP hash, never the address', async () => {
  const f = shopFixture();
  const ip = '203.0.113.42';
  const hash = createHash('sha256').update(ip).digest('hex').substring(0, 16);
  const ids = [f.warehouses[1].id];
  await f.execute({ entity_type: 'warehouses', ids }, f.owner, ip);
  await f.execute(
    { entity_type: 'branches', action: 'deactivate', confirm: true, ids: [f.branches[1].id] },
    f.owner,
    ip
  );
  await f.execute({ entity_type: 'warehouses', action: 'export_csv', ids }, f.owner, ip);
  await f.execute(
    { entity_type: 'branches', action: 'export_csv', ids: [f.branches[0].id] },
    f.owner,
    ip
  );
  assert.equal(f.audits.length, 4);
  for (const audit of f.audits) {
    assert.equal(audit.ip_address, hash, `${audit.action} stores the hash`);
    assert.ok(!JSON.stringify(audit).includes(ip), `${audit.action} never stores the address`);
  }
});

test('FEAT-ADM-06 without DATA_EXPORT a CSV export is refused; other bulk actions still run', async () => {
  capabilities.disable('DATA_EXPORT');
  try {
    const f = shopFixture();
    const [main, north] = f.branches;
    await assert.rejects(
      f.execute({ entity_type: 'branches', action: 'export_csv', ids: [main.id] }),
      (e: unknown) =>
        e instanceof CanonicalApiException &&
        e.getStatus() === 403 &&
        e.code === 'CAPABILITY_DISABLED'
    );
    assert.equal(f.audits.length, 0);
    const data = await f.execute({
      entity_type: 'branches',
      action: 'deactivate',
      ids: [north.id],
    });
    assert.deepEqual(data.failed_ids, []);
  } finally {
    capabilities.reset();
  }
});
