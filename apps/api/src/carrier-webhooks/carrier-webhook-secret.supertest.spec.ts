import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Prisma, type RoleEnum } from '@prisma/client';
import request from 'supertest';
import { RateLimitService } from '../auth/rate-limit.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { applyBodyParsers } from '../body-parsers';
import { CarrierAccountsController } from '../carrier-accounts/carrier-accounts.controller';
import { CarrierAccountsService } from '../carrier-accounts/carrier-accounts.service';
import { CONNECT_PERMISSION } from '../carrier-accounts/carrier-account-scope';
import { CarrierProfileService } from '../carrier-accounts/carrier-profile.service';
import { CarrierStationsService } from '../ghn/carrier-stations.service';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { VerificationQueue } from '../carrier-accounts/verification-queue';
import { APP_CONFIG } from '../config.token';
import { CorrelationMiddleware } from '../correlation/correlation.middleware';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacModule } from '../rbac/rbac.module';
import { RbacService } from '../rbac/rbac.service';
import { SessionModule } from '../session/session.module';
import { SessionService } from '../session/session.service';
import { CarrierWebhooksModule } from './carrier-webhooks.module';
import { EVENT_ID_HEADER, SIGNATURE_HEADER, TIMESTAMP_HEADER, sign } from './webhook-signature';

interface AccountRow {
  id: string;
  merchant_id: string;
  carrier_code: 'GHN' | 'GHTK';
  label: string;
  environment: string | null;
  permission_profile: string | null;
  warehouse_id: string | null;
  status: string;
  created_at: Date;
  webhook_secret_version: number;
  webhook_secret_previous_version: number | null;
  webhook_secret_previous_expires_at: Date | null;
  webhook_secret_rotated_at: Date | null;
}

interface RotationReceiptRow {
  id: string;
  merchant_id: string;
  carrier_account_id: string;
  key_hash: string;
  fingerprint: string;
  version: number;
  previous_version: number | null;
  previous_expires_at: Date | null;
  rotated_at: Date;
}

interface AuditRow {
  id: string;
  merchant_id: string;
  user_id: string;
  actor: string;
  action: string;
  entity_type: string;
  entity_id: string;
  reason: string | null;
  old_value: unknown;
  new_value: unknown;
}

interface WebhookEventRow {
  id: string;
  merchant_id: string;
  carrier_account_id: string;
  dedupe_key: string;
  body_sha256: string;
  received_at: Date;
  sender_signature: string | null;
}

interface UserRow {
  id: string;
  merchant_id: string;
  role: RoleEnum;
  custom_role_id: string | null;
  status: string;
  permissions: string[];
  store_scopes: string[];
  warehouse_scopes: string[];
  carrier_account_scopes: string[];
}

interface SessionRow {
  id: string;
  user_id: string;
  merchant_id: string;
  token_hash: string;
  status: 'ACTIVE' | 'REVOKED' | 'EXPIRED';
  is_revoked: boolean;
  expires_at: Date;
  last_active_at: Date;
  auth_assurance: 'PASSWORD' | 'MFA';
  mfa_verified_at: Date | null;
}

interface StoreState {
  accounts: Map<string, AccountRow>;
  rotations: Map<string, RotationReceiptRow>;
  audits: AuditRow[];
  webhookEvents: Map<string, WebhookEventRow>;
}

function cloneState(state: StoreState): StoreState {
  return {
    accounts: new Map(
      [...state.accounts.entries()].map(([k, v]) => [
        k,
        {
          ...v,
          created_at: new Date(v.created_at),
          webhook_secret_previous_expires_at: v.webhook_secret_previous_expires_at
            ? new Date(v.webhook_secret_previous_expires_at)
            : null,
          webhook_secret_rotated_at: v.webhook_secret_rotated_at
            ? new Date(v.webhook_secret_rotated_at)
            : null,
        },
      ])
    ),
    rotations: new Map(
      [...state.rotations.entries()].map(([k, v]) => [
        k,
        {
          ...v,
          previous_expires_at: v.previous_expires_at ? new Date(v.previous_expires_at) : null,
          rotated_at: new Date(v.rotated_at),
        },
      ])
    ),
    audits: state.audits.map((row) => ({ ...row })),
    webhookEvents: new Map([...state.webhookEvents.entries()].map(([k, v]) => [k, { ...v }])),
  };
}

