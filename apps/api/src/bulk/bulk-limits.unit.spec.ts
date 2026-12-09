import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BulkActionType, BulkEntityType, BulkItemStatus } from '@shipde/contracts';
import type { Prisma } from '@prisma/client';
import { executeShopItem } from './bulk-shop.executor';
import { executeUserItem } from './bulk-user.executor';
import type { ValidatedBulkActionDto } from './bulk.dto';
import type { SessionService } from '../session/session.service';

/** FEAT-ADM-06 D5: a bulk reactivation past a shop limit fails only that item and writes nothing. */
const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const ROW = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const USER = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';

function tx(limits: Record<string, number | null>, active: number) {
  const writes: string[] = [];
  const row = { id: ROW, status: 'INACTIVE', is_default: false };
  const user = {
    id: USER,
    email: null,
    phone: null,
    role: 'OPS_CSKH',
    status: 'suspended',
    store_scopes: ['*'],
    warehouse_scopes: ['*'],
  };
  const counted = { count: async () => active };
  const client = {
    shopLimit: {
      findUnique: async () => ({
        max_active_users: null,
        max_warehouses: null,
        max_branches: null,
        max_carrier_accounts: null,
        ...limits,
      }),
    },
    $queryRaw: async (sql: TemplateStringsArray) =>
      sql.join('?').includes('AS occupied') ? [{ occupied: BigInt(active) }] : [],
    $executeRaw: async () => 1,
    branch: {
      ...counted,
      findFirst: async () => row,
      updateMany: async () => writes.push('branch'),
    },
    warehouse: {
      ...counted,
      findFirst: async () => ({ ...row, status: 'inactive' }),
      updateMany: async () => writes.push('warehouse'),
    },
    user: {
      count: async () => active,
      findFirst: async () => user,
      update: async () => writes.push('user'),
    },
    invitation: { count: async () => 0 },
    auditLog: { create: async () => writes.push('audit') },
  };
  return { client: client as unknown as Prisma.TransactionClient, writes };
}

const shopActor = { userId: USER, merchantId: SHOP, grant: { all: true, ids: [] } };

test('activating a branch or warehouse at its limit fails the item with the limit message', async () => {
  for (const [entity, key] of [
    [BulkEntityType.BRANCHES, 'max_branches'],
    [BulkEntityType.WAREHOUSES, 'max_warehouses'],
  ] as const) {
    const { client, writes } = tx({ [key]: 2 }, 2);
    const res = await executeShopItem(
      client,
      shopActor,
      entity,
      ROW,
      BulkActionType.ACTIVATE,
      '127.0.0.1',
      'corr'
    );
    assert.equal(res.status, BulkItemStatus.FAILED);
    assert.equal(res.error?.code, 'SHOP_LIMIT_REACHED');
    assert.match(res.error?.message ?? '', /2\/2/);
    assert.deepEqual(writes, []);
    const below = tx({ [key]: 3 }, 2);
    const ok = await executeShopItem(
      below.client,
      shopActor,
      entity,
      ROW,
      BulkActionType.ACTIVATE,
      '127.0.0.1',
      'corr'
    );
    assert.equal(ok.status, BulkItemStatus.SUCCEEDED);
  }
});

test('deactivating is never limited, even above the limit', async () => {
  const { client } = tx({ max_branches: 0 }, 5);
  (client as any).branch.findFirst = async () => ({ id: ROW, status: 'ACTIVE', is_default: false });
  const res = await executeShopItem(
    client,
    shopActor,
    BulkEntityType.BRANCHES,
    ROW,
    BulkActionType.DEACTIVATE,
    '127.0.0.1',
    'corr'
  );
  assert.equal(res.status, BulkItemStatus.SUCCEEDED);
});

test('reactivating a suspended user at the seat limit fails the item without a write', async () => {
  const actor = {
    userId: '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d',
    merchantId: SHOP,
    grants: { role: 'OWNER', store_scopes: ['*'], warehouse_scopes: ['*'] },
  };
  const dto = { action: BulkActionType.ACTIVATE } as ValidatedBulkActionDto;
  const sessions = {} as SessionService;
  const full = tx({ max_active_users: 1 }, 1);
  const res = await executeUserItem(full.client, sessions, actor, USER, dto, '127.0.0.1', 'c');
  assert.equal(res.status, BulkItemStatus.FAILED);
  assert.equal(res.error?.code, 'SHOP_LIMIT_REACHED');
  assert.deepEqual(full.writes, []);
  const open = tx({ max_active_users: null }, 1);
  const ok = await executeUserItem(open.client, sessions, actor, USER, dto, '127.0.0.1', 'c');
  assert.equal(ok.status, BulkItemStatus.SUCCEEDED);
});
