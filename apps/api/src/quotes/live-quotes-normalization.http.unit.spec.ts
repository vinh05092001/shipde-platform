import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { type ExecutionContext, Injectable } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { CarrierCodeEnum, RoleEnum } from '@prisma/client';
import request from 'supertest';
import { applyBodyParsers } from '../body-parsers';
import { CanonicalApiException } from '../auth/auth.service';
import { CorrelationMiddleware } from '../correlation/correlation.middleware';
import { CARRIER_ADDRESS_READER } from '../carrier-address-mapping/carrier-address-gate';
import { everyCodeMapped } from '../carrier-address-mapping/carrier-address-gate.unit-support';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import {
  FEE_CATALOG_REVISION,
  PLATFORM_QUOTE_TTL_MS,
} from '../quote-normalization/quote-normalizer';
import {
  CARRIER_QUOTE_CLIENT,
  type CarrierQuoteClient,
  type CarrierQuoteOutcome,
} from './carrier-quote-client';
import { LiveQuotesController } from './live-quotes.controller';
import { FANOUT_LIMITS, LiveQuotesService, QUOTE_PERMISSION } from './live-quotes.service';
import { QuoteComparisonController } from './quote-comparison.controller';
import { CarrierPerformanceService } from '../carrier-performance/carrier-performance.service';
import { RoutingDecisionController } from './routing-decision.controller';

const SHOP_A = '11111111-1111-4111-8111-111111111111';
const SHOP_B = '22222222-2222-4222-8222-222222222222';
const ACC_GHN_D2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACC_GHTK_LEGACY = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ACC_VTP_BAD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ACC_JT_HUNG = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ACC_SHOP_B = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

interface TestUser {
  id: string;
  merchant_id: string;
  role: RoleEnum;
  permissions: string[];
  custom_role_id: string | null;
  store_scopes: string[];
  warehouse_scopes: string[];
  carrier_account_scopes: string[];
}

const usersByToken = new Map<string, TestUser>([
  [
    'tok-owner-a',
    {
      id: randomUUID(),
      merchant_id: SHOP_A,
      role: 'OWNER',
      permissions: [QUOTE_PERMISSION],
      custom_role_id: null,
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: [],
    },
  ],
  [
    'tok-scoped-ops-a',
    {
      id: randomUUID(),
      merchant_id: SHOP_A,
      role: 'OPS_CSKH',
      permissions: [QUOTE_PERMISSION],
      custom_role_id: null,
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: [ACC_GHN_D2],
    },
  ],
  [
    'tok-warehouse-a',
    {
      id: randomUUID(),
      merchant_id: SHOP_A,
      role: 'WAREHOUSE',
      permissions: ['shipment:receive_return'],
      custom_role_id: null,
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: [],
    },
  ],
  [
    'tok-owner-b',
    {
      id: randomUUID(),
      merchant_id: SHOP_B,
      role: 'OWNER',
      permissions: [QUOTE_PERMISSION],
      custom_role_id: null,
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: [],
    },
  ],
]);

interface StoredAccount {
  id: string;
  merchant_id: string;
  carrier_code: CarrierCodeEnum;
  status: string;
  environment: string | null;
}

const storedAccounts: StoredAccount[] = [
  {
    id: ACC_GHN_D2,
    merchant_id: SHOP_A,
    carrier_code: 'GHN',
    status: 'ACTIVE',
    environment: 'sandbox',
  },
  {
    id: ACC_GHTK_LEGACY,
    merchant_id: SHOP_A,
    carrier_code: 'GHTK',
    status: 'ACTIVE',
    environment: 'sandbox',
  },
  {
    id: ACC_VTP_BAD,
    merchant_id: SHOP_A,
    carrier_code: 'VIETTEL_POST',
    status: 'ACTIVE',
    environment: 'sandbox',
  },
  {
    id: ACC_JT_HUNG,
    merchant_id: SHOP_A,
    carrier_code: 'JT',
    status: 'ACTIVE',
    environment: 'sandbox',
  },
  {
    id: ACC_SHOP_B,
    merchant_id: SHOP_B,
    carrier_code: 'GHN',
    status: 'ACTIVE',
    environment: 'sandbox',
  },
];

