import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { UsersService } from './users.service';

/**
 * BR-USR-01 across endpoints: single-user suspension takes the same merchant lock as
 * POST /bulk-actions and counts active owners under it. A fake proves ordering only;
 * the two-connection proof needs the database Supertest.
 */
test('BR-USR-01 counts active owners under the merchant lock shared with bulk actions', async () => {
  const merchant_id = randomUUID();
  const owner = (id: string) => ({ id, merchant_id, role: 'OWNER', status: 'active' });
  const actor = owner(randomUUID());
  const target = owner(randomUUID());
  const users = [actor, target];
  const sql: string[] = [];
  const db = {
    user: {
      findFirst: ({ where }: { where: { id: string } }) => users.find((u) => u.id === where.id),
      count: ({ where }: { where: { status: { in: string[] } } }) =>
        users.filter((u) => u.role === 'OWNER' && where.status.in.includes(u.status)).length,
      update: ({ where, data }: { where: { id: string }; data: { status: string } }) =>
        Object.assign(users.find((u) => u.id === where.id) ?? {}, data),
    },
    auditLog: { create: () => undefined },
    $queryRaw: (query: TemplateStringsArray) => {
      sql.push(query.join('?'));
      // A concurrent bulk suspension of the actor commits while this lock waits.
      if (query.join('?').includes('FROM merchants')) actor.status = 'suspended';
    },
    $transaction: (run: (tx: unknown) => unknown) => run(db),
  };
  const sessions = { revokeTargetUserSessions: async () => 0 };
  const service = new UsersService(db as never, sessions as never);
  await assert.rejects(
    service.suspendUser(
      target.id,
      { reason: 'Rotation' },
      { userId: actor.id, merchantId: merchant_id, role: 'OWNER' },
      '',
      'corr'
    ),
    (err) => err instanceof CanonicalApiException && err.code === 'CANNOT_REMOVE_LAST_OWNER'
  );
  assert.match(sql[0] ?? '', /FROM merchants .*FOR NO KEY UPDATE/);
  assert.equal(target.status, 'active');
});
