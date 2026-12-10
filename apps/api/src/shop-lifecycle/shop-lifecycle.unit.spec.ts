import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { HttpException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { ShopLifecycleGuard } from './shop-lifecycle.guard';
import { closedShopRefusal, newWorkRefusal } from './shop-lifecycle.policy';
import { ShopLifecycleService, parseLifecycleCommand } from './shop-lifecycle.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const ADMIN = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const SESSION = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const CID = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const operator = { sessionId: SESSION, userId: ADMIN, sessionTokenHash: 'hash' };

function codeOf(err: unknown) {
  assert.ok(err instanceof HttpException, String(err));
  return `${err.getStatus()} ${(err.getResponse() as { error: { code: string } }).error.code}`;
}

function context(req: Record<string, unknown>): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
}

async function guarded(req: Record<string, unknown>, stored?: string | Error) {
  const reads: string[] = [];
  const prisma = {
    merchant: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        reads.push(where.id);
        if (stored instanceof Error) throw stored;
        return stored ? { lifecycle_state: stored } : null;
      },
    },
  };
  try {
    const ok = await new ShopLifecycleGuard(prisma as never).canActivate(context(req));
    return { outcome: ok ? 'pass' : 'deny', reads };
  } catch (err) {
    return { outcome: codeOf(err), reads };
  }
}

test('AC-ADM-05-03 new-work guard matrix: only ACTIVE passes', async () => {
  const matrix: [string, string][] = [
    ['ACTIVE', 'pass'],
    ['RESTRICTED', '403 SHOP_RESTRICTED'],
    ['SUSPENDED', '403 SHOP_RESTRICTED'],
    ['CLOSED', '403 SHOP_CLOSED'],
  ];
  for (const [state, expected] of matrix) {
    // State attached by SessionGuard is used without another read.
    const fromSession = await guarded({ merchantId: SHOP, shopLifecycleState: state });
    assert.equal(fromSession.outcome, expected, state);
    assert.deepEqual(fromSession.reads, []);
    // Without it, the guard reads the shop row itself.
    const fromRow = await guarded({ merchantId: SHOP }, state);
    assert.equal(fromRow.outcome, expected, state);
    assert.deepEqual(fromRow.reads, [SHOP]);
  }
  // No shop on the session: the route's own shop check answers.
  assert.equal((await guarded({ merchantId: null }, 'SUSPENDED')).outcome, 'pass');
  assert.equal((await guarded({})).outcome, 'pass');
  // A missing row is left to the route (404/403 there); a failed read is a retryable 503.
  assert.equal((await guarded({ merchantId: SHOP })).outcome, 'pass');
  assert.equal(
    (await guarded({ merchantId: SHOP }, new Error('down'))).outcome,
    '503 SERVICE_UNAVAILABLE'
  );
});

test('AC-ADM-05-03 SHOP_RESTRICTED carries a Vietnamese, non-retryable message', () => {
  for (const state of ['RESTRICTED', 'SUSPENDED']) {
    const body = newWorkRefusal(state)!.getResponse() as {
      error: { code: string; message: string; retryable: boolean };
    };
    assert.equal(body.error.code, 'SHOP_RESTRICTED');
    assert.equal(body.error.retryable, false);
    assert.match(body.error.message, /Cửa hàng đang bị/);
  }
  assert.equal(newWorkRefusal('ACTIVE'), null);
  assert.equal(newWorkRefusal(undefined), null);
});