const asked: string[] = [];
const answers = new Map<string, CarrierQuoteOutcome>();
const quoteClientStub: CarrierQuoteClient = {
  quote: (account) => {
    asked.push(account.id);
    const outcome = answers.get(account.id);
    return outcome ? Promise.resolve(outcome) : new Promise(() => undefined);
  },
};

function matchesScope(row: StoredAccount, scopeFilter: Record<string, unknown>): boolean {
  if (!scopeFilter || Object.keys(scopeFilter).length === 0) return true;
  if (Array.isArray(scopeFilter.OR)) {
    return scopeFilter.OR.some((branch) => matchesScope(row, branch as Record<string, unknown>));
  }
  const idCond = scopeFilter.id as { in?: string[] } | undefined;
  if (idCond && Array.isArray(idCond.in)) return idCond.in.includes(row.id);
  return false;
}

@Injectable()
class FakeSessionGuard {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      actorContext?: ActorContext;
      userId?: string;
      merchantId?: string;
      sessionId?: string;
      shopLifecycleState?: string;
    }>();
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
    const user = token ? usersByToken.get(token) : undefined;
    if (!user) {
      throw new CanonicalApiException(401, 'SESSION_INVALID', 'Phiên làm việc không hợp lệ', false);
    }
    req.userId = user.id;
    req.merchantId = user.merchant_id;
    // As SessionGuard does: the shop's lifecycle state rides with the session (FEAT-ADM-05).
    req.shopLifecycleState = 'ACTIVE';
    req.sessionId = 'sess-' + user.id;
    req.actorContext = {
      userId: user.id,
      merchantId: user.merchant_id,
      sessionId: req.sessionId,
      role: user.role,
    };
    return true;
  }
}

@Injectable()
class AllowSeedGuard {
  canActivate(): boolean {
    return true;
  }
}

let app: NestExpressApplication;

before(async () => {
  const rbacStub = {
    assertPlatformSeedReady: () => undefined,
    getActorPermissions: async (actor: ActorContext) => {
      const found = [...usersByToken.values()].find((u) => u.id === actor.userId);
      return found ? found.permissions : [];
    },
    resolveActorFromSession: async (req: { actorContext?: ActorContext }) =>
      req.actorContext ?? null,
    actorHasPermissions: async (actor: ActorContext | null, required: string[]) => {
      if (!actor) return false;
      const found = [...usersByToken.values()].find((u) => u.id === actor.userId);
      if (!found) return false;
      return required.every((perm) => found.permissions.includes(perm));
    },
  };

  const txStub = {
    user: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) =>
        [...usersByToken.values()].find(
          (u) => u.id === where.id && u.merchant_id === where.merchant_id
        ) ?? null,
    },
    carrierAccount: {
      findMany: async ({
        where,
      }: {
        where: {
          AND: [{ merchant_id: string; id?: { in: string[] } }, Record<string, unknown>];
        };
      }) => {
        const [base, scope] = where.AND;
        return storedAccounts.filter(
          (a) =>
            a.merchant_id === base.merchant_id &&
            a.status.toUpperCase() === 'ACTIVE' &&
            a.environment !== null &&
            (!base.id || base.id.in.includes(a.id)) &&
            matchesScope(a, scope)
        );
      },
    },
    routingPolicyVersion: { findFirst: async () => null },
    recommendationWeightVersion: { findFirst: async () => null },
  };

  const prismaStub = {
    $transaction: async <T>(fn: (tx: typeof txStub) => Promise<T>) => fn(txStub),
  };

  const mod = await Test.createTestingModule({
    controllers: [LiveQuotesController, QuoteComparisonController, RoutingDecisionController],
    providers: [
      LiveQuotesService,
      { provide: CarrierPerformanceService, useValue: { settledByCarrier: async () => null } },
      { provide: PrismaService, useValue: prismaStub },
      { provide: RbacService, useValue: rbacStub },
      { provide: CARRIER_QUOTE_CLIENT, useValue: quoteClientStub },
      { provide: FANOUT_LIMITS, useValue: { accountTimeoutMs: 120, budgetMs: 800 } },
      { provide: CARRIER_ADDRESS_READER, useValue: everyCodeMapped },
      PermissionsGuard,
    ],
  })
    .overrideGuard(RbacSeedGuard)
    .useClass(AllowSeedGuard)
    .overrideGuard(SessionGuard)
    .useClass(FakeSessionGuard)
    .compile();

  app = mod.createNestApplication<NestExpressApplication>();
  const correlation = new CorrelationMiddleware();
  app.use((req: never, res: never, next: () => void) => correlation.use(req, res, next));
  applyBodyParsers(app, 5 * 1024 * 1024);
  app.useLogger(false);
  await app.init();
});

