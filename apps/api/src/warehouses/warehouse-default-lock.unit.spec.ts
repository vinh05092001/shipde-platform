import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { WarehousesService } from './warehouses.service';

/**
 * FEAT-ADR-01 A2 review round 2: every transaction that can move the default flag takes the
 * per-merchant warehouse lock first, then the target row, then clears the other defaults, so two
 * of them can never wait on each other's rows in opposite orders (deadlock).
 */

const M = '0b6f6a3e-5d1c-4f43-9a52-7c1e2d3f4a01';
const A = '0b6f6a3e-5d1c-4f43-9a52-7c1e2d3f4a0a';
const B = '0b6f6a3e-5d1c-4f43-9a52-7c1e2d3f4a0b';
const owner = { userId: 'u1', merchantId: M, sessionId: 's1', role: 'OWNER' } as ActorContext;

function recorder() {
  const log: string[] = [];
  const row = {
    id: B,
    merchant_id: M,
    code: 'WH-B',
    status: 'active',
    is_default: false,
    city: 'TP Hồ Chí Minh',
    district: 'Quận 1',
    ward: 'Bến Nghé',
    address_line: '1 Lê Lợi',
    contact_name: 'Kho',
    contact_phone: '0901234567',
  };
  const tx = {
    $executeRaw: async () => 0,
    shopLimit: { findUnique: async () => null },
    $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql.join('?');
      if (text.includes('pg_advisory_xact_lock')) {
        log.push(`merchant-lock:${String(values[0])}`);
        return [{ locked: 1 }];
      }
      if (text.includes('FOR SHARE')) {
        log.push('reference-hold');
        return [];
      }
      if (text.includes('FOR UPDATE')) {
        log.push(`row-lock:${String(values[0])}`);
        return [{ city: row.city, district: row.district, ward: row.ward }];
      }
      log.push('other-query');
      return [];
    },
    addressReferenceVersion: { findFirst: async () => null },
    addressReferenceUnit: { findMany: async () => [] },
    warehouse: {
      count: async () => {
        log.push('count');
        return 1;
      },
      updateMany: async ({ where }: { where: { id?: { not?: string } } }) => {
        log.push(`clear-defaults-except:${where.id?.not ?? '-'}`);
        return { count: 1 };
      },
      update: async ({ where, data }: { where: any; data: Record<string, unknown> }) => {
        log.push(`update:${where.id_merchant_id.id}`);
        return { ...row, ...data };
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        log.push('create');
        return { ...row, id: A, ...data };
      },
    },
    auditLog: { create: async () => ({}) },
  };
  const prisma = {
    addressReferenceVersion: tx.addressReferenceVersion,
    addressReferenceUnit: tx.addressReferenceUnit,
    user: { findFirst: async () => ({ role: 'OWNER', warehouse_scopes: ['*'] }) },
    warehouse: { findFirst: async () => row, findUnique: async () => null },
    $transaction: async (run: (t: typeof tx) => unknown) => run(tx),
  } as unknown as PrismaService;
  return { service: new WarehousesService(prisma), log };
}

const MOVE_DEFAULT = [
  `merchant-lock:warehouse-default:${M}`,
  `row-lock:${B}`,
  `clear-defaults-except:${B}`,
  `update:${B}`,
];

test('PATCH is_default and POST /default lock in the same order', async () => {
  const patch = recorder();
  await patch.service.updateWarehouse(B, { is_default: true }, M, owner, 'c1', '127.0.0.1');
  const post = recorder();
  await post.service.setDefaultWarehouse(B, M, owner, 'c2', '127.0.0.1');
  assert.deepEqual(patch.log, MOVE_DEFAULT);
  assert.deepEqual(post.log, MOVE_DEFAULT);
});

test('every other warehouse write takes the merchant lock before any row', async () => {
  const plain = recorder();
  await plain.service.updateWarehouse(B, { name: 'Kho B2' }, M, owner, 'c3', '127.0.0.1');
  assert.deepEqual(plain.log, [MOVE_DEFAULT[0], MOVE_DEFAULT[1], `update:${B}`]);

  const off = recorder();
  await off.service.deactivateWarehouse(B, M, owner, 'c4', '127.0.0.1');
  assert.deepEqual(off.log, [MOVE_DEFAULT[0], MOVE_DEFAULT[1], `update:${B}`]);

  const created = recorder();
  await created.service.createWarehouse(
    {
      name: 'Kho A',
      code: 'WH-A',
      contact_name: 'Kho',
      contact_phone: '0901234567',
      address_line: '1 Lê Lợi',
      city: 'TP Hồ Chí Minh',
      district: 'Quận 1',
      ward: 'Bến Nghé',
      is_default: true,
    } as never,
    M,
    owner,
    'c5',
    '127.0.0.1'
  );
  // No version is active here, so the seed answers and no reference row is held (D15.3).
  assert.deepEqual(created.log, [MOVE_DEFAULT[0], 'count', 'clear-defaults-except:-', 'create']);
});
