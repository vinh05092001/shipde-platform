import { randomUUID } from 'node:crypto';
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

export function bulkFixture(permission = true) {
  const merchantId = randomUUID();
  const newUser = (status: string) => ({
    id: randomUUID(),
    merchant_id: merchantId,
    role: 'OPS_CSKH',
    status,
    email: 'user@example.invalid',
    phone: '0901234567',
    full_name: 'Bulk user',
    created_at: new Date('2026-12-01T00:00:00.000Z'),
    store_scopes: ['north'],
    warehouse_scopes: ['warehouse'],
  });
  const owner = {
    ...newUser('active'),
    role: 'OWNER',
    store_scopes: ['*'],
    warehouse_scopes: ['*'],
  };
  const staff = newUser('active');
  const suspended = newUser('suspended');
  const foreign = { ...newUser('suspended'), merchant_id: randomUUID() };
  const users = [owner, staff, suspended, foreign];
  const audits: Prisma.AuditLogUncheckedCreateInput[] = [];
  const batches: BulkActionBatch[] = [];
  const sql: string[] = [];
  // Simulates a concurrent commit that lands while a lock query waits.
  const hooks: { onLock?: (query: string) => void } = {};
  const sessions = [
    {
      user_id: staff.id,
      merchant_id: merchantId,
      status: 'ACTIVE',
      revoke_reason: '',
      revoked_by: '',
    },
  ];
  type UserKey = { id: string; merchant_id: string };
  const findUser = (where: UserKey) =>
    users.find((user) => user.id === where.id && user.merchant_id === where.merchant_id);
  const tx = {
    productCapability: capabilities,
    shopLimit: { findUnique: async () => null },
    $queryRaw: (query: TemplateStringsArray) => {
      sql.push(query.join('?'));
      hooks.onLock?.(query.join('?'));
    },
    $executeRaw: (statement: Prisma.Sql | TemplateStringsArray) =>
      sql.push('sql' in statement ? statement.sql : statement.join('?')),
    user: {
      findFirst: ({ where }: { where: UserKey }) => {
        const user = findUser(where);
        return user ? { ...user } : null;
      },
      findMany: ({ where }: { where: { merchant_id: string; id: { in: string[] } } }) =>
        users
          .filter((u) => u.merchant_id === where.merchant_id && where.id.in.includes(u.id))
          .map((u) => ({ ...u })),
      count: ({
        where,
      }: {
        where: { merchant_id: string; role: string; status: { in: string[] }; id: { not: string } };
      }) =>
        users.filter(
          (u) =>
            u.merchant_id === where.merchant_id &&
            u.id !== where.id.not &&
            u.role === where.role &&
            where.status.in.includes(u.status)
        ).length,
      update: ({ where, data }: { where: UserKey; data: { status: string } }) => {
        const user = findUser(where);
        if (!user) throw new Error('Missing test user');
        Object.assign(user, data);
      },
    },
    auditLog: {
      create: ({ data }: { data: Prisma.AuditLogUncheckedCreateInput }) => audits.push(data),
    },
    mfaChallenge: { updateMany: async () => ({ count: 0 }) },
    deviceSession: {
      updateMany: ({
        where,
        data,
      }: {
        where: { user_id: string; merchant_id: string; status: string };
        data: Partial<(typeof sessions)[number]>;
      }) => {
        const matches = sessions.filter(
          (s) =>
            s.user_id === where.user_id &&
            s.merchant_id === where.merchant_id &&
            s.status === where.status
        );
        matches.forEach((s) => Object.assign(s, data));
        return { count: matches.length };
      },
    },
    bulkActionBatch: {
      findUnique: ({
        where,
      }: {
        where: {
          merchant_id_idempotency_key: Pick<BulkActionBatch, 'merchant_id' | 'idempotency_key'>;
        };
      }) => {
        const key = where.merchant_id_idempotency_key;
        return batches.find(
          (b) => b.merchant_id === key.merchant_id && b.idempotency_key === key.idempotency_key
        );
      },
      create: ({ data }: { data: BulkActionBatch }) => batches.push({ ...data }),
      update: ({ where, data }: { where: UserKey; data: Partial<BulkActionBatch> }) => {
        const batch = batches.find((b) => b.id === where.id && b.merchant_id === where.merchant_id);
        if (!batch) throw new Error('Missing test batch');
        Object.assign(batch, data);
      },
    },
  };
  const prisma = {
    $transaction: (run: (transaction: typeof tx) => unknown) => run(tx),
  } as unknown as PrismaService;
  const rbac = {
    actorHasPermissions: async (_actor: unknown, permissions: string[]) =>
      permission && permissions.length === 1 && permissions[0] === 'iam:manage_users',
    lockAndAuthorizeActor: async (_tx: unknown, actor: { userId: string }) => {
      sql.push('LOCK_ACTOR');
      const caller = users.find((u) => u.id === actor.userId);
      if (!permission || caller?.status !== 'active')
        throw new CanonicalApiException(403, 'FORBIDDEN', 'Caller lost authority');
      return { actorSnapshot: actor };
    },
  } as unknown as RbacService;
  const service = new BulkService(prisma, rbac, new SessionService(prisma));
  async function execute(
    ids: string[],
    options: Partial<ValidatedBulkActionDto> = {},
    caller = owner
  ): Promise<BulkActionResponseData> {
    const result = await service.executeBulkAction(
      merchantId,
      { userId: caller.id, merchantId, role: caller.role },
      { entity_type: 'users', action: 'activate', ids, ...options },
      '',
      'test-correlation'
    );
    return result.data;
  }
  return {
    owner,
    staff,
    suspended,
    foreign,
    users,
    sessions,
    audits,
    batches,
    sql,
    hooks,
    execute,
  };
}
