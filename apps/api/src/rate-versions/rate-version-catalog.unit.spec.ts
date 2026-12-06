import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { APPROVE_PERMISSION, RateVersionReviewService } from './rate-version-review.service';
import type { RateActor } from './rate-versions.service';

const merchantId = randomUUID();
const author = randomUUID();
const reviewer = randomUUID();
const accountId = randomUUID();
const liveRevision = 'CATALOG-2027-01-01';

/** The live catalog as `carrier_services` rows: carrier, code, active. */
const CATALOG = [
  { carrierCode: 'GHN', code: 'GHN_STANDARD', isActive: true },
  { carrierCode: 'GHN', code: 'GHN_RETIRED', isActive: false },
  { carrierCode: 'GHTK', code: 'GHTK_STANDARD', isActive: true },
];

type Where = { catalogRevision: string; carrierCode: string; code: string; isActive: boolean };

/** One PENDING_REVIEW version on a GHN account; records writes, audits and catalog lookups. */
function harness(serviceCode: string) {
  const updates: unknown[] = [];
  const audits: unknown[] = [];
  const lookups: Where[] = [];
  const row = {
    id: randomUUID(),
    merchant_id: merchantId,
    carrier_account_id: accountId,
    service_code: serviceCode,
    version: 1,
    status: 'PENDING_REVIEW',
    effective_from: new Date('2027-01-01T00:00:00Z'),
    effective_to: null,
    source_reference: 'Phu luc 2',
    volumetric_divisor: 5000,
    weight_rounding_step_g: 500,
    vat_rate_bps: 800,
    prices_include_vat: false,
    vat_rounding: 'HALF_UP',
    created_by: author,
    created_at: new Date('2026-12-03T00:00:00Z'),
    submitted_by: author,
    submitted_at: new Date('2026-12-03T01:00:00Z'),
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
  };
  const tx = {
    $queryRaw: () => Promise.resolve([row]),
    deviceSession: {
      findFirst: () =>
        Promise.resolve({
          status: 'ACTIVE',
          expires_at: new Date(Date.now() + 3_600_000),
          last_active_at: new Date(),
        }),
    },
    user: {
      findFirst: () =>
        Promise.resolve({
          role: 'ACCOUNTANT',
          custom_role_id: randomUUID(),
          carrier_account_scopes: ['*'],
        }),
    },
    carrierAccount: {
      findFirst: ({ where }: { where: { id: string; merchant_id: string } }) =>
        Promise.resolve(
          where.id === accountId && where.merchant_id === merchantId
            ? { carrier_code: 'GHN' }
            : null
        ),
    },
    carrierCatalogLive: { findUniqueOrThrow: async () => ({ catalogRevision: liveRevision }) },
    carrierService: {
      findFirst: ({ where }: { where: Where }) => {
        lookups.push(where);
        const hit = CATALOG.find(
          (s) =>
            where.catalogRevision === liveRevision &&
            s.carrierCode === where.carrierCode &&
            s.code === where.code &&
            s.isActive === where.isActive
        );
        return Promise.resolve(hit ? { id: randomUUID() } : null);
      },
    },
    rateContractVersion: {
      updateMany: ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return Promise.resolve({ count: 1 });
      },
      // FEAT-RATE-05 D12: approval also re-reads the stored test examples; none here.
      findFirstOrThrow: () =>
        Promise.resolve({ ...row, ...(updates.at(-1) as object), rules: [], test_examples: [] }),
    },
    auditLog: {
      create: ({ data }: { data: unknown }) => {
        audits.push(data);
        return Promise.resolve(data);
      },
    },
  };
  const db = { $transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const rbac = {
    lockAndAuthorizeActor: () => Promise.resolve({ permSet: new Set([APPROVE_PERMISSION]) }),
  };
  const service = new RateVersionReviewService(db as never, rbac as never);
  return { service, updates, audits, lookups };
}

const actor = {
  userId: reviewer,
  merchantId,
  sessionId: randomUUID(),
  role: 'ACCOUNTANT',
} as RateActor;

const notInCatalog = (err: unknown) =>
  err instanceof CanonicalApiException &&
  err.getStatus() === 409 &&
  err.code === 'SERVICE_NOT_IN_CATALOG' &&
  !JSON.stringify(err.getResponse()).includes('STANDARD');

test('AC-RATE-03-06 approval refuses a service missing from, or inactive in, the carrier catalog', async () => {
  // A generic code, another carrier's code, a lower-case variant and an inactive service.
  for (const code of ['STANDARD', 'GHTK_STANDARD', 'ghn_standard', 'GHN_RETIRED']) {
    const h = harness(code);
    await assert.rejects(h.service.approve(actor, randomUUID(), 'c'), notInCatalog, code);
    assert.equal(h.updates.length, 0, `${code}: nothing is written`);
    assert.equal(h.audits.length, 0, `${code}: no audit row`);
    assert.equal(h.lookups[0].carrierCode, 'GHN', 'looked up for the account carrier');
  }

  const ok = harness('GHN_STANDARD');
  const view = await ok.service.approve(actor, randomUUID(), 'c');
  assert.equal(view.status, 'APPROVED');
  assert.deepEqual(ok.lookups, [
    { catalogRevision: liveRevision, carrierCode: 'GHN', code: 'GHN_STANDARD', isActive: true },
  ]);

  // Reject never consults the catalog, so a version with a wrong code can always be closed.
  const wrong = harness('STANDARD');
  const rejected = await wrong.service.reject(actor, randomUUID(), 'Sai ma dich vu', 'c');
  assert.equal(rejected.status, 'REJECTED');
  assert.equal(wrong.lookups.length, 0);
});