test('AC-ADM-05-04 CLOSED keeps only the owner, for reads, export and own sessions', () => {
  const decide = (state: string, role: string | undefined, method: string, path: string) => {
    const refusal = closedShopRefusal(state, role, method, path, SESSION);
    return refusal ? codeOf(refusal) : 'pass';
  };
  for (const state of ['ACTIVE', 'RESTRICTED', 'SUSPENDED'])
    assert.equal(decide(state, 'OPS_CSKH', 'POST', '/api/v1/shipment-drafts'), 'pass');
  for (const role of ['OPS_CSKH', 'ACCOUNTANT', 'WAREHOUSE', undefined]) {
    assert.equal(decide('CLOSED', role, 'GET', '/api/v1/shipments'), '403 SHOP_CLOSED');
    assert.equal(decide('CLOSED', role, 'GET', '/api/v1/me'), '403 SHOP_CLOSED');
    assert.equal(decide('CLOSED', role, 'POST', '/api/v1/auth/logout'), 'pass');
    assert.equal(decide('CLOSED', role, 'POST', '/auth/logout'), 'pass');
    assert.equal(decide('CLOSED', role, 'GET', '/api/v1/sessions'), 'pass');
    assert.equal(decide('CLOSED', role, 'DELETE', `/api/v1/sessions/${SESSION}`), 'pass');
    for (const [method, path] of [
      ['GET', '/auth/logout'],
      ['DELETE', `/api/v1/sessions/${CID}`],
      ['POST', '/api/v1/sessions/revoke-all'],
      ['PATCH', `/api/v1/sessions/${SESSION}/heartbeat`],
      ['GET', `/api/v1/sessions/${SESSION}`],
    ])
      assert.equal(decide('CLOSED', role, method, path), '403 SHOP_CLOSED');
  }
  assert.equal(decide('CLOSED', 'OWNER', 'GET', '/api/v1/cod-ledger'), 'pass');
  assert.equal(decide('CLOSED', 'OWNER', 'GET', '/api/v1/exports/x/download'), 'pass');
  assert.equal(decide('CLOSED', 'OWNER', 'POST', '/api/v1/exports'), 'pass');
  assert.equal(decide('CLOSED', 'OWNER', 'POST', '/api/v1/sessions/revoke-all'), 'pass');
  assert.equal(decide('CLOSED', 'OWNER', 'PATCH', '/api/v1/sessions/x/heartbeat'), 'pass');
  assert.equal(decide('CLOSED', 'OWNER', 'POST', '/api/v1/shipment-drafts'), '403 SHOP_CLOSED');
  assert.equal(decide('CLOSED', 'OWNER', 'PATCH', '/api/v1/shops/profile'), '403 SHOP_CLOSED');
  assert.equal(decide('CLOSED', 'OWNER', 'POST', '/api/v1/invitations'), '403 SHOP_CLOSED');
});

test('AC-ADM-05-03 every listed new-work route carries the guard after its session guard', async () => {
  const routes: [string, string, string][] = [
    ['../shipment-drafts/shipment-drafts.controller', 'ShipmentDraftsController', 'create'],
    ['../shipment-drafts/shipment-drafts.controller', 'ShipmentDraftsController', 'update'],
    ['../shipment-create/shipment-create.controller', 'ShipmentCreateController', 'bulkCreate'],
    ['../shipment-create/shipment-create.controller', 'ShipmentCreateController', 'startBulkJob'],
    ['../shipment-create/shipment-create.controller', 'ShipmentCreateController', 'create'],
    ['../shipment-update/shipment-update.controller', 'ShipmentUpdateController', 'update'],
    ['../shipment-waybill-link/waybill-link.controller', 'WaybillLinkController', 'link'],
    ['../shipment-cancel/shipment-cancel.controller', 'ShipmentCancelController', 'cancel'],
    ['../orders/orders.controller', 'OrdersController', 'create'],
    ['../orders/orders.controller', 'OrdersController', 'ingest'],
    ['../orders/orders.controller', 'OrdersController', 'ingestFile'],
    ['../orders/orders.controller', 'OrdersController', 'edit'],
    [
      '../source-order-imports/source-order-imports.controller',
      'SourceOrderImportsController',
      'stage',
    ],
    ['../quotes/live-quotes.controller', 'LiveQuotesController', 'liveQuotes'],
    ['../quotes/quote-comparison.controller', 'QuoteComparisonController', 'compare'],
    ['../quotes/routing-decision.controller', 'RoutingDecisionController', 'decide'],
    ['../quote-snapshots/quote-snapshots.controller', 'QuoteSnapshotsController', 'capture'],
    ['../pickup-requests/pickup-requests.controller', 'PickupRequestsController', 'create'],
    ['../carrier-accounts/carrier-accounts.controller', 'CarrierAccountsController', 'connect'],
  ];
  for (const [path, name, method] of routes) {
    const mod = (await import(path)) as Record<string, { prototype: Record<string, unknown> }>;
    const controller = mod[name];
    assert.ok(controller, `${name} exported from ${path}`);
    const handler = controller.prototype[method];
    assert.ok(handler, `${name}.${method}`);
    const guards: unknown[] = Reflect.getMetadata(GUARDS_METADATA, handler) ?? [];
    assert.ok(guards.includes(ShopLifecycleGuard), `${name}.${method} is guarded`);
    assert.equal(guards.at(-1), ShopLifecycleGuard, `${name}.${method} runs the guard last`);
  }
});

const valid = {
  state: 'SUSPENDED',
  expected_version: 0,
  reason: 'NON_PAYMENT',
  note: '  Quá hạn thanh toán  ',
};

