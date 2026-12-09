import assert from 'node:assert/strict';
import { it } from 'node:test';
import { HttpStatus } from '@nestjs/common';
import { InvitationStatusEnum, RoleEnum } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { RateLimitService } from '../auth/rate-limit.service';
import { PERMISSIONS_KEY } from '../rbac/rbac.guard';
import type { RbacService } from '../rbac/rbac.service';
import { InvitationsController } from './invitations.controller';
import { InvitationsService } from './invitations.service';

// Prior P1 #6: reading invitations needs iam:manage_users (live grant) and masks email and phone
// unless the caller holds pii:unmask.

const MERCHANT = '33333333-3333-4333-8333-333333333333';
const actor = { userId: '44444444-4444-4444-8444-444444444444', merchantId: MERCHANT };

function service(permissions: string[], role: RoleEnum = RoleEnum.OPS_CSKH) {
  const prisma = {
    user: {
      findFirst: async () => ({
        id: actor.userId,
        role,
        custom_role_id: 'custom-1',
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
        status: 'active',
      }),
    },
    invitation: {
      updateMany: async () => ({ count: 0 }),
      count: async () => 1,
      findMany: async () => [
        {
          id: 'inv-1',
          merchant_id: MERCHANT,
          email: 'invitee.person@example.test',
          phone: '0912345678',
          role: RoleEnum.WAREHOUSE,
          store_scopes: [],
          warehouse_scopes: [],
          status: InvitationStatusEnum.PENDING,
          invited_by_user_id: actor.userId,
          expires_at: new Date(Date.now() + 86_400_000),
          created_at: new Date(),
          consumed_at: null,
        },
      ],
    },
  } as unknown as PrismaService;
  const rbac = { getActorPermissions: async () => permissions } as unknown as RbacService;
  return new InvitationsService(prisma, {} as never, rbac, new RateLimitService());
}

it('masks invitee email and phone without pii:unmask', async () => {
  const res = await service(['iam:manage_users']).listInvitations(actor, {}, 'corr');
  const [item] = res.data;
  assert.notEqual(item.email, 'invitee.person@example.test');
  assert.notEqual(item.phone, '0912345678');
  assert.match(item.email ?? '', /\*/);
  assert.match(item.phone ?? '', /\*/);
  assert.equal(JSON.stringify(res).includes('0912345678'), false);
});

it('returns raw contacts to a caller holding pii:unmask', async () => {
  const res = await service(['iam:manage_users', 'pii:unmask']).listInvitations(actor, {}, 'corr');
  assert.equal(res.data[0].email, 'invitee.person@example.test');
  assert.equal(res.data[0].phone, '0912345678');
});

it('refuses a caller whose iam:manage_users grant was removed, even with a manager role', async () => {
  await assert.rejects(
    service(['pii:unmask'], RoleEnum.OWNER).listInvitations(actor, {}, 'corr'),
    (e: any) => e.getStatus() === HttpStatus.FORBIDDEN && e.code === 'FORBIDDEN'
  );
});

it('the list route requires iam:manage_users at the guard', () => {
  const handler = InvitationsController.prototype.listInvitations;
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, handler), ['iam:manage_users']);
});
