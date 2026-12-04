import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

test('FEAT-SUP-01 A3 shop reopen over HTTP', async (t) => {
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
    await db.merchant.create({
      data: { id: merchantId, name: 'Reopen fixture', code: merchantId },
    });
    merchants.push(merchantId);
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        role: 'OPS_CSKH',
        status: 'active',
        full_name: 'Reopen fixture',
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
    const ticket = (resolved_at: Date | null = new Date(Date.now() - 86_400_000)) =>
      db.supportRequest.create({
        data: {
          merchant_id: merchantId,
          creator_id: userId,
          subject: 'Fixture ticket',
          description: 'Synthetic support ticket',
          status: 'RESOLVED',
          resolved_at,
        },
      });
    // Built only when awaited, so each call sends exactly one request.
    const patch = (id: string, body: unknown) =>
      request(app.getHttpServer())
        .patch(`/api/v1/support/requests/${id}/status`)
        .set('Authorization', `Bearer ${token}`)
        .set('Content-Type', 'application/json')
        .send(typeof body === 'string' ? body : JSON.stringify(body));
    return { merchantId, userId, sessionId, ticket, patch };
  }
  const envelope = (res: request.Response, status: number, code: string) => {
    assert.equal(res.status, status);
    assert.equal(res.body.error.code, code);
    assert.ok(res.body.meta.correlation_id);
    assert.equal(res.headers['cache-control'], 'private, no-store');
  };
  const reason = 'Lỗi vẫn còn sau khi giao lại';

  await t.test(
    'ST-SUP-01/AC-SUP-10: a reopen persists once, joins the thread and is audited',
    async () => {
      const a = await shop();
      const ticket = await a.ticket();
      const body = { status: 'OPEN', version: 1, reason };
      const [first, retry] = await Promise.all([
        a.patch(ticket.id, body),
        a.patch(ticket.id, body),
      ]);
      assert.deepEqual([first.status, retry.status], [200, 200]);
      assert.deepEqual(retry.body.data, first.body.data);
      const row = await db.supportRequest.findUniqueOrThrow({ where: { id: ticket.id } });
      assert.deepEqual([row.status, row.version, row.resolved_at], ['OPEN', 2, null]);
      const replies = await db.supportReply.findMany({ where: { request_id: ticket.id } });
      assert.deepEqual(
        replies.map((r) => [r.id, r.message]),
        [[first.body.data.reply_id, reason]]
      );
      const audits = await db.auditLog.findMany({
        where: { merchant_id: a.merchantId, action: 'SUPPORT_STATUS_TRANSITION' },
      });
      assert.equal(audits.length, 1);
      assert.ok(!JSON.stringify(audits).includes(reason));
      envelope(await a.patch(ticket.id, { ...body, reason: 'Khác' }), 409, 'IDEMPOTENCY_CONFLICT');
      envelope(await a.patch(ticket.id, { ...body, version: 2 }), 400, 'INVALID_STATUS_TRANSITION');
    }
  );

  await t.test('AC-SUP-04/G03: stale version and an expired window write nothing', async () => {
    const a = await shop();
    const ticket = await a.ticket();
    envelope(
      await a.patch(ticket.id, { status: 'OPEN', version: 7, reason }),
      409,
      'CONCURRENT_MODIFICATION'
    );
    const old = await a.ticket(new Date(Date.now() - 15 * 86_400_000));
    envelope(
      await a.patch(old.id, { status: 'OPEN', version: 1, reason }),
      409,
      'SUPPORT_REOPEN_WINDOW_EXPIRED'
    );
    assert.equal(await db.supportReply.count({ where: { merchant_id: a.merchantId } }), 0);
  });

  await t.test(
    'AC-SUP-05/06: another shop, bad bodies, no capability and ended sessions',
    async () => {
      const a = await shop();
      const b = await shop();
      const ticket = await a.ticket();
      const body = { status: 'OPEN', version: 1, reason };
      envelope(await b.patch(ticket.id, body), 404, 'RESOURCE_NOT_FOUND');
      envelope(await a.patch(ticket.id, '{"status":'), 400, 'VALIDATION_ERROR');
      envelope(
        await a.patch(ticket.id, { ...body, reason: 'x'.repeat(70 * 1024) }),
        413,
        'PAYLOAD_TOO_LARGE'
      );
      const empty = await db.role.create({
        data: { merchant_id: a.merchantId, name: 'No support', name_lower: 'no support' },
      });
      await db.user.update({ where: { id: a.userId }, data: { custom_role_id: empty.id } });
      envelope(await a.patch(ticket.id, body), 403, 'FORBIDDEN_PERMISSION_REQUIRED');
      await db.deviceSession.update({
        where: { id: a.sessionId },
        data: { is_revoked: true, status: 'REVOKED' },
      });
      const ended = await a.patch(ticket.id, body);
      assert.equal(ended.status, 401);
      assert.equal(ended.body.error.next_action, 'LOGIN');
      const row = await db.supportRequest.findUniqueOrThrow({ where: { id: ticket.id } });
      assert.deepEqual([row.status, row.version], ['RESOLVED', 1]);
    }
  );
});