test('AC-ADM-05-02 the command needs exactly a state, version, reason and a 1–500 character note', () => {
  assert.deepEqual(parseLifecycleCommand(valid), { ...valid, note: 'Quá hạn thanh toán' });
  assert.equal(parseLifecycleCommand({ ...valid, note: 'ồ'.repeat(500) }).note.length, 500);
  for (const bad of [
    null,
    [],
    'x',
    { ...valid, extra: 1 },
    { state: 'SUSPENDED', expected_version: 0, reason: 'NON_PAYMENT' },
    { ...valid, state: 'active' },
    { ...valid, state: 'DELETED' },
    { ...valid, reason: 'OTHER' },
    { ...valid, expected_version: -1 },
    { ...valid, expected_version: 1.5 },
    { ...valid, expected_version: '0' },
    { ...valid, note: '   ' },
    { ...valid, note: 'x'.repeat(501) },
    { ...valid, note: 5 },
    { ...valid, reason: 'REOPEN' },
  ]) {
    assert.throws(
      () => parseLifecycleCommand(bad),
      (err: unknown) => codeOf(err) === '400 VALIDATION_ERROR',
      JSON.stringify(bad)
    );
  }
  assert.equal(
    parseLifecycleCommand({ ...valid, state: 'ACTIVE', reason: 'REOPEN' }).state,
    'ACTIVE'
  );
});

function serviceFixture({
  role = 'PLATFORM_ADMIN',
  sessionMerchant = null as string | null,
  userStatus = 'active',
  assurance = 'MFA',
  shop = { state: 'ACTIVE', version: 0 } as { state: string; version: number } | null,
  failAudit = false,
  // When MFA was last verified, per session read (L13 needs it within 30 minutes for a change).
  verifiedAt = (): Date => new Date(),
} = {}) {
  const calls: string[] = [];
  const audits: Record<string, unknown>[] = [];
  const updates: Record<string, unknown>[] = [];
  let current = shop ? { ...shop } : null;
  const tx = {
    deviceSession: {
      findFirst: async () => {
        calls.push('session');
        return {
          merchant_id: sessionMerchant,
          auth_assurance: assurance,
          mfa_verified_at: assurance === 'MFA' ? verifiedAt() : null,
          user: { merchant_id: sessionMerchant, role, status: userStatus },
        };
      },
    },
    $queryRaw: async () => {
      calls.push('lock');
      return [];
    },
    merchant: {
      findUnique: async () => {
        calls.push('shop');
        return current
          ? {
              id: SHOP,
              name: 'Shop A',
              lifecycle_state: current.state,
              lifecycle_version: current.version,
            }
          : null;
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        calls.push('update');
        updates.push(data);
        current = { state: String(data.lifecycle_state), version: Number(data.lifecycle_version) };
        return {
          id: SHOP,
          name: 'Shop A',
          lifecycle_state: current.state,
          lifecycle_version: current.version,
        };
      },
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        calls.push('audit');
        if (failAudit) throw new Error('audit down');
        audits.push(data);
      },
      findMany: async () => {
        calls.push('history');
        return audits.map((a) => ({
          user_id: a.user_id,
          old_value: a.old_value,
          new_value: a.new_value,
          reason: a.reason,
          created_at: new Date('2026-12-09T03:00:00Z'),
        }));
      },
    },
  };
  const db = { $transaction: (run: (t: typeof tx) => Promise<unknown>) => run(tx) };
  return { service: new ShopLifecycleService(db as never), calls, audits, updates };
}

async function result(run: () => Promise<unknown>) {
  try {
    return { status: 200, data: (await run()) as Record<string, any> };
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException, String(err));
    return { status: err.getStatus(), code: (err.getResponse() as any).error.code };
  }
}

test('AC-ADM-05-01 reads and writes require an active shopless PLATFORM_ADMIN with MFA', async () => {
  for (const options of [
    { role: 'OWNER' },
    { sessionMerchant: SHOP },
    { userStatus: 'suspended' },
  ]) {
    const { service, calls } = serviceFixture(options);
    assert.deepEqual(await result(() => service.execute(SHOP, operator, CID)), {
      status: 403,
      code: 'FORBIDDEN',
    });
    assert.deepEqual(calls, ['session']);
  }
  const noMfa = serviceFixture({ assurance: 'PASSWORD' });
  assert.deepEqual(await result(() => noMfa.service.execute(SHOP, operator, CID)), {
    status: 403,
    code: 'MFA_REQUIRED',
  });
  assert.deepEqual(await result(() => noMfa.service.execute(SHOP, operator, CID, { raw: valid })), {
    status: 403,
    code: 'MFA_REQUIRED',
  });
  assert.ok(!noMfa.calls.includes('update'));
  const anonymous = serviceFixture();
  assert.equal(
    (await result(() => anonymous.service.execute(SHOP, { userId: ADMIN }, CID))).status,
    401
  );
  const gone = serviceFixture({ shop: null });
  assert.deepEqual(await result(() => gone.service.execute(SHOP, operator, CID)), {
    status: 404,
    code: 'NOT_FOUND',
  });
  assert.deepEqual(await result(() => gone.service.execute('not-a-uuid', operator, CID)), {
    status: 404,
    code: 'NOT_FOUND',
  });
});