function createTransactionalHarness() {
  let state: StoreState = {
    accounts: new Map(),
    rotations: new Map(),
    audits: [],
    webhookEvents: new Map(),
  };
  const users = new Map<string, UserRow>();
  const sessions = new Map<string, SessionRow>();
  let failNextAudit = false;
  let holdLockMs = 0;

  // Serialize transactions using an async queue to model PostgreSQL row-level locking.
  let txQueue = Promise.resolve();

  function buildClient(cur: StoreState) {
    return {
      user: {
        findUnique: async ({ where }: { where: { id: string } }) => users.get(where.id) ?? null,
        findFirst: async ({ where }: { where: { id?: string; merchant_id?: string } }) => {
          const u = where.id ? users.get(where.id) : undefined;
          if (!u) return null;
          if (where.merchant_id && u.merchant_id !== where.merchant_id) return null;
          return u;
        },
      },
      deviceSession: {
        findFirst: async ({
          where,
        }: {
          where: {
            id?: string;
            user_id?: string;
            status?: string;
            is_revoked?: boolean;
            expires_at?: { gt: Date };
            last_active_at?: { gt: Date };
          };
        }) => {
          for (const s of sessions.values()) {
            if (where.id && s.id !== where.id) continue;
            if (where.user_id && s.user_id !== where.user_id) continue;
            if (where.status && s.status !== where.status) continue;
            if (where.is_revoked !== undefined && s.is_revoked !== where.is_revoked) continue;
            if (where.expires_at?.gt && !(s.expires_at > where.expires_at.gt)) continue;
            if (where.last_active_at?.gt && !(s.last_active_at > where.last_active_at.gt)) continue;
            return { id: s.id };
          }
          return null;
        },
      },
      carrierAccount: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          cur.accounts.get(where.id) ?? null,
        findMany: async ({ where }: { where: { AND?: Array<{ merchant_id?: string }> } }) => {
          const merchantId = where?.AND?.[0]?.merchant_id;
          return (
            [...cur.accounts.values()]
              .filter(
                (a) => (!merchantId || a.merchant_id === merchantId) && a.environment !== null
              )
              // This fixture provisions webhook secrets, not carrier API credentials.
              .map((a) => ({ ...a, credential_versions: [] }))
          );
        },
        update: async ({
          where,
          data,
        }: {
          where: { merchant_id_id: { merchant_id: string; id: string } };
          data: Partial<AccountRow>;
        }) => {
          const row = cur.accounts.get(where.merchant_id_id.id);
          if (!row || row.merchant_id !== where.merchant_id_id.merchant_id) {
            throw new Error('Record to update not found');
          }
          Object.assign(row, data);
          return { id: row.id };
        },
      },
      carrierWebhookSecretRotation: {
        findUnique: async ({
          where,
        }: {
          where: { merchant_id_key_hash: { merchant_id: string; key_hash: string } };
        }) => {
          const k = `${where.merchant_id_key_hash.merchant_id}:${where.merchant_id_key_hash.key_hash}`;
          return cur.rotations.get(k) ?? null;
        },
        create: async ({ data }: { data: Omit<RotationReceiptRow, 'id'> }) => {
          const k = `${data.merchant_id}:${data.key_hash}`;
          if (cur.rotations.has(k)) {
            throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
              code: 'P2002',
              clientVersion: '6.19.3',
            });
          }
          const row: RotationReceiptRow = { id: randomUUID(), ...data };
          cur.rotations.set(k, row);
          return { id: row.id };
        },
      },
      carrierWebhookEvent: {
        findUnique: async ({
          where,
        }: {
          where: {
            carrier_account_id_dedupe_key: { carrier_account_id: string; dedupe_key: string };
          };
        }) => {
          const key = `${where.carrier_account_id_dedupe_key.carrier_account_id}:${where.carrier_account_id_dedupe_key.dedupe_key}`;
          return cur.webhookEvents.get(key) ?? null;
        },
        create: async ({
          data,
        }: {
          data: {
            merchant_id: string;
            carrier_account_id: string;
            dedupe_key: string;
            body_sha256: string;
            sender_signature?: string | null;
          };
        }) => {
          const key = `${data.carrier_account_id}:${data.dedupe_key}`;
          if (cur.webhookEvents.has(key)) throw { code: 'P2002' };
          const row: WebhookEventRow = {
            id: randomUUID(),
            merchant_id: data.merchant_id,
            carrier_account_id: data.carrier_account_id,
            dedupe_key: data.dedupe_key,
            body_sha256: data.body_sha256,
            received_at: new Date(),
            sender_signature: data.sender_signature ?? null,
          };
          cur.webhookEvents.set(key, row);
          return row;
        },
      },
      carrierCallEvent: {
        findMany: async () => [],
      },
      auditLog: {
        // Owner list reads support-connect attribution; this fixture has no support connects.
        findMany: async () => [],
        create: async ({ data }: { data: Omit<AuditRow, 'id'> }) => {
          if (failNextAudit) {
            failNextAudit = false;
            throw new Error('simulated audit write failure');
          }
          const row: AuditRow = {
            id: randomUUID(),
            merchant_id: data.merchant_id,
            user_id: data.user_id,
            actor: data.actor,
            action: data.action,
            entity_type: data.entity_type,
            entity_id: data.entity_id,
            reason: data.reason ?? null,
            old_value: data.old_value ?? null,
            new_value: data.new_value ?? null,
          };
          cur.audits.push(row);
          return row;
        },
      },
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join(' ');
        if (sql.includes('SELECT now()')) {
          return [{ now: new Date() }];
        }
        if (sql.includes('FROM carrier_accounts')) {
          const [merchantId, accountId] = values as [string, string];
          if (holdLockMs > 0) {
            await new Promise((r) => setTimeout(r, holdLockMs));
          }
          const row = cur.accounts.get(accountId);
          if (!row || row.merchant_id !== merchantId) return [];
          return [row];
        }
        if (sql.includes('FROM carrier_call_events')) {
          return [];
        }
        return [];
      },
    };
  }

  const prisma = {
    ...buildClient(state),
    get carrierAccount() {
      return buildClient(state).carrierAccount;
    },
    get carrierWebhookEvent() {
      return buildClient(state).carrierWebhookEvent;
    },
    get carrierWebhookSecretRotation() {
      return buildClient(state).carrierWebhookSecretRotation;
    },
    get auditLog() {
      return buildClient(state).auditLog;
    },
    get user() {
      return buildClient(state).user;
    },
    get deviceSession() {
      return buildClient(state).deviceSession;
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const prev = txQueue;
      let release!: () => void;
      txQueue = new Promise<void>((r) => {
        release = r;
      });
      await prev;
      try {
        const working = cloneState(state);
        const result = await fn(buildClient(working));
        state = working;
        return result;
      } finally {
        release();
      }
    },
  };

  const sessionService = {
    validateSession: async (
      tokenHash: string,
      scope: { userId: string; merchantId?: string | null }
    ) => {
      for (const s of sessions.values()) {
        if (
          s.token_hash === tokenHash &&
          s.user_id === scope.userId &&
          (scope.merchantId === undefined || s.merchant_id === scope.merchantId) &&
          s.status === 'ACTIVE' &&
          !s.is_revoked &&
          s.expires_at > new Date()
        ) {
          return {
            userId: s.user_id,
            merchantId: s.merchant_id,
            sessionId: s.id,
            authAssurance: s.auth_assurance,
            mfaVerifiedAt: s.mfa_verified_at,
          };
        }
      }
      return null;
    },
  };

  const rbacService = {
    assertPlatformSeedReady: () => undefined,
    resolveActorFromSession: async (req: {
      userId?: string;
      merchantId?: string;
      sessionId?: string;
      authAssurance?: string;
      mfaVerifiedAt?: Date | null;
    }): Promise<ActorContext> => {
      const user = req.userId ? users.get(req.userId) : undefined;
      if (!user) throw new Error('User not found');
      return {
        userId: user.id,
        merchantId: user.merchant_id,
        role: user.role,
        customRoleId: user.custom_role_id,
        sessionId: req.sessionId,
        authAssurance: req.authAssurance,
        mfaVerifiedAt: req.mfaVerifiedAt,
      };
    },
    getActorPermissions: async (actor: ActorContext) => {
      const user = actor.userId ? users.get(actor.userId) : undefined;
      return user?.permissions ?? [];
    },
    actorHasPermissions: async (actor: ActorContext, required: string[]) => {
      const user = actor.userId ? users.get(actor.userId) : undefined;
      const perms = new Set(user?.permissions ?? []);
      return required.every((p) => perms.has(p));
    },
    lockAndAuthorizeActor: async (
      _tx: unknown,
      actor: ActorContext,
      required: string[]
    ): Promise<{
      actorSnapshot: ActorContext;
      effectivePerms: string[];
      permSet: Set<string>;
    }> => {
      const user = actor.userId ? users.get(actor.userId) : undefined;
      const session = actor.sessionId ? sessions.get(actor.sessionId) : undefined;
      if (!user || !session || session.status !== 'ACTIVE' || session.is_revoked) {
        throw new Error('Unauthorized actor snapshot');
      }
      const permSet = new Set(user.permissions);
      for (const reqPerm of required) {
        if (!permSet.has(reqPerm)) throw new Error('Missing permission');
      }
      return {
        actorSnapshot: {
          userId: user.id,
          merchantId: user.merchant_id,
          role: user.role,
          customRoleId: user.custom_role_id,
          sessionId: session.id,
          authAssurance: session.auth_assurance,
          mfaVerifiedAt: session.mfa_verified_at,
        },
        effectivePerms: user.permissions,
        permSet,
      };
    },
  };

  function addAccount(merchant_id: string, overrides: Partial<AccountRow> = {}): AccountRow {
    const row: AccountRow = {
      id: randomUUID(),
      merchant_id,
      carrier_code: 'GHN',
      label: `acct-${randomUUID().slice(0, 8)}`,
      environment: 'sandbox',
      permission_profile: 'OBSERVE',
      warehouse_id: null,
      status: 'ACTIVE',
      created_at: new Date(),
      webhook_secret_version: 1,
      webhook_secret_previous_version: null,
      webhook_secret_previous_expires_at: null,
      webhook_secret_rotated_at: null,
      ...overrides,
    };
    state.accounts.set(row.id, row);
    return row;
  }

  function createSession(opts: {
    merchantId: string;
    role: RoleEnum;
    customRoleId?: string | null;
    permissions?: string[];
    authAssurance: 'PASSWORD' | 'MFA';
    mfaVerifiedAt: Date | null;
  }) {
    const userId = randomUUID();
    const sessionId = randomUUID();
    const user: UserRow = {
      id: userId,
      merchant_id: opts.merchantId,
      role: opts.role,
      custom_role_id: opts.customRoleId ?? null,
      status: 'active',
      permissions: opts.permissions ?? [CONNECT_PERMISSION],
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: ['*'],
    };
    users.set(userId, user);
    const { token } = signAccessToken(
      { sub: userId, sid: sessionId, mid: opts.merchantId, role: opts.role, st: 'ACTIVE' },
      resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
      3600
    );
    const tokenHash = createHash('sha256').update(token).digest('hex');
    sessions.set(sessionId, {
      id: sessionId,
      user_id: userId,
      merchant_id: opts.merchantId,
      token_hash: tokenHash,
      status: 'ACTIVE',
      is_revoked: false,
      expires_at: new Date(Date.now() + 3600_000),
      last_active_at: new Date(),
      auth_assurance: opts.authAssurance,
      mfa_verified_at: opts.mfaVerifiedAt,
    });
    return { userId, sessionId, token };
  }

  return {
    prisma,
    sessionService,
    rbacService,
    addAccount,
    createSession,
    getState: () => state,
    setFailNextAudit: (v: boolean) => {
      failNextAudit = v;
    },
    setHoldLockMs: (ms: number) => {
      holdLockMs = ms;
    },
  };
}