after(async () => {
  await app?.close();
});

const validBody = {
  origin: { province_code: '79', district_code: '760', ward_code: '26734' },
  destination: { province_code: '01', district_code: '001', ward_code: '00001' },
  parcel: { weight_gram: 500, declared_value_vnd: 200000 },
  cod_amount_vnd: 150000,
};

function post(path: string, token: string | null, payload: unknown = validBody) {
  const req = request(app.getHttpServer()).post(path);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req.send(payload as object);
}

test('AC-QTE-02-10 live-quotes HTTP returns normalized breakdown, preserves legacy options, and isolates invalid/timeout accounts', async () => {
  const futureExpiry = new Date(Date.now() + 30 * 60_000).toISOString();
  const pastExpiry = new Date(Date.now() - 60_000).toISOString();

  answers.clear();
  answers.set(ACC_GHN_D2, {
    kind: 'QUOTED',
    options: [
      {
        service_code: 'GHN_STD',
        fees: [
          { code: 'COD_FEE', amount_vnd: 5000 },
          { code: 'BASE_FREIGHT', amount_vnd: 25000 },
          { code: 'VAT', amount_vnd: 3000 },
        ],
        total_fee_vnd: 33000,
        sla_days: { min_days: 1, max_days: 2 },
        estimated_delivery_at: '2026-12-08T17:00:00+07:00',
        pickup_window: {
          start_at: '2026-12-06T14:00:00+07:00',
          end_at: '2026-12-06T18:00:00+07:00',
        },
        expires_at: futureExpiry,
      },
      {
        service_code: 'GHN_POLICY',
        fees: [{ code: 'BASE_FREIGHT', amount_vnd: 21000 }],
        total_fee_vnd: 21000,
      },
      {
        service_code: 'GHN_EXPIRED',
        fees: [{ code: 'BASE_FREIGHT', amount_vnd: 15000 }],
        total_fee_vnd: 15000,
        vat_included: true,
        expires_at: pastExpiry,
      },
    ],
  });
  answers.set(ACC_GHTK_LEGACY, {
    kind: 'QUOTED',
    options: [{ service_code: 'GHTK_STD', total_fee_vnd: 27000, expires_at: null }],
  });
  answers.set(ACC_VTP_BAD, {
    kind: 'QUOTED',
    options: [
      {
        service_code: 'VTP_BAD',
        fees: [{ code: 'BASE_FREIGHT', amount_vnd: 10000 }],
        total_fee_vnd: 99999,
        raw_secret: 'DO-NOT-LEAK',
      } as never,
    ],
  });
  // ACC_JT_HUNG is omitted from `answers` -> hangs past 120ms accountTimeoutMs.

  const beforeMs = Date.now();
  const res = await post('/api/v1/shipping-options/live-quotes', 'tok-owner-a').expect(200);
  const afterMs = Date.now();

  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.body.data.truncated, false);
  assert.equal(res.body.data.results.length, 4);
  assert.ok(!JSON.stringify(res.body).includes('DO-NOT-LEAK'));

  const byId = (id: string) =>
    res.body.data.results.find((r: { carrier_account_id: string }) => r.carrier_account_id === id);

  // 1. GHN account: 3 normalized D2 options.
  const ghn = byId(ACC_GHN_D2);
  assert.equal(ghn.availability, 'AVAILABLE');
  assert.equal(ghn.reason_code, null);
  assert.equal(ghn.options.length, 3);

  const [std, policy, expired] = ghn.options;
  assert.equal(std.service_code, 'GHN_STD');
  assert.equal(std.total_fee_vnd, 33000);
  assert.equal(std.expires_at, futureExpiry);
  assert.deepEqual(std.sla_days, { min_days: 1, max_days: 2 });
  assert.equal(std.normalized.fee_catalog_revision, FEE_CATALOG_REVISION);
  assert.deepEqual(
    std.normalized.components.map((c: { code: string; amount_vnd: number }) => [
      c.code,
      c.amount_vnd,
    ]),
    [
      ['BASE_FREIGHT', 25000],
      ['COD_FEE', 5000],
      ['VAT', 3000],
    ]
  );
  assert.equal(std.normalized.subtotal_excl_vat_vnd, 30000);
  assert.deepEqual(std.normalized.vat, { state: 'SEPARATE', amount_vnd: 3000 });
  assert.equal(std.normalized.total_payable_vnd, 33000);
  assert.equal(std.normalized.sla.estimated_delivery_at, '2026-12-08T10:00:00.000Z');
  assert.deepEqual(std.normalized.pickup_window, {
    start_at: '2026-12-06T07:00:00.000Z',
    end_at: '2026-12-06T11:00:00.000Z',
  });
  assert.equal(std.normalized.expiry_source, 'PROVIDER');
  assert.equal(std.normalized.state, 'AVAILABLE');
  const receivedMs = Date.parse(std.normalized.received_at);
  assert.ok(receivedMs >= beforeMs && receivedMs <= afterMs);

  // Platform policy expiry derived from received_at (+15 min), VAT UNKNOWN.
  assert.deepEqual(policy.normalized.vat, { state: 'UNKNOWN', amount_vnd: null });
  assert.equal(policy.normalized.subtotal_excl_vat_vnd, null);
  assert.equal(policy.normalized.pickup_window, null);
  assert.equal(policy.normalized.expiry_source, 'PLATFORM_POLICY');
  assert.equal(
    Date.parse(policy.expires_at),
    Date.parse(policy.normalized.received_at) + PLATFORM_QUOTE_TTL_MS
  );
  assert.equal(policy.normalized.state, 'AVAILABLE');

  // Expired D2 option carries state: EXPIRED and VAT INCLUDED (null subtotal, null VAT amount).
  assert.equal(expired.normalized.state, 'EXPIRED');
  assert.deepEqual(expired.normalized.vat, { state: 'INCLUDED', amount_vnd: null });
  assert.equal(expired.normalized.subtotal_excl_vat_vnd, null);

  // 2. Legacy GHTK account keeps exact 4 QTE-01/SEL-01 wire fields without normalized.
  const ghtk = byId(ACC_GHTK_LEGACY);
  assert.equal(ghtk.availability, 'AVAILABLE');
  assert.deepEqual(ghtk.options, [
    { service_code: 'GHTK_STD', total_fee_vnd: 27000, expires_at: null, sla_days: null },
  ]);

  // 3. Invalid VTP account fails closed alone.
  const vtp = byId(ACC_VTP_BAD);
  assert.deepEqual(
    [vtp.availability, vtp.reason_code, vtp.options],
    ['UNKNOWN_ERROR', 'INVALID_RESPONSE', []]
  );

  // 4. Hung JT account times out alone.
  const jt = byId(ACC_JT_HUNG);
  assert.deepEqual([jt.availability, jt.reason_code, jt.options], ['UNKNOWN_ERROR', 'TIMEOUT', []]);
});