test('AC-ADM-05-02 a change locks, checks the version and audits in the same transaction', async () => {
  const { service, calls, audits, updates } = serviceFixture();
  const changed = await result(() =>
    service.execute(SHOP.toUpperCase(), operator, CID, { raw: valid })
  );
  assert.equal(changed.status, 200);
  assert.equal(changed.data!.state, 'SUSPENDED');
  assert.equal(changed.data!.version, 1);
  assert.deepEqual(calls, [
    'session',
    'lock',
    'lock',
    'session',
    'shop',
    'update',
    'audit',
    'history',
  ]);
  assert.deepEqual(updates, [
    { lifecycle_state: 'SUSPENDED', lifecycle_version: 1, status: 'suspended' },
  ]);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'shop.lifecycle_changed');
  assert.equal(audits[0].merchant_id, null);
  assert.equal(audits[0].entity_id, SHOP);
  assert.equal(audits[0].reason, 'NON_PAYMENT');
  assert.deepEqual(audits[0].old_value, { state: 'ACTIVE', version: 0 });
  assert.deepEqual(audits[0].new_value, {
    state: 'SUSPENDED',
    version: 1,
    note: 'Quá hạn thanh toán',
    correlation_id: CID,
  });
  assert.deepEqual(changed.data!.history[0], {
    version: 1,
    state: 'SUSPENDED',
    previous_state: 'ACTIVE',
    reason: 'NON_PAYMENT',
    note: 'Quá hạn thanh toán',
    actor_id: ADMIN,
    changed_at: '2026-12-09T03:00:00.000Z',
  });

  // The stale version is refused; nothing more is written.
  assert.deepEqual(await result(() => service.execute(SHOP, operator, CID, { raw: valid })), {
    status: 409,
    code: 'VERSION_CONFLICT',
  });
  // Repeating the current state at the current version is a no-op.
  const replay = await result(() =>
    service.execute(SHOP, operator, CID, { raw: { ...valid, expected_version: 1 } })
  );
  assert.equal(replay.data!.version, 1);
  assert.equal(updates.length, 1);
  assert.equal(audits.length, 1);
  // Reopen.
  const reopened = await result(() =>
    service.execute(SHOP, operator, CID, {
      raw: { state: 'ACTIVE', expected_version: 1, reason: 'REOPEN', note: 'Đã thanh toán' },
    })
  );
  assert.equal(reopened.data!.state, 'ACTIVE');
  assert.equal(updates.at(-1)!.status, 'active');
});

test('AC-ADM-05-11 a change needs MFA verified in the last 30 minutes; a read does not', async () => {
  const stale = () => new Date(Date.now() - 31 * 60 * 1000);
  const old = serviceFixture({ verifiedAt: stale });
  // Refused at the first operator check: no lock, no body, no update, no audit.
  assert.deepEqual(await result(() => old.service.execute(SHOP, operator, CID, { raw: valid })), {
    status: 403,
    code: 'MFA_FRESH_AUTH_REQUIRED',
  });
  assert.deepEqual(old.calls, ['session']);
  // The body is not read before the refusal, so an invalid one gets the same answer.
  assert.deepEqual(await result(() => old.service.execute(SHOP, operator, CID, { raw: {} })), {
    status: 403,
    code: 'MFA_FRESH_AUTH_REQUIRED',
  });
  assert.equal(old.updates.length + old.audits.length, 0);
  // A read keeps the MFA-session rule only.
  const read = await result(() => old.service.execute(SHOP, operator, CID));
  assert.equal(read.status, 200);
  assert.equal(read.data!.state, 'ACTIVE');

  // MFA that goes stale while the change waits for the shop lock is refused under the lock.
  let reads = 0;
  const racing = serviceFixture({
    verifiedAt: () => (++reads === 1 ? new Date() : stale()),
  });
  assert.deepEqual(
    await result(() => racing.service.execute(SHOP, operator, CID, { raw: valid })),
    { status: 403, code: 'MFA_FRESH_AUTH_REQUIRED' }
  );
  assert.deepEqual(racing.calls, ['session', 'lock', 'lock', 'session']);
  assert.equal(racing.updates.length + racing.audits.length, 0);

  // 29 minutes is still fresh.
  const recent = serviceFixture({ verifiedAt: () => new Date(Date.now() - 29 * 60 * 1000) });
  const changed = await result(() => recent.service.execute(SHOP, operator, CID, { raw: valid }));
  assert.equal(changed.status, 200);
  assert.equal(recent.audits.length, 1);
});

test('AC-ADM-05-02 a failed audit write fails the change as a retryable 503', async () => {
  const { service } = serviceFixture({ failAudit: true });
  assert.deepEqual(await result(() => service.execute(SHOP, operator, CID, { raw: valid })), {
    status: 503,
    code: 'SERVICE_UNAVAILABLE',
  });
});
