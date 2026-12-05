import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { FindingCasesService } from './finding-cases.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const FINDING = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const DAY = 24 * 3600 * 1000;

/** A tenant-wide OWNER and one finding whose case is `status` with the given money levels. */
function fixture(status: string, accepted: bigint | null, received: bigint | null) {
  const writes: unknown[] = [];
  const kase = {
    id: 'case-1',
    discrepancy_id: FINDING,
    status,
    suspected_vnd: 125000n,
    verified_vnd: 120000n,
    accepted_vnd: accepted,
    received_vnd: received,
    opened_by: USER,
    opened_at: new Date(0),
  };
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        is_revoked: false,
        revoked_at: null,
        expires_at: new Date(Date.now() + DAY),
        last_active_at: new Date(),
      }),
    },
    user: {
      findFirst: async () => ({
        role: 'OWNER',
        custom_role_id: null,
        status: 'active',
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
      }),
    },
    warehouse: { findMany: async () => [] },
    branch: { findMany: async () => [] },
    discrepancy: {
      findFirst: async () => ({
        id: FINDING,
        type: 'D1_WEIGHT',
        status: 'OPEN',
        tracking_code: 'GHN123',
        shipment_id: '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f',
        amount: 125000n,
        branch_id: null,
        warehouse_id: null,
      }),
    },
    findingCase: {
      findFirst: async () => ({ ...kase }),
      updateMany: async (args: { data: { status: string } }) => {
        writes.push(args);
        kase.status = args.data.status;
        return { count: 1 };
      },
      update: async (args: { data: Record<string, unknown> }) => {
        writes.push(args);
        return { ...kase, ...args.data };
      },
    },
    auditLog: { create: async (args: unknown) => void writes.push(args) },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async () => undefined,
    getActorPermissions: async () => [
      'reconciliation:run_review_audit',
      'claim:verify_submit',
      'search:tenant_wide',
    ],
  };
  const service = new FindingCasesService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'OWNER', sessionId: 's1' };
  return { service, actor, writes };
}

async function codeOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return (err.getResponse() as { error: { code: string } }).error.code;
  }
  return 'OK';
}

test('AC-CAS-03-18 a fully recovered case closes only while its totals match', async () => {
  const full = fixture('RECOVERED_FULL', 100000n, 100000n);
  const closed = await full.service.transition(
    full.actor,
    FINDING,
    'RECOVERED_FULL',
    'CLOSED_RECOVERED'
  );
  assert.equal(closed.status, 'CLOSED_RECOVERED');
  assert.equal(full.writes.length, 2);
  for (const received of [null, 90000n]) {
    const short = fixture('RECOVERED_FULL', 100000n, received);
    const code = await codeOf(
      short.service.transition(short.actor, FINDING, 'RECOVERED_FULL', 'CLOSED_RECOVERED')
    );
    assert.equal(code, 'TRANSITION_NOT_ALLOWED');
    assert.equal(short.writes.length, 0);
  }
  // Only installments take the edges into the recovered states.
  const unpaid = fixture('ACCEPTED_UNPAID', 100000n, null);
  assert.equal(
    await codeOf(
      unpaid.service.transition(unpaid.actor, FINDING, 'ACCEPTED_UNPAID', 'RECOVERED_FULL')
    ),
    'TRANSITION_NOT_ALLOWED'
  );
});

test('AC-CAS-03-18 the accepted amount is frozen once an installment is recorded', async () => {
  const started = fixture('PARTIALLY_RECOVERED', 100000n, 60000n);
  const code = await codeOf(
    started.service.recordMoney(started.actor, FINDING, { accepted_vnd: 50000n })
  );
  assert.equal(code, 'RECOVERY_STARTED');
  assert.equal(started.writes.length, 0);
  // The same accepted amount and the verified level stay writable.
  const view = await started.service.recordMoney(started.actor, FINDING, {
    accepted_vnd: 100000n,
    verified_vnd: 110000n,
  });
  assert.equal(view.verified_vnd, 110000);
  const before = fixture('ACCEPTED_UNPAID', 100000n, null);
  const changed = await before.service.recordMoney(before.actor, FINDING, { accepted_vnd: 90000n });
  assert.equal(changed.accepted_vnd, 90000);
});
