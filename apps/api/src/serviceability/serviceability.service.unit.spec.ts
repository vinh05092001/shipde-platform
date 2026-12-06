import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { SEED_ELIGIBILITY_RULES } from './eligibility-rules';
import { parseServiceabilityInput } from './serviceability-input';
import type { ProbeAnswer, ProbeOutcome, ProbeRequest } from './serviceability-probe';
import { ServiceabilityService } from './serviceability.service';

const actor = { userId: randomUUID(), merchantId: randomUUID(), sessionId: randomUUID() };
const owner = {
  status: 'ACTIVE',
  role: 'OWNER',
  custom_role_id: null,
  store_scopes: [],
  warehouse_scopes: [],
  carrier_account_scopes: [],
};
const accounts = [
  { id: 'a1', carrier_code: 'GHN', environment: 'sandbox', status: 'ACTIVE', expires_at: null },
  { id: 'a2', carrier_code: 'GHTK', environment: 'sandbox', status: 'TESTING', expires_at: null },
];
const services = [
  { carrierCode: 'GHN', code: 'GHN_FAST', serviceType: 'FAST', evidenceLevel: 'VERIFIED_OFFICIAL' },
  {
    carrierCode: 'GHN',
    code: 'GHN_STANDARD',
    serviceType: 'STANDARD',
    evidenceLevel: 'VERIFIED_OFFICIAL',
  },
  {
    carrierCode: 'GHTK',
    code: 'GHTK_STANDARD',
    serviceType: 'STANDARD',
    evidenceLevel: 'VERIFIED_OFFICIAL',
  },
];
const parsed = parseServiceabilityInput({
  origin: { province_code: '79', district_code: '760', ward_code: '26740' },
  destination: { province_code: '01', district_code: '001', ward_code: '00004' },
  parcel: { weight_g: 800 },
  cod_amount_vnd: 0,
  goods_categories: ['GENERAL'],
});
assert.ok(parsed.input);
const input = parsed.input;
const later = new Date(Date.now() + 3_600_000);
const liveRevision = 'CATALOG-2027-01-01';

function harness(perms: string[], answer: (r: ProbeRequest) => Promise<ProbeOutcome>, role = '') {
  const calls: string[] = [];
  const tx = {
    deviceSession: {
      findFirst: async () => (
        calls.push('session'),
        { status: 'ACTIVE', is_revoked: false, expires_at: later, last_active_at: new Date() }
      ),
    },
    user: { findFirst: async () => (calls.push('user'), { ...owner, role: role || 'OWNER' }) },
    carrierAccount: { findMany: async () => (calls.push('accounts'), accounts) },
    carrierCatalogLive: {
      findUniqueOrThrow: async () => (calls.push('catalog'), { catalogRevision: liveRevision }),
    },
    carrierService: {
      findMany: async ({ where }: { where: { catalogRevision: string } }) => {
        calls.push('services');
        assert.equal(where.catalogRevision, liveRevision);
        return services;
      },
    },
  };
  const db = {
    $transaction: async (
      fn: (client: typeof tx) => unknown,
      opts?: { isolationLevel?: string }
    ) => {
      calls.push(`tx:${opts?.isolationLevel}`);
      const result = await fn(tx);
      calls.push('commit');
      return result;
    },
  };
  const rbac = {
    getActorPermissions: async (_actor: unknown, client: unknown) => {
      calls.push(client === tx ? 'authorize' : 'authorize outside the transaction');
      return perms;
    },
  };
  const probe = {
    check: async (r: ProbeRequest, reply: ProbeAnswer) => {
      calls.push(`probe:${r.service.code}`);
      reply(await answer(r));
    },
  };
  const service = new ServiceabilityService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService,
    SEED_ELIGIBILITY_RULES,
    probe
  );
  return { service, calls };
}

test('AC-AVL-01-07: permission, scope and rows come from one snapshot; carriers after commit', async () => {
  const { service, calls } = harness(['shipment:quote_carrier'], async (r) =>
    r.service.code === 'GHN_FAST' ? Promise.reject(new Error('ECONNRESET')) : { kind: 'SUPPORTED' }
  );
  const result = await service.check(actor, input, 'corr-1');
  assert.deepEqual(calls.slice(0, 8), [
    'tx:RepeatableRead',
    'session',
    'user',
    'authorize',
    'accounts',
    'catalog',
    'services',
    'commit',
  ]);
  // The TESTING account is decided locally, so its carrier is never asked.
  assert.deepEqual(calls.slice(8).sort(), ['probe:GHN_FAST', 'probe:GHN_STANDARD']);
  assert.deepEqual(
    result.options.map((o) => [o.carrier_account_id, o.service_code, o.availability]),
    [
      ['a1', 'GHN_FAST', 'UNKNOWN_ERROR'],
      ['a1', 'GHN_STANDARD', 'AVAILABLE'],
      ['a2', 'GHTK_STANDARD', 'ACCOUNT_ACTION_REQUIRED'],
    ]
  );
  assert.equal(result.rules_version, 'AVL-A1-RULES-1');
  assert.equal(result.catalog_revision, liveRevision);
});

test('AC-AVL-01-08: a missing capability or a platform admin is refused before any row is read', async () => {
  for (const [perms, role] of [
    [[], 'OWNER'],
    [['shipment:quote_carrier'], 'PLATFORM_ADMIN'],
  ] as const) {
    const { service, calls } = harness([...perms], async () => ({ kind: 'SUPPORTED' }), role);
    await assert.rejects(
      service.check(actor, input, 'corr-2'),
      (err: unknown) =>
        err instanceof CanonicalApiException && err.getStatus() === 403 && err.code === 'FORBIDDEN'
    );
    assert.ok(!calls.includes('accounts'), calls.join());
  }
});