async function createApp() {
  const harness = createTransactionalHarness();
  const vault = new CarrierVault(randomBytes(32));
  const moduleRef = await Test.createTestingModule({
    imports: [PrismaModule, RbacModule, SessionModule, CarrierWebhooksModule],
    controllers: [CarrierAccountsController],
    providers: [
      CarrierAccountsService,
      { provide: CarrierProfileService, useValue: {} },
      { provide: CarrierStationsService, useValue: {} },
      { provide: VerificationQueue, useValue: {} },
      { provide: CarrierVault, useValue: vault },
      // FEAT-CAR-12: CarrierAccountsService reads CARRIER_MODE; this root module must provide it.
      { provide: APP_CONFIG, useValue: { CARRIER_MODE: 'disabled' } },
    ],
  })
    .overrideProvider(APP_CONFIG)
    .useValue({ CARRIER_MODE: 'disabled' })
    .overrideProvider(PrismaService)
    .useValue(harness.prisma)
    .overrideProvider(CarrierVault)
    .useValue(vault)
    .overrideProvider(RateLimitService)
    .useValue(new RateLimitService())
    .overrideProvider(SessionService)
    .useValue(harness.sessionService)
    .overrideProvider(RbacService)
    .useValue(harness.rbacService)
    .compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  const correlation = new CorrelationMiddleware();
  app.use(correlation.use.bind(correlation));
  await app.init();
  return { app, harness, vault };
}

