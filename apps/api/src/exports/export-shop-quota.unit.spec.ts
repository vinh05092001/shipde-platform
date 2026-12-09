import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { AppConfig } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { capabilityStore } from '../auth/capability-store.fixture';
import { RateLimitService } from '../auth/rate-limit.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { ExportsService } from './exports.service';

// Review P2-2: the shop's daily export quota (50) is counted only after the export is authorized,
// so a member without the permission (or a revoked session) cannot use it up.

const SHOP = '55555555-5555-4555-8555-555555555555';
const reachedWork = new Error('export work started');

function setup() {
  let allowed = false;
  const prisma = {
    // FEAT-ADM-06: createExportJob checks DATA_EXPORT (on by default) before the quota.
    productCapability: capabilityStore(),
    $transaction: async () => {
      throw reachedWork;
    },
  } as unknown as PrismaService;
  const rbac = { actorHasPermissions: async () => allowed } as unknown as RbacService;
  const service = new ExportsService(prisma, rbac, new RateLimitService(), {
    NODE_ENV: 'development',
  } as AppConfig);
  const create = (userId: string) =>
    service.createExportJob(
      SHOP,
      { userId, merchantId: SHOP } as never,
      { resource: 'users', format: 'csv' } as never,
      '192.0.2.1',
      'corr'
    );
  return { create, allow: () => (allowed = true) };
}

it('unauthorized attempts do not consume the shop quota', async () => {
  const s = setup();
  for (let i = 0; i < 60; i++) {
    await assert.rejects(
      s.create(`intruder-${i}`),
      (e) => e instanceof CanonicalApiException && e.getStatus() === 403
    );
  }
  s.allow();
  await assert.rejects(s.create('member'), reachedWork);
});

it('authorized exports are limited to 50 per shop per day', async () => {
  const s = setup();
  s.allow();
  for (let i = 0; i < 50; i++) await assert.rejects(s.create(`member-${i}`), reachedWork);
  await assert.rejects(s.create('member-51'), (e) => {
    assert.ok(e instanceof CanonicalApiException);
    assert.equal(e.getStatus(), 429);
    assert.equal(e.code, 'RATE_LIMITED');
    assert.ok((e.retryAfterSeconds ?? 0) > 60);
    return true;
  });
});