test('AC-QTE-02-10 comparison and routing-decision HTTP preserve normalized results and exclude expired D2 options', async () => {
  const futureExpiry = new Date(Date.now() + 30 * 60_000).toISOString();
  const pastExpiry = new Date(Date.now() - 60_000).toISOString();

  answers.clear();
  answers.set(ACC_GHN_D2, {
    kind: 'QUOTED',
    options: [
      {
        service_code: 'GHN_EXPIRED',
        fees: [{ code: 'BASE_FREIGHT', amount_vnd: 5000 }],
        total_fee_vnd: 5000,
        sla_days: { min_days: 1, max_days: 1 },
        expires_at: pastExpiry,
      },
      {
        service_code: 'GHN_FAST',
        fees: [{ code: 'BASE_FREIGHT', amount_vnd: 35000 }],
        total_fee_vnd: 35000,
        sla_days: { min_days: 1, max_days: 2 },
        expires_at: futureExpiry,
      },
    ],
  });
  answers.set(ACC_GHTK_LEGACY, {
    kind: 'QUOTED',
    options: [
      {
        service_code: 'GHTK_ECO',
        total_fee_vnd: 20000,
        expires_at: null,
        sla_days: { min_days: 4, max_days: 5 },
      },
    ],
  });

  const scopedPayload = { ...validBody, account_ids: [ACC_GHN_D2, ACC_GHTK_LEGACY] };

  const cmp = await post(
    '/api/v1/shipping-options/comparison',
    'tok-owner-a',
    scopedPayload
  ).expect(200);
  assert.equal(cmp.body.data.results[0].options[0].normalized.state, 'EXPIRED');
  assert.equal(cmp.body.data.results[0].options[1].normalized.state, 'AVAILABLE');
  assert.deepEqual(
    cmp.body.data.options.map((o: { service_code: string; badges: string[] }) => [
      o.service_code,
      o.badges,
    ]),
    [
      ['GHN_FAST', ['FASTEST']],
      ['GHTK_ECO', ['CHEAPEST', 'BALANCED']],
    ]
  );

  const routeRes = await post('/api/v1/shipping-options/routing-decision', 'tok-owner-a', {
    ...scopedPayload,
    strategy: 'CHEAPEST',
    override: { carrier_account_id: ACC_GHN_D2, service_code: 'GHN_EXPIRED' },
  }).expect(200);
  assert.equal(routeRes.body.data.decision.source, 'POLICY');
  assert.equal(routeRes.body.data.decision.selected.service_code, 'GHTK_ECO');
  assert.deepEqual(routeRes.body.data.decision.override, {
    carrier_account_id: ACC_GHN_D2,
    service_code: 'GHN_EXPIRED',
    status: 'REJECTED',
    reason_code: 'OPTION_NOT_ELIGIBLE',
  });
});

