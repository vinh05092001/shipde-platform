import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasVerifiedConnection } from '../carrier-accounts/verified-connection';
import type { ActorContext } from '../rbac/rbac.dto';
import { OnboardingStepId, OnboardingStepStatus } from './onboarding.dto';
import { OnboardingService } from './onboarding.service';

const SHOP = '6f1c2a3b-0000-4000-8000-000000000001';
const owner = { userId: 'u-1', merchantId: SHOP, role: 'OWNER' } as unknown as ActorContext;

/** A configured shop with a warehouse and a saved carrier account; `verifiedAt` is its test. */
function shop(opts: { verifiedAt?: Date; completed?: string[]; resetAt?: Date | null } = {}) {
  const queries: { sql: string; values: unknown[] }[] = [];
  const audits: unknown[] = [];
  const state: Record<string, unknown> = {
    id: 'onb-1',
    merchant_id: SHOP,
    status: 'IN_PROGRESS',
    completed_steps: opts.completed ?? [],
    skipped_steps: [],
    step_data: null,
    reset_at: opts.resetAt ?? null,
    completed_at: null,
    updated_at: new Date(),
  };
  const db = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      queries.push({ sql, values });
      if (!sql.includes('FROM carrier_test_requests')) return [];
      const since = (values[1] as { values?: unknown[] } | undefined)?.values?.[0] as Date;
      const ok = opts.verifiedAt && (!since || opts.verifiedAt > since);
      return ok ? [{ ok: 1 }] : [];
    },
    merchant: {
      findUnique: async () => ({
        legal_name: 'Shop',
        tax_code: '0312345678',
        updated_at: new Date(),
        operating_notes: null,
        warehouses: [{ id: 'w-1' }],
        users: [{ id: 'u-1' }],
        invitations: [],
        orders: [],
        shipments: [],
        // A saved TESTING account exists, which alone used to satisfy step 4.
        carrier_accounts: [{ id: 'ca-1' }],
      }),
    },
    onboardingState: {
      findUnique: async () => state,
      findUniqueOrThrow: async () => state,
      update: async ({ data }: { data: Record<string, unknown> }) => Object.assign(state, data),
    },
    auditLog: { create: async (args: unknown) => (audits.push(args), {}) },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  return { service: new OnboardingService(db as never), state, audits, queries };
}

const status = (steps: { id: string; status: string }[], id: string) =>
  steps.find((s) => s.id === id)?.status;

test('AC-CAR-02-11 onboarding step 4 needs scoped verification evidence since the reset epoch', async () => {
  // A new untested account plus a stale client completion: step 4 stays open, TEST_ORDER blocked.
  const queued = shop({ completed: [OnboardingStepId.CARRIER_ACCOUNT] });
  const view = (await queued.service.getOnboardingState(SHOP, 'c-1')).data.steps;
  assert.notEqual(status(view, OnboardingStepId.CARRIER_ACCOUNT), OnboardingStepStatus.COMPLETED);
  assert.equal(status(view, OnboardingStepId.TEST_ORDER), OnboardingStepStatus.BLOCKED);
  // Explicit completion without evidence is refused and writes nothing.
  await assert.rejects(
    queued.service.completeStep(SHOP, OnboardingStepId.CARRIER_ACCOUNT, {}, owner, 'c-2', '::1'),
    (err: { code?: string; getStatus(): number }) =>
      err.code === 'CARRIER_VERIFICATION_REQUIRED' && err.getStatus() === 400
  );
  assert.deepEqual(queued.audits, []);

  // Evidence from before a reset is stale; evidence after it completes step 4 both ways.
  const resetAt = new Date('2026-12-01T00:00:00Z');
  const stale = shop({ verifiedAt: new Date('2026-11-30T00:00:00Z'), resetAt });
  const staleView = (await stale.service.getOnboardingState(SHOP, 'c-3')).data.steps;
  assert.notEqual(status(staleView, OnboardingStepId.CARRIER_ACCOUNT), 'COMPLETED');
  const fresh = shop({ verifiedAt: new Date('2026-12-02T00:00:00Z'), resetAt });
  const auto = (await fresh.service.getOnboardingState(SHOP, 'c-4')).data.steps;
  assert.equal(status(auto, OnboardingStepId.CARRIER_ACCOUNT), OnboardingStepStatus.COMPLETED);
  const done = await fresh.service.completeStep(
    SHOP,
    OnboardingStepId.CARRIER_ACCOUNT,
    {},
    owner,
    'c-5',
    '::1'
  );
  assert.equal(status(done.data.steps, OnboardingStepId.CARRIER_ACCOUNT), 'COMPLETED');
  const testOrder = done.data.steps.find((s) => s.id === OnboardingStepId.TEST_ORDER)!;
  assert.equal(testOrder.status, OnboardingStepStatus.BLOCKED);
  assert.equal(testOrder.blocking_reasons.length, 1);

  // The evidence query is tenant-scoped, needs a passed test of the current version on an ACTIVE
  // connected account, and passes the reset epoch.
  const probe = fresh.queries.find((q) => q.sql.includes('FROM carrier_test_requests'));
  assert.ok(probe);
  assert.equal(probe.values[0], SHOP);
  for (const part of [
    "r.status = 'SUCCEEDED'",
    "a.status = 'ACTIVE'",
    'a.environment IS NOT NULL',
    'a.encrypted_credentials = v.id::text',
  ]) {
    assert.ok(probe.sql.includes(part), part);
  }
  const reads: unknown[][] = [];
  await hasVerifiedConnection(
    {
      $queryRaw: (async (_s: TemplateStringsArray, ...v: unknown[]) => (
        reads.push(v), []
      )) as never,
    },
    SHOP,
    resetAt
  );
  assert.deepEqual((reads[0][1] as { values: unknown[] }).values, [resetAt]);
});
