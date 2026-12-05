import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

test('FEAT-SUP-01 A2 shop replies over HTTP', async (t) => {
  // Use the injected database. GitHub Actions copies .env.example without exporting it; only
  // there is its throwaway runner database the fallback. Anywhere else, fail fast.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url && URL.canParse(url), 'Inject DATABASE_URL for a dedicated test database');
  const inherited = { url: process.env.DATABASE_URL, key: process.env.AUTH_TOKEN_SECRET };
  const signingKey = randomUUID();
  process.env.DATABASE_URL = url;
  process.env.AUTH_TOKEN_SECRET = signingKey;
  t.after(() => {
    for (const [name, value] of [
      ['DATABASE_URL', inherited.url],
      ['AUTH_TOKEN_SECRET', inherited.key],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const { Test } = await import('@nestjs/testing');
  const { APP_CONFIG } = await import('../config.token');
  const { signAccessToken } = await import('../auth/token.util');
  const { CorrelationMiddleware } = await import('../correlation/correlation.middleware');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { SupportModule } = await import('./support.module');
  const { applyBodyParsers } = await import('../body-parsers');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [SupportModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  const correlation = new CorrelationMiddleware();
  app.use(correlation.use.bind(correlation));
  await app.init();
  await app.get(RbacService).seedPromise;
  const merchants: string[] = [];
  t.after(async () => {
    try {
      const merchant_id = { in: merchants };
      await db.supportRequest.deleteMany({ where: { merchant_id } });
      await db.user.deleteMany({ where: { merchant_id } });
      await db.role.deleteMany({ where: { merchant_id } });
      await db.merchant.deleteMany({ where: { id: merchant_id } });
    } finally {
      await app.close();
    }
  });

  async function shop() {
    const merchantId = randomUUID();
    const userId = randomUUID();
    const sessionId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'Reply fixture', code: merchantId } });
    merchants.push(merchantId);
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        role: 'OPS_CSKH',
        status: 'active',
        full_name: 'Reply fixture',
        password_hash: randomUUID(),
      },
    });
    const { token } = signAccessToken(
      { sub: userId, sid: sessionId, mid: merchantId, role: 'OPS_CSKH', st: 'ACTIVE' },
      signingKey,
      300
    );
    await db.deviceSession.create({
      data: {
        id: sessionId,
        merchant_id: merchantId,
        user_id: userId,
        device_id: randomUUID(),
        status: 'ACTIVE',
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        expires_at: new Date(Date.now() + 300_000),
      },
    });
    const ticket = (status: 'OPEN' | 'WAITING_FOR_SHOP' | 'RESOLVED' = 'OPEN') =>
      db.supportRequest.create({
        data: {
          merchant_id: merchantId,
          creator_id: userId,
          subject: 'Fixture ticket',
          description: 'Synthetic support ticket',
          status,
        },
      });
    const path = (id: string) => `/api/v1/support/requests/${id}/replies`;
    // Built only when awaited, so each call sends exactly one request.
    const post = (id: string, body: unknown, key: string, type = 'application/json') =>
      request(app.getHttpServer())
        .post(path(id))
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', key)
        .set('Content-Type', type)
        .send(typeof body === 'string' ? body : JSON.stringify(body));
    const get = (id: string, query = '') =>
      request(app.getHttpServer())
        .get(path(id) + query)
        .set('Authorization', `Bearer ${token}`);
    return { merchantId, userId, sessionId, ticket, post, get };
  }
  const envelope = (res: request.Response, status: number, code: string) => {
    assert.equal(res.status, status);
    assert.equal(res.body.error.code, code);
    assert.ok(res.body.meta.correlation_id);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
  };

  await t.test(
    'AC-SUP-03/10: a reply persists once per key and is read back in order',
    async () => {
      const a = await shop();
      const ticket = await a.ticket();
      const key = `reply-${randomUUID()}`;
      const [first, retry] = await Promise.all([
        a.post(ticket.id, { message: 'Đơn chưa giao' }, key),
        a.post(ticket.id, { message: 'Đơn chưa giao' }, key),
      ]);
      assert.deepEqual([first.status, retry.status], [201, 201]);
      assert.equal(retry.body.data.id, first.body.data.id);
      assert.equal(first.headers['cache-control'], 'private, no-store');
      envelope(await a.post(ticket.id, { message: 'Khác' }, key), 409, 'IDEMPOTENCY_CONFLICT');
      const thread = await a.get(ticket.id).expect(200);
      assert.deepEqual(
        thread.body.data.map((r: { id: string }) => r.id),
        [first.body.data.id]
      );
      assert.deepEqual(
        [thread.body.meta.limit, thread.body.meta.offset, thread.headers.etag],
        [50, 0, undefined]
      );
      const row = await db.supportRequest.findUniqueOrThrow({ where: { id: ticket.id } });
      assert.deepEqual([row.status, row.version], ['OPEN', 2]);
      const audits = await db.auditLog.findMany({
        where: { merchant_id: a.merchantId, action: 'SUPPORT_REPLY_ADD' },
      });
      assert.equal(audits.length, 1);
      assert.ok(!JSON.stringify(audits).includes('Đơn chưa giao'));
    }
  );

  await t.test('ST-SUP-01: WAITING_FOR_SHOP returns to IN_PROGRESS; RESOLVED refuses', async () => {
    const a = await shop();
    const waiting = await a.ticket('WAITING_FOR_SHOP');
    await a.post(waiting.id, { message: 'Đã bổ sung' }, `reply-${randomUUID()}`).expect(201);
    const row = await db.supportRequest.findUniqueOrThrow({ where: { id: waiting.id } });
    assert.equal(row.status, 'IN_PROGRESS');
    const resolved = await a.ticket('RESOLVED');
    const refused = await a.post(resolved.id, { message: 'Còn lỗi' }, `reply-${randomUUID()}`);
    envelope(refused, 409, 'SUPPORT_REQUEST_RESOLVED');
  });

  await t.test('AC-SUP-05: another shop cannot reply to or read the thread', async () => {
    const a = await shop();
    const b = await shop();
    const ticket = await a.ticket();
    const key = `reply-${randomUUID()}`;
    envelope(await b.post(ticket.id, { message: 'Xâm nhập' }, key), 404, 'RESOURCE_NOT_FOUND');
    envelope(await b.get(ticket.id), 404, 'RESOURCE_NOT_FOUND');
    assert.equal(await db.supportReply.count({ where: { request_id: ticket.id } }), 0);
    const denials = await db.auditLog.count({
      where: { merchant_id: b.merchantId, entity_id: ticket.id },
    });
    assert.equal(denials, 2);
  });

  await t.test('AC-SUP-02/06: bad input, missing capability and ended sessions', async () => {
    const a = await shop();
    const ticket = await a.ticket();
    envelope(
      await a.post(ticket.id, '{"message":', `reply-${randomUUID()}`),
      400,
      'VALIDATION_ERROR'
    );
    const huge = { message: 'x'.repeat(70 * 1024) };
    envelope(await a.post(ticket.id, huge, `reply-${randomUUID()}`), 413, 'PAYLOAD_TOO_LARGE');
    const extra = { message: 'Có tệp', attachment_ids: [] };
    envelope(await a.post(ticket.id, extra, `reply-${randomUUID()}`), 400, 'VALIDATION_ERROR');
    envelope(await a.get(ticket.id, '?page=2'), 400, 'VALIDATION_ERROR');
    const empty = await db.role.create({
      data: { merchant_id: a.merchantId, name: 'No support', name_lower: 'no support' },
    });
    await db.user.update({ where: { id: a.userId }, data: { custom_role_id: empty.id } });
    const forbidden = await a.post(ticket.id, { message: 'Xin' }, `reply-${randomUUID()}`);
    envelope(forbidden, 403, 'FORBIDDEN_PERMISSION_REQUIRED');
    envelope(await a.get(ticket.id), 403, 'FORBIDDEN_PERMISSION_REQUIRED');
    await db.deviceSession.update({
      where: { id: a.sessionId },
      data: { is_revoked: true, status: 'REVOKED' },
    });
    const ended = await a.get(ticket.id);
    assert.equal(ended.status, 401);
    assert.equal(ended.body.error.next_action, 'LOGIN');
    assert.equal(await db.supportReply.count({ where: { request_id: ticket.id } }), 0);
  });
});
