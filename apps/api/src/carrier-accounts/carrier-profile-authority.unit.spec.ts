import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { GRANT_PROFILE, profileScope } from './carrier-profile-authority';

type Member = {
  role: string;
  custom_role_id: string | null;
  store_scopes: string[];
  warehouse_scopes: string[];
  carrier_account_scopes: string[];
};

/** Every call re-reads the stored member, as the locked transaction does. */
function tx(member: () => Member | null) {
  return { user: { findFirst: async () => member() } } as unknown as Prisma.TransactionClient;
}

const forbidden = (err: unknown) =>
  err instanceof CanonicalApiException &&
  err.getStatus() === 403 &&
  (err.getResponse() as { error: { code: string } }).error.code === 'FORBIDDEN';

test('AC-CAR-03-04 a delegated manager is limited to scopes and loses access on the next request', async () => {
  const role = randomUUID();
  const account = randomUUID();
  const warehouse = randomUUID();
  const actor: ActorContext = {
    userId: randomUUID(),
    merchantId: randomUUID(),
    role: 'OPS_CSKH',
    customRoleId: role,
  };
  let member: Member = {
    role: 'OPS_CSKH',
    custom_role_id: role,
    store_scopes: [],
    warehouse_scopes: [warehouse],
    carrier_account_scopes: [account],
  };
  const db = tx(() => member);
  const granted = new Set([GRANT_PROFILE]);

  // Explicit delegation: only the listed accounts in the listed warehouses.
  assert.deepEqual(await profileScope(db, actor, granted), {
    id: { in: [account] },
    warehouse: { OR: [{ id: { in: [warehouse] } }, { code: { in: [warehouse] } }] },
  });
  // The built-in owner keeps the A1 tenant-wide authority.
  assert.deepEqual(
    await profileScope(db, { ...actor, role: 'OWNER', customRoleId: undefined }, granted),
    {}
  );

  // A system role name alone, another role, or a revoked grant is denied.
  for (const [who, perms] of [
    [{ ...actor, customRoleId: undefined }, granted],
    [{ ...actor, role: 'WAREHOUSE' }, granted],
    [{ ...actor, role: 'OWNER' }, granted],
    [actor, new Set<string>()],
  ] as const) {
    await assert.rejects(profileScope(db, who as ActorContext, perms as Set<string>), forbidden);
  }

  // Emptied scopes deny on the next request; nothing is cached between calls.
  member = { ...member, carrier_account_scopes: [] };
  await assert.rejects(profileScope(db, actor, granted), forbidden);
  member = { ...member, carrier_account_scopes: [account], warehouse_scopes: [] };
  await assert.rejects(profileScope(db, actor, granted), forbidden);
});
