import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { OutboxStatusEnum, RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';

const route = '/api/v1/admin/jobs/outbox-events';
const MARKER = 'SECRET-0912345678-recipient';
const tenants: string[] = [];
const users: string[] = [];
const events: string[] = [];
let app: INestApplication;
let db: PrismaService;

before(async () => {
  // CI copies .env.example without exporting DATABASE_URL; only that runner's own DB is a fallback.
  const ciDatabaseUrl =
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url = process.env.DATABASE_URL?.trim() || ciDatabaseUrl;
  if (!url)
    throw new Error('[FAIL_CLOSED] DATABASE_URL must be injected for admin job Supertests.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication();
  await app.init();
  db = app.get(PrismaService);
});
after(async () => {
  try {
    if (db) {
      await db.outboxEvent.deleteMany({ where: { id: { in: events } } });
      await db.deviceSession.deleteMany({ where: { user_id: { in: users } } });
      await db.user.deleteMany({ where: { id: { in: users } } });
      await db.merchant.deleteMany({ where: { id: { in: tenants } } });
    }
  } finally {
    await app?.close();
  }
});

type Login = { role?: RoleEnum; merchant?: boolean; status?: string; idleDays?: number };
async function login({
  role = 'PLATFORM_ADMIN',
  merchant = false,
  status = 'active',
  idleDays,
}: Login = {}) {
  let merchant_id: string | null = null;
  if (merchant) {
    merchant_id = randomUUID();
    tenants.push(merchant_id);
    await db.merchant.create({ data: { id: merchant_id, name: 'Jobs test', code: merchant_id } });
  }
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status,
      full_name: 'Jobs test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
    },
  });
  users.push(user.id);
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, ...(merchant_id && { mid: merchant_id }), role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      merchant_id,
      user_id: user.id,
      device_id: sid,
      status: 'ACTIVE',
      ...(role === 'PLATFORM_ADMIN' && merchant_id === null
        ? { auth_assurance: 'MFA' as const, mfa_verified_at: new Date() }
        : {}),
      expires_at: new Date(Date.now() + 3600000),
      last_active_at: new Date(Date.now() - (idleDays ?? 0) * 86400000),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return token;
}

// Per-run keys; scheduled in 2000 so they sort ahead of real queue rows.
async function event(
  status: OutboxStatusEnum,
  offsetMs: number,
  correlation_id: string = randomUUID()
) {
  const row = await db.outboxEvent.create({
    data: {
      event_type: 'adm02.test',
      payload: { email: MARKER },
      correlation_id,
      status,
      attempts: status === 'FAILED' ? 3 : 0,
      last_error: status === 'FAILED' ? `provider said ${MARKER}` : null,
      idempotency_key: 'adm02:' + randomUUID(),
      scheduled_at: new Date(Date.UTC(2000, 0, 1) + offsetMs),
    },
  });
  events.push(row.id);
  return row.id;
}

function list(token: string | null, query = '') {
  const req = request(app.getHttpServer()).get(route + query);
  return token ? req.set('Authorization', 'Bearer ' + token) : req;
}

test('AC-ADM-02-01 operator lists dead-letter events oldest first with counts and no payload', async () => {
  const admin = await login();
  const later = await event('FAILED', 2000);
  const phoneCorrelation = await event('FAILED', 1000, '0912345678');
  const pending = await event('PENDING', 0);
  const res = await list(admin, '?page_size=200').set(
    'x-correlation-id',
    'adm02-get-' + randomUUID()
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  assert.match(res.body.meta.correlation_id, /^adm02-get-/);
  assert.equal(res.body.meta.status, 'FAILED');
  assert.ok(res.body.meta.counts.FAILED >= 2 && res.body.meta.counts.PENDING >= 1);
  assert.equal(res.body.meta.total, res.body.meta.counts.FAILED);
  const ids = res.body.data.map((e: { id: string }) => e.id);
  assert.ok(!ids.includes(pending));
  assert.ok(
    ids.indexOf(phoneCorrelation) >= 0 && ids.indexOf(phoneCorrelation) < ids.indexOf(later)
  );
  const mine = res.body.data.find((e: { id: string }) => e.id === phoneCorrelation);
  assert.deepEqual(Object.keys(mine).sort(), [
    'attempts',
    'correlation_id',
    'created_at',
    'event_type',
    'has_error',
    'id',
    'scheduled_at',
    'status',
    'version',
  ]);
  assert.equal(mine.correlation_id, null);
  assert.equal(mine.has_error, true);
  assert.ok(!res.text.includes(MARKER) && !res.text.includes('0912345678'));
  const again = await list(admin, '?status=PENDING&page_size=200');
  assert.equal(again.status, 200);
  assert.ok(again.body.data.some((e: { id: string }) => e.id === pending));
  const stored = await db.outboxEvent.findUniqueOrThrow({ where: { id: later } });
  assert.equal(stored.status, 'FAILED');
  assert.equal(stored.attempts, 3);
});

test('AC-ADM-02-02 missing, expired and idle sessions get canonical 401s without data', async () => {
  const none = await list(null);
  assert.equal(none.status, 401);
  assert.equal(none.body.error.code, 'UNAUTHENTICATED');
  assert.equal(none.body.error.next_action, undefined);
  const idle = await login({ idleDays: 31 });
  const res = await list(idle);
  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.body.data, undefined);
});

test('AC-ADM-02-03 shop users and inactive operators are forbidden before validation', async () => {
  const owner = await login({ role: 'OWNER', merchant: true });
  const suspended = await login({ status: 'suspended' });
  for (const token of [owner, suspended]) {
    const res = await list(token, '?status=PUBLISHED');
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
    assert.equal(res.body.data, undefined);
  }
});

test('AC-ADM-02-04 invalid status or page bounds return 400 naming only fields', async () => {
  const admin = await login();
  const res = await list(admin, '?status=PUBLISHED&page=0&page_size=201');
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  const fields = res.body.error.fields.map((f: { field: string }) => f.field).sort();
  assert.deepEqual(fields, ['page', 'page_size', 'status']);
  assert.ok(!res.text.includes('PUBLISHED'));
  const ok = await list(admin, '?status=FAILED&page=1&page_size=1');
  assert.equal(ok.status, 200);
});