test('AC-TRK-01-07 owner step-up refusal, cross-merchant denial, reveal/rotate overlap and expiry, concurrency/retry, and audit/list redaction', async (t) => {
  const { app, harness } = await createApp();
  const logLines: string[] = [];
  const capture = (...args: unknown[]) => void logLines.push(args.map(String).join(' '));
  t.mock.method(console, 'error', capture);
  t.mock.method(console, 'warn', capture);
  t.after(async () => {
    await app.close();
  });

  const merchantA = randomUUID();
  const merchantB = randomUUID();
  const accountA = harness.addAccount(merchantA);
  const revokedAccountA = harness.addAccount(merchantA, { status: 'REVOKED' });

  const ownerAFresh = harness.createSession({
    merchantId: merchantA,
    role: 'OWNER',
    authAssurance: 'MFA',
    mfaVerifiedAt: new Date(),
  });
  const ownerANoMfa = harness.createSession({
    merchantId: merchantA,
    role: 'OWNER',
    authAssurance: 'PASSWORD',
    mfaVerifiedAt: null,
  });
  const ownerAStaleMfa = harness.createSession({
    merchantId: merchantA,
    role: 'OWNER',
    authAssurance: 'MFA',
    mfaVerifiedAt: new Date(Date.now() - 31 * 60 * 1000),
  });
  const staffAFresh = harness.createSession({
    merchantId: merchantA,
    role: 'OPS_CSKH',
    authAssurance: 'MFA',
    mfaVerifiedAt: new Date(),
  });
  const customOwnerAFresh = harness.createSession({
    merchantId: merchantA,
    role: 'OWNER',
    customRoleId: randomUUID(),
    authAssurance: 'MFA',
    mfaVerifiedAt: new Date(),
  });
  const ownerBFresh = harness.createSession({
    merchantId: merchantB,
    role: 'OWNER',
    authAssurance: 'MFA',
    mfaVerifiedAt: new Date(),
  });

  const revealUrl = (id: string) => `/api/v1/carrier-accounts/${id}/webhook-secret/reveal`;
  const rotateUrl = (id: string) => `/api/v1/carrier-accounts/${id}/webhook-secret/rotate`;
  const webhookUrl = (id: string) => `/api/v1/carrier-webhooks/${id}`;

  const sendSignedWebhook = (
    accountId: string,
    secretHex: string,
    version: number,
    payload: string,
    eventId: string
  ) => {
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = `v${version}=${sign(Buffer.from(secretHex, 'hex'), ts, eventId, Buffer.from(payload, 'utf8'), version)}`;
    return request(app.getHttpServer())
      .post(webhookUrl(accountId))
      .set('Content-Type', 'application/json')
      .set(TIMESTAMP_HEADER, ts)
      .set(SIGNATURE_HEADER, sig)
      .set(EVENT_ID_HEADER, eventId)
      .set('x-correlation-id', randomUUID())
      .send(payload);
  };

  // 1. Owner step-up refusal and non-owner denial at BOTH reveal and rotate.
  for (const denied of [
    { label: 'owner without MFA', session: ownerANoMfa, expectedCode: 'MFA_FRESH_AUTH_REQUIRED' },
    {
      label: 'owner with stale MFA',
      session: ownerAStaleMfa,
      expectedCode: 'MFA_FRESH_AUTH_REQUIRED',
    },
    {
      label: 'non-owner staff with connect permission',
      session: staffAFresh,
      expectedCode: 'FORBIDDEN',
    },
    { label: 'custom-role owner', session: customOwnerAFresh, expectedCode: 'FORBIDDEN' },
  ]) {
    const revRes = await request(app.getHttpServer())
      .post(revealUrl(accountA.id))
      .set('Authorization', `Bearer ${denied.session.token}`)
      .set('x-correlation-id', randomUUID());
    assert.equal(revRes.status, 403, `${denied.label} reveal must return 403`);
    assert.equal(revRes.body.error.code, denied.expectedCode);
    assert.equal(revRes.headers['cache-control'], 'private, no-store');
    assert.equal(revRes.body.data, undefined);

    const rotRes = await request(app.getHttpServer())
      .post(rotateUrl(accountA.id))
      .set('Authorization', `Bearer ${denied.session.token}`)
      .set('Idempotency-Key', `deny-${randomUUID()}`)
      .set('Content-Type', 'application/json')
      .set('x-correlation-id', randomUUID())
      .send(JSON.stringify({ overlap_seconds: 600 }));
    assert.equal(rotRes.status, 403, `${denied.label} rotate must return 403`);
    assert.equal(rotRes.body.error.code, denied.expectedCode);
    assert.equal(rotRes.headers['cache-control'], 'private, no-store');
    assert.equal(rotRes.body.data, undefined);
  }

  // Unauthenticated request is rejected with 401.
  const unauthRes = await request(app.getHttpServer()).post(revealUrl(accountA.id));
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.headers['cache-control'], 'private, no-store');

  // 2. Second merchant denial (cross-tenant isolation) at BOTH reveal and rotate.
  const crossReveal = await request(app.getHttpServer())
    .post(revealUrl(accountA.id))
    .set('Authorization', `Bearer ${ownerBFresh.token}`)
    .set('x-correlation-id', randomUUID());
  assert.equal(crossReveal.status, 404);
  assert.equal(crossReveal.body.error.code, 'CARRIER_ACCOUNT_NOT_FOUND');
  assert.equal(crossReveal.headers['cache-control'], 'private, no-store');

  const crossRotate = await request(app.getHttpServer())
    .post(rotateUrl(accountA.id))
    .set('Authorization', `Bearer ${ownerBFresh.token}`)
    .set('Idempotency-Key', `cross-${randomUUID()}`)
    .set('Content-Type', 'application/json')
    .set('x-correlation-id', randomUUID())
    .send(JSON.stringify({ overlap_seconds: 600 }));
  assert.equal(crossRotate.status, 404);
  assert.equal(crossRotate.body.error.code, 'CARRIER_ACCOUNT_NOT_FOUND');
  assert.equal(crossRotate.headers['cache-control'], 'private, no-store');
  assert.equal(harness.getState().accounts.get(accountA.id)?.webhook_secret_version, 1);

  // Merchant B denial audits never contain Merchant A's account UUID.
  const merchantBAudits = harness.getState().audits.filter((a) => a.merchant_id === merchantB);
  assert.equal(merchantBAudits.length, 2);
  assert.ok(
    !JSON.stringify(merchantBAudits).includes(accountA.id),
    'cross-tenant denial audit must not leak foreign account ID'
  );

  // 3. Owner reveal (v1) + initial v1 webhook verification.
  const revealV1 = await request(app.getHttpServer())
    .post(revealUrl(accountA.id))
    .set('Authorization', `Bearer ${ownerAFresh.token}`)
    .set('x-correlation-id', randomUUID());
  assert.equal(revealV1.status, 200);
  assert.equal(revealV1.headers['cache-control'], 'private, no-store');
  assert.equal(revealV1.headers.etag, undefined);
  assert.equal(revealV1.body.data.account_id, accountA.id);
  assert.equal(revealV1.body.data.key_version, 1);
  assert.equal(revealV1.body.data.signature_prefix, 'v1');
  assert.equal(revealV1.body.data.secret_encoding, 'hex');
  assert.equal(revealV1.body.data.previous_key_version, null);
  assert.equal(revealV1.body.data.previous_expires_at, null);
  const secretV1: string = revealV1.body.data.secret;
  assert.ok(/^[0-9a-f]{64}$/.test(secretV1), 'revealed v1 secret must be 64 lowercase hex');

  const v1InitialDelivery = await sendSignedWebhook(
    accountA.id,
    secretV1,
    1,
    '{"order_code":"GHN-V1","status":"picked"}',
    'evt-v1-initial'
  );
  assert.equal(v1InitialDelivery.status, 202);

  // Revoked account cannot reveal or rotate.
  const revRevoked = await request(app.getHttpServer())
    .post(revealUrl(revokedAccountA.id))
    .set('Authorization', `Bearer ${ownerAFresh.token}`)
    .set('x-correlation-id', randomUUID());
  assert.equal(revRevoked.status, 409);
  assert.equal(revRevoked.body.error.code, 'CARRIER_ACCOUNT_STATE_CONFLICT');

  const rotRevoked = await request(app.getHttpServer())
    .post(rotateUrl(revokedAccountA.id))
    .set('Authorization', `Bearer ${ownerAFresh.token}`)
    .set('Idempotency-Key', `revoked-${randomUUID()}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ overlap_seconds: 600 }));
  assert.equal(rotRevoked.status, 409);
  assert.equal(rotRevoked.body.error.code, 'CARRIER_ACCOUNT_STATE_CONFLICT');

  // Out-of-bounds overlap_seconds rejected with 400 VALIDATION_ERROR.
  for (const invalidOverlap of [-1, 86401, 1.5, '600']) {
    const badOverlap = await request(app.getHttpServer())
      .post(rotateUrl(accountA.id))
      .set('Authorization', `Bearer ${ownerAFresh.token}`)
      .set('Idempotency-Key', `bad-ov-${randomUUID()}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ overlap_seconds: invalidOverlap }));
    assert.equal(badOverlap.status, 400);
    assert.equal(badOverlap.body.error.code, 'VALIDATION_ERROR');
  }

  // 4. Atomic rollback on audit write failure leaves version unchanged.
  harness.setFailNextAudit(true);
  const failedRotate = await request(app.getHttpServer())
    .post(rotateUrl(accountA.id))
    .set('Authorization', `Bearer ${ownerAFresh.token}`)
    .set('Idempotency-Key', `rollback-${randomUUID()}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ overlap_seconds: 600 }));
  assert.equal(failedRotate.status, 503);
  assert.equal(harness.getState().accounts.get(accountA.id)?.webhook_secret_version, 1);

  // 5. Concurrent rotation with the SAME Idempotency-Key + idempotent retry preserves original expiry.
  const rotateKey1 = `rotate-k1-${randomUUID()}`;
  harness.setHoldLockMs(25);
  const [rotA, rotB] = await Promise.all([
    request(app.getHttpServer())
      .post(rotateUrl(accountA.id))
      .set('Authorization', `Bearer ${ownerAFresh.token}`)
      .set('Idempotency-Key', rotateKey1)
      .set('Content-Type', 'application/json')
      .set('x-correlation-id', randomUUID())
      .send(JSON.stringify({ overlap_seconds: 600 })),
    request(app.getHttpServer())
      .post(rotateUrl(accountA.id))
      .set('Authorization', `Bearer ${ownerAFresh.token}`)
      .set('Idempotency-Key', rotateKey1)
      .set('Content-Type', 'application/json')
      .set('x-correlation-id', randomUUID())
      .send(JSON.stringify({ overlap_seconds: 600 })),
  ]);
  harness.setHoldLockMs(0);
  assert.equal(rotA.status, 200);
  assert.equal(rotB.status, 200);
  assert.equal(rotA.headers['cache-control'], 'private, no-store');
  assert.equal(rotA.headers.etag, undefined);
  assert.equal(rotA.body.data.key_version, 2);
  assert.equal(rotB.body.data.key_version, 2);
  assert.equal(rotA.body.data.signature_prefix, 'v2');
  assert.equal(rotA.body.data.previous_key_version, 1);
  assert.equal(
    rotA.body.data.previous_expires_at,
    rotB.body.data.previous_expires_at,
    'concurrent idempotent retry must not extend old validity'
  );
  const secretV2: string = rotA.body.data.secret;
  assert.ok(/^[0-9a-f]{64}$/.test(secretV2), 'rotated v2 secret must be 64 lowercase hex');
  assert.ok(secretV2 !== secretV1, 'rotated v2 secret must differ from v1');
  assert.ok(secretV2 === rotB.body.data.secret, 'idempotent replay must return same v2 secret');

  // Reusing the same Idempotency-Key with a different overlap_seconds conflicts (409).
  const conflictRes = await request(app.getHttpServer())
    .post(rotateUrl(accountA.id))
    .set('Authorization', `Bearer ${ownerAFresh.token}`)
    .set('Idempotency-Key', rotateKey1)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ overlap_seconds: 1200 }));
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.body.error.code, 'IDEMPOTENCY_CONFLICT');

  // Exactly one rotated audit row was committed for the concurrent identical retry.
  const rotatedAuditsAfterV2 = harness
    .getState()
    .audits.filter((a) => a.action === 'carrier.webhook_secret.rotated');
  assert.equal(rotatedAuditsAfterV2.length, 1);

  // 6. Current (v2) and previous (v1) key acceptance during overlap, and expired denial after overlap.
  const v2DuringOverlap = await sendSignedWebhook(
    accountA.id,
    secretV2,
    2,
    '{"order_code":"GHN-V2","status":"delivering"}',
    'evt-v2-overlap'
  );
  assert.equal(v2DuringOverlap.status, 202);

  const v1DuringOverlap = await sendSignedWebhook(
    accountA.id,
    secretV1,
    1,
    '{"order_code":"GHN-V1-OVERLAP","status":"delivering"}',
    'evt-v1-during-overlap'
  );
  assert.equal(v1DuringOverlap.status, 202);

  // Move previous_expires_at into the past to verify expired previous key denial while v2 verifies.
  const storedAccountA = harness.getState().accounts.get(accountA.id);
  assert.ok(storedAccountA);
  storedAccountA.webhook_secret_previous_expires_at = new Date(Date.now() - 1000);

  const v1Expired = await sendSignedWebhook(
    accountA.id,
    secretV1,
    1,
    '{"order_code":"GHN-V1-EXPIRED","status":"delivered"}',
    'evt-v1-expired'
  );
  assert.equal(v1Expired.status, 401);
  assert.equal(v1Expired.body.error.code, 'WEBHOOK_SIGNATURE_INVALID');

  const v2StillValid = await sendSignedWebhook(
    accountA.id,
    secretV2,
    2,
    '{"order_code":"GHN-V2-VALID","status":"delivered"}',
    'evt-v2-after-expiry'
  );
  assert.equal(v2StillValid.status, 202);

  // 7. Zero-overlap rotation v2 -> v3 immediately revokes v2, and stale rotateKey1 replay refuses to disclose v2.
  const rotateKey2 = `rotate-k2-${randomUUID()}`;
  const rotV3 = await request(app.getHttpServer())
    .post(rotateUrl(accountA.id))
    .set('Authorization', `Bearer ${ownerAFresh.token}`)
    .set('Idempotency-Key', rotateKey2)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ overlap_seconds: 0 }));
  assert.equal(rotV3.status, 200);
  assert.equal(rotV3.body.data.key_version, 3);
  assert.equal(rotV3.body.data.previous_key_version, null);
  assert.equal(rotV3.body.data.previous_expires_at, null);
  const secretV3: string = rotV3.body.data.secret;
  assert.ok(secretV3 !== secretV2, 'v3 secret must differ from v2');

  const v2Cutoff = await sendSignedWebhook(
    accountA.id,
    secretV2,
    2,
    '{"order_code":"GHN-V2-CUTOFF","status":"delivered"}',
    'evt-v2-cutoff'
  );
  assert.equal(v2Cutoff.status, 401);
  assert.equal(v2Cutoff.body.error.code, 'WEBHOOK_SIGNATURE_INVALID');

  const v3Accepted = await sendSignedWebhook(
    accountA.id,
    secretV3,
    3,
    '{"order_code":"GHN-V3","status":"delivered"}',
    'evt-v3-accepted'
  );
  assert.equal(v3Accepted.status, 202);

  // Replaying rotateKey1 (which created superseded v2) must NOT disclose v2.
  const staleReplay = await request(app.getHttpServer())
    .post(rotateUrl(accountA.id))
    .set('Authorization', `Bearer ${ownerAFresh.token}`)
    .set('Idempotency-Key', rotateKey1)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ overlap_seconds: 600 }));
  assert.equal(staleReplay.status, 409);
  assert.equal(staleReplay.body.error.code, 'CARRIER_ACCOUNT_STATE_CONFLICT');
  assert.ok(!JSON.stringify(staleReplay.body).includes(secretV2));

  // 8. List/read model (GET /api/v1/carrier-accounts) NEVER includes any webhook secret material.
  const listRes = await request(app.getHttpServer())
    .get('/api/v1/carrier-accounts')
    .set('Authorization', `Bearer ${ownerAFresh.token}`)
    .set('x-correlation-id', randomUUID());
  assert.equal(listRes.status, 200);
  const listJson = JSON.stringify(listRes.body);
  for (const s of [secretV1, secretV2, secretV3]) {
    assert.ok(!listJson.includes(s), 'carrier account list must never expose webhook secret');
  }
  assert.ok(
    !listJson.includes('webhook_secret'),
    'carrier account list must not expose secret fields'
  );

  // 9. Audit redaction, DB non-plaintext check, and log redaction.
  const serializedAudits = JSON.stringify(harness.getState().audits);
  const serializedAccounts = JSON.stringify([...harness.getState().accounts.values()]);
  const serializedRotations = JSON.stringify([...harness.getState().rotations.values()]);
  const serializedLogs = logLines.join('\n');

  for (const s of [secretV1, secretV2, secretV3]) {
    assert.ok(
      !serializedAudits.includes(s),
      'audit logs must never contain webhook secret material'
    );
    assert.ok(
      !serializedAccounts.includes(s),
      'carrier_accounts must never store plaintext secret'
    );
    assert.ok(
      !serializedRotations.includes(s),
      'carrier_webhook_secret_rotations must never store plaintext secret'
    );
    assert.ok(!serializedLogs.includes(s), 'logs must never contain webhook secret material');
  }

  // Non-sensitive audit metadata is preserved (not corrupted to [REDACTED] by key-name matcher).
  const firstRotated = rotatedAuditsAfterV2[0];
  assert.equal((firstRotated.old_value as Record<string, unknown>).version, 1);
  assert.equal((firstRotated.new_value as Record<string, unknown>).version, 2);
  assert.equal((firstRotated.new_value as Record<string, unknown>).previous_version, 1);
  assert.equal((firstRotated.new_value as Record<string, unknown>).overlap_seconds, 600);

  // 10. Body parser & path hardening + concurrent distinct rotations serialize cleanly without extending v1.
  const oversized = await request(app.getHttpServer())
    .post(rotateUrl(accountA.id))
    .set('Authorization', `Bearer ${ownerAFresh.token}`)
    .set('Idempotency-Key', `oversize-${randomUUID()}`)
    .set('Content-Type', 'application/json')
    .send(' '.repeat(4097));
  assert.equal(oversized.status, 413);
  assert.equal(oversized.body.error.code, 'PAYLOAD_TOO_LARGE');
  assert.equal(oversized.headers['cache-control'], 'private, no-store');

  const revealWithBody = await request(app.getHttpServer())
    .post(revealUrl(accountA.id))
    .set('Authorization', `Bearer ${ownerAFresh.token}`)
    .set('Content-Type', 'application/json')
    .send('{"unexpected":true}');
  assert.equal(revealWithBody.status, 400);
  assert.equal(revealWithBody.body.error.code, 'VALIDATION_ERROR');

  const unauthBadPath = await request(app.getHttpServer()).post(revealUrl('%ZZ'));
  assert.equal(unauthBadPath.status, 401);

  const authBadPath = await request(app.getHttpServer())
    .post(revealUrl('%ZZ'))
    .set('Authorization', `Bearer ${ownerAFresh.token}`);
  assert.equal(authBadPath.status, 400);
  assert.equal(authBadPath.body.error.code, 'VALIDATION_ERROR');

  // Two concurrent distinct rotations serialize cleanly (v1 -> v2 -> v3) on a fresh account, never extending v1.
  const accountConcurrent = harness.addAccount(merchantA);
  harness.setHoldLockMs(20);
  const [distinct1, distinct2] = await Promise.all([
    request(app.getHttpServer())
      .post(rotateUrl(accountConcurrent.id))
      .set('Authorization', `Bearer ${ownerAFresh.token}`)
      .set('Idempotency-Key', `distinct-1-${randomUUID()}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ overlap_seconds: 600 })),
    request(app.getHttpServer())
      .post(rotateUrl(accountConcurrent.id))
      .set('Authorization', `Bearer ${ownerAFresh.token}`)
      .set('Idempotency-Key', `distinct-2-${randomUUID()}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ overlap_seconds: 600 })),
  ]);
  harness.setHoldLockMs(0);
  assert.equal(distinct1.status, 200);
  assert.equal(distinct2.status, 200);
  assert.deepEqual(
    [distinct1.body.data.key_version, distinct2.body.data.key_version].sort(),
    [2, 3]
  );
  const finalConcurrent = harness.getState().accounts.get(accountConcurrent.id);
  assert.equal(finalConcurrent?.webhook_secret_version, 3);
  assert.equal(finalConcurrent?.webhook_secret_previous_version, 2);
});
