import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Prisma, RoleEnum } from '@prisma/client';
import { NOTIFICATION_EVENT, QUEUE_SMOKE_EVENT_TYPE } from '@shipde/contracts';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';

const base = '/api/v1/admin/jobs/outbox-events/';
const MARKER = 'SECRET-0912345678-recipient';
const tenants: string[] = [];
const users: string[] = [];
const events: string[] = [];
let app: NestExpressApplication;
let db: PrismaService;

before(async () => {
  // CI copies .env.example without exporting DATABASE_URL; only that runner's own DB is a fallback.
  const ciDatabaseUrl =
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url = process.env.DATABASE_URL?.trim() || ciDatabaseUrl;
  const parsed = url ? URL.parse(url) : null;
  const usable =
    parsed !== null &&
    /^postgres(?:ql)?:$/.test(parsed.protocol) &&
    parsed.hostname !== '' &&
    parsed.pathname.length > 1;
  if (!url || !usable)
    throw new Error('[FAIL_CLOSED] DATABASE_URL must be injected for outbox command Supertests.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { applyBodyParsers } = await import('../body-parsers.js');
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped readers run before Nest's global JSON parser.
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
});
after(async () => {
  try {
    if (db) {
      await db.auditLog.deleteMany({
        where: { merchant_id: null, entity_type: 'OutboxEvent', entity_id: { in: events } },
      });
      await db.outboxEvent.deleteMany({ where: { id: { in: events } } });
      await db.deviceSession.deleteMany({ where: { user_id: { in: users } } });
      await db.user.deleteMany({ where: { id: { in: users } } });
      await db.merchant.deleteMany({ where: { id: { in: tenants } } });
    }
  } finally {
    await app?.close();
  }
});

async function login(role: RoleEnum = 'PLATFORM_ADMIN', merchant = false) {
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
      status: 'active',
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
      last_active_at: new Date(),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return { token, userId: user.id };
}

/** A per-run dead letter with three exhausted attempts. */
async function deadLetter(event_type: string = QUEUE_SMOKE_EVENT_TYPE) {
  const row = await db.outboxEvent.create({
    data: {
      event_type,
      payload: { email: MARKER },
      correlation_id: randomUUID(),
      status: 'FAILED',
      attempts: 3,
      last_error: `provider said ${MARKER}`,
      idempotency_key: 'adm02a2:' + randomUUID(),
      scheduled_at: new Date(Date.UTC(2000, 0, 1)),
    },
  });
  events.push(row.id);
  return row.id;
}

function command(
  token: string | null,
  id: string,
  kind: 'requeue' | 'discard',
  body: string | null = '{"expected_version":0}',
  type = 'application/json'
) {
  let req = request(app.getHttpServer()).post(base + id + '/' + kind);
  if (token) req = req.set('Authorization', 'Bearer ' + token);
  return body === null ? req : req.set('Content-Type', type).send(body);
}

function audits(id: string) {
  return db.auditLog.findMany({ where: { entity_type: 'OutboxEvent', entity_id: id } });
}

/** Any dispatcher or worker write: a plain Prisma update, so only the trigger moves the version. */
async function touch(id: string, data: Prisma.OutboxEventUpdateInput) {
  const row = await db.outboxEvent.update({ where: { id }, data, select: { version: true } });
  return row.version;
}

const at = (version: bigint | number) => `{"expected_version":${version}}`;

test('AC-ADM-02-07 operator requeues a dead letter once; the stale repeat gets 409', async () => {
  const admin = await login();
  const id = await deadLetter();
  const correlation = randomUUID();
  const res = await command(admin.token, id, 'requeue').set('x-correlation-id', correlation);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  assert.equal(Object.keys(res.body.data).sort().join(), 'attempts,id,scheduled_at,status,version');
  // D8: a requeue starts a new round; the trigger bumped the version from 0 to 1.
  const { status, attempts, version } = res.body.data;
  assert.deepEqual([status, attempts, version], ['PENDING', 0, 1]);
  assert.equal(res.body.meta.correlation_id, correlation);
  assert.ok(!res.text.includes(MARKER));
  const stored = await db.outboxEvent.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([stored.status, stored.attempts, stored.version], ['PENDING', 0, 1n]);
  assert.ok(stored.scheduled_at.getTime() > Date.UTC(2020, 0, 1));
  const [audit, ...extra] = await audits(id);
  assert.equal(extra.length, 0);
  assert.deepEqual(
    [audit.action, audit.merchant_id, audit.user_id],
    ['OUTBOX_EVENT_REQUEUED', null, admin.userId]
  );
  assert.deepEqual(audit.old_value, { status: 'FAILED', attempts: 3, version: 0 });
  assert.deepEqual(audit.new_value, { status: 'PENDING', attempts: 0, version: 1 });
  assert.equal(audit.reason, 'correlation_id:' + correlation);
  assert.ok(!JSON.stringify(audit).includes(MARKER));
  const repeat = await command(admin.token, id, 'requeue');
  assert.equal(repeat.status, 409);
  assert.equal(repeat.body.error.code, 'STALE_OUTBOX_EVENT');
  assert.equal((await audits(id)).length, 1);
  // D8 r1: the dispatcher claims the event and the new smoke job fails its three BullMQ attempts;
  // the worker writes attemptsMade (smoke.worker.ts handleJobFailure). FAILED/3 again, version 5.
  await touch(id, { status: 'PROCESSING' });
  for (const made of [1, 2]) await touch(id, { attempts: made });
  const old = new Date(Date.UTC(2000, 0, 1));
  assert.equal(await touch(id, { status: 'FAILED', attempts: 3, scheduled_at: old }), 5n);
  for (const replay of [0, 1]) {
    const { status, body } = await command(admin.token, id, 'requeue', at(replay));
    assert.deepEqual([status, body.error.code], [409, 'STALE_OUTBOX_EVENT']);
  }
  assert.equal((await audits(id)).length, 1);
  // The list shows the current version; that command applies once.
  const listed = await request(app.getHttpServer())
    .get('/api/v1/admin/jobs/outbox-events?status=FAILED&page_size=200')
    .set('Authorization', 'Bearer ' + admin.token);
  const item = listed.body.data.find((e: { id: string }) => e.id === id);
  assert.deepEqual([item.attempts, item.version], [3, 5]);
  const again = await command(admin.token, id, 'discard', at(5));
  assert.equal(again.status, 200);
  assert.deepEqual([again.body.data.attempts, again.body.data.version], [3, 6]);
  assert.equal((await audits(id)).length, 2);
  assert.equal((await command(admin.token, id, 'discard', at(5))).status, 409);
  assert.equal((await audits(id)).length, 2);
});

test('AC-ADM-02-07 D8 r2: mixed enqueue and worker failures never bring back an old version', async () => {
  const admin = await login();
  const id = await deadLetter();
  assert.equal((await command(admin.token, id, 'requeue')).status, 200);
  // Two failed enqueues (claim, then PENDING with attempts 1 and 2), an enqueue that succeeds, and
  // a worker failure that overwrites attempts with 1: the count drops, the version only grows.
  const seen = [1n];
  for (const attempts of [1, 2]) {
    seen.push(await touch(id, { status: 'PROCESSING' }));
    seen.push(await touch(id, { status: 'PENDING', attempts }));
  }
  seen.push(await touch(id, { status: 'PROCESSING' }));
  seen.push(await touch(id, { attempts: 1 }));
  seen.push(await touch(id, { attempts: 2 }));
  const last = await touch(id, { status: 'FAILED', attempts: 3 });
  assert.ok([...seen, last].every((v, i, all) => i === 0 || v === all[i - 1] + 1n));
  // An update that sets the version itself is overridden by the trigger.
  assert.equal(await touch(id, { version: 0n }), last + 1n);
  for (const replay of [0n, ...seen, last]) {
    const { status, body } = await command(admin.token, id, 'requeue', at(replay));
    assert.deepEqual([status, body.error.code], [409, 'STALE_OUTBOX_EVENT'], String(replay));
  }
  assert.equal((await audits(id)).length, 1);
  const stored = await db.outboxEvent.findUniqueOrThrow({ where: { id } });
  assert.deepEqual([stored.status, stored.attempts], ['FAILED', 3]);
});

test('AC-ADM-02-09 discard any dead letter; notification events are not requeueable', async () => {
  const admin = await login();
  const notification = await deadLetter(NOTIFICATION_EVENT);
  const refused = await command(admin.token, notification, 'requeue');
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'OUTBOX_EVENT_NOT_REQUEUEABLE');
  const stale = await command(admin.token, notification, 'discard', '{"expected_version":1}');
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'STALE_OUTBOX_EVENT');
  assert.equal((await audits(notification)).length, 0);
  // A client correlation that is not a UUID (a phone number) never reaches the audit row.
  const res = await command(admin.token, notification, 'discard').set(
    'x-correlation-id',
    '0912345678'
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, 'DISCARDED');
  const stored = await db.outboxEvent.findUniqueOrThrow({ where: { id: notification } });
  assert.equal(stored.status, 'DISCARDED');
  const [audit] = await audits(notification);
  assert.equal(audit.action, 'OUTBOX_EVENT_DISCARDED');
  assert.equal(audit.reason, null);
  assert.ok(!JSON.stringify(audit).includes('0912345678'));
  for (const id of [randomUUID(), 'not-a-uuid', '%FF']) {
    const missing = await command(admin.token, id, 'discard');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, 'RESOURCE_NOT_FOUND');
    assert.equal(typeof missing.body.meta.correlation_id, 'string');
  }
});