test('AC-QTE-02-10 preserves RBAC 401/403, tenant & account scope isolation, and 400 body validation', async () => {
  asked.length = 0;
  answers.clear();
  answers.set(ACC_GHN_D2, {
    kind: 'QUOTED',
    options: [
      {
        service_code: 'GHN_STD',
        fees: [{ code: 'BASE_FREIGHT', amount_vnd: 25000 }],
        total_fee_vnd: 25000,
      },
    ],
  });

  await post('/api/v1/shipping-options/live-quotes', null).expect(401);
  await post('/api/v1/shipping-options/live-quotes', 'tok-warehouse-a').expect(403);
  await post('/api/v1/shipping-options/live-quotes', 'tok-owner-a', {
    ...validBody,
    cod_amount_vnd: -1,
  }).expect(400);
  assert.deepEqual(asked, [], 'rejected requests never call any carrier');

  // Tenant B cannot see Tenant A's account even when naming it.
  const cross = await post('/api/v1/shipping-options/live-quotes', 'tok-owner-b', {
    ...validBody,
    account_ids: [ACC_GHN_D2],
  }).expect(200);
  assert.deepEqual(cross.body.data.results, []);
  assert.deepEqual(asked, []);

  // Scoped OPS_CSKH user sees only ACC_GHN_D2, with normalized breakdown.
  const scoped = await post('/api/v1/shipping-options/live-quotes', 'tok-scoped-ops-a').expect(200);
  assert.deepEqual(
    scoped.body.data.results.map((r: { carrier_account_id: string }) => r.carrier_account_id),
    [ACC_GHN_D2]
  );
  assert.equal(scoped.body.data.results[0].options[0].normalized.total_payable_vnd, 25000);
});