test('AC-ADM-02-10 401 and 403 come before validation; bodies are strict after it', async () => {
  const id = await deadLetter();
  const none = await command(null, id, 'requeue', 'nonsense');
  assert.equal(none.status, 401);
  const owner = await login('OWNER', true);
  for (const target of [id, '%FF']) {
    const res = await command(owner.token, target, 'discard', '{"expected_version":0.0}');
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  }
  const admin = await login();
  const bad: [string | null, string?][] = [
    [null],
    ['{"expected_version":0.0}'],
    ['{"expected_version":0e0}'],
    ['{"expected_version":1,"expected_version":0}'],
    ['{"expected_version":0,"note":"' + MARKER + '"}'],
    ['{"expected_version":"0"}'],
    ['{"expected_attempts":0}'],
    ['{"expected_version":0}', 'text/plain'],
  ];
  for (const [body, type] of bad) {
    const res = await command(admin.token, id, 'requeue', body, type);
    assert.equal(res.status, 400, String(body));
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(
      res.body.error.fields.map((f: { field: string }) => f.field),
      ['expected_version']
    );
    assert.ok(!res.text.includes(MARKER));
  }
  const big = await command(admin.token, id, 'requeue', '{"x":"' + 'a'.repeat(2048) + '"}');
  assert.equal(big.status, 413);
  assert.equal(big.body.error.code, 'PAYLOAD_TOO_LARGE');
  const stored = await db.outboxEvent.findUniqueOrThrow({ where: { id } });
  assert.equal(stored.status, 'FAILED');
  assert.equal((await audits(id)).length, 0);
});
