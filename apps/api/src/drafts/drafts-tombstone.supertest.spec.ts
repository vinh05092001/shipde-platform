import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';

const route = '/api/v1/drafts/support_request';
const marker = `fixture-${randomUUID()}`;
const fields = { subject: 'Đơn chưa giao', description: `Khách hỏi lại ${marker}` };

describe('FEAT-COM-08 discard tombstone (D8)', () => {
  let db: PrismaService;
  let app: INestApplication;
  const merchants: string[] = [];
  const previousUrl = process.env.DATABASE_URL;
  const previousSecret = process.env.AUTH_TOKEN_SECRET;
  const signingKey = randomUUID();

  before(async () => {
    // CI and the isolated ai:check inject a throwaway database. Never fall back to .env.
    const ciUrl =
      process.env.CI === 'true' || process.env.CI === '1'
        ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
        : undefined;
    const url = process.env.DATABASE_URL?.trim() || ciUrl;
    assert.ok(url && URL.canParse(url), 'Inject DATABASE_URL for a dedicated test database');
    // Bind the URL and signing key before the modules that read them are imported.
    process.env.DATABASE_URL = url;
    process.env.AUTH_TOKEN_SECRET = signingKey;
    const { Test } = await import('@nestjs/testing');
    const { APP_CONFIG } = await import('../config.token.js');
    const { PrismaService } = await import('../prisma/prisma.service.js');
    const { RbacService } = await import('../rbac/rbac.service.js');
    const { DraftsModule } = await import('./drafts.module.js');
    const { registerDraftBodyParser } = await import('./drafts-body-parser.js');
    db = new PrismaService({ datasourceUrl: url });
    const module = await Test.createTestingModule({ imports: [DraftsModule] })
      .overrideProvider(APP_CONFIG)
      .useValue({})
      .overrideProvider(PrismaService)
      .useValue(db)
      .compile();
    app = module.createNestApplication();
    registerDraftBodyParser(app);
    await app.init();
    await app.get(RbacService).seedPromise;
  });

  after(async () => {
    try {
      if (merchants.length) {
        const merchant_id = { in: merchants };
        await db.formDraft.deleteMany({ where: { merchant_id } });
        await db.auditLog.deleteMany({ where: { merchant_id } });
        await db.deviceSession.deleteMany({ where: { merchant_id } });
        await db.user.deleteMany({ where: { merchant_id } });
        await db.role.deleteMany({ where: { merchant_id } });
        await db.merchant.deleteMany({ where: { id: merchant_id } });
      }
    } finally {
      await app?.close();
      if (previousUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousUrl;
      if (previousSecret === undefined) delete process.env.AUTH_TOKEN_SECRET;
      else process.env.AUTH_TOKEN_SECRET = previousSecret;
    }
  });

  async function shop() {
    const id = randomUUID();
    await db.merchant.create({ data: { id, name: 'Draft test', code: id } });
    merchants.push(id);
    return id;
  }

  async function signIn(merchantId: string, userId: string, role: RoleEnum) {
    const { signAccessToken } = await import('../auth/token.util.js');
    const sessionId = randomUUID();
    const { token } = signAccessToken(
      { sub: userId, sid: sessionId, mid: merchantId, role, st: 'ACTIVE' },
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
    const server = app.getHttpServer();
    const auth = (req: request.Test) => req.set('Authorization', `Bearer ${token}`);
    return {
      sessionId,
      get: () => auth(request(server).get(route)),
      put: (body: object | string) =>
        auth(request(server).put(route)).set('Content-Type', 'application/json').send(body),
      del: (v?: number) => auth(request(server).delete(v ? `${route}?version=${v}` : route)),
    };
  }

  async function member(merchantId: string, role: RoleEnum = 'OWNER', customRoleId?: string) {
    const id = randomUUID();
    await db.user.create({
      data: {
        id,
        merchant_id: merchantId,
        role,
        status: 'active',
        full_name: 'Draft fixture',
        password_hash: randomUUID(),
        custom_role_id: customRoleId,
      },
    });
    return { id, ...(await signIn(merchantId, id, role)) };
  }

  const stored = (merchant_id: string, user_id: string) =>
    db.formDraft.findUnique({
      where: {
        merchant_id_user_id_form_key: { merchant_id, user_id, form_key: 'support_request' },
      },
    });

  it('AC-COM-08-10 a save that lands after the post-create DELETE never recreates the draft', async () => {
    const merchantId = await shop();
    const user = await member(merchantId);
    // The ticket is created and its draft discarded before the first save (its answer lost) lands.
    await user.del().expect(204);
    const late = await user.put({ version: null, fields }).expect(409);
    assert.equal(late.body.error.code, 'DRAFT_DISCARDED');
    assert.deepEqual(
      [late.body.error.current_version, late.body.error.discarded_version],
      [null, 1]
    );
    // A DELETE tombstone names no create (D8 round 9): no form treats it as its own ticket.
    assert.equal(late.body.error.discarded_by_create, null);
    assert.ok(late.body.meta.correlation_id);
    assert.equal(JSON.stringify(late.body).includes(marker), false);
    // A fresh tab finds nothing to offer.
    await user.get().expect(404);
    const row = await stored(merchantId, user.id);
    assert.deepEqual([row?.fields, row?.expires_at.getTime()], [{}, 0]);
    // A new draft starts only from the tombstone's version, learned after the discard.
    const next = { subject: 'Yêu cầu mới' };
    const fresh = await user.put({ version: 1, fields: next }).expect(200);
    assert.deepEqual([fresh.body.data.version, fresh.body.data.fields], [2, next]);
    assert.deepEqual((await user.get().expect(200)).body.data.fields, next);
  });

  it('AC-COM-08-10 saves sent before a discard are refused; the hold ends with the lifetime', async () => {
    const merchantId = await shop();
    const user = await member(merchantId);
    await user.put({ version: null, fields }).expect(200);
    await user.del(1).expect(204);
    for (const version of [null, 1]) {
      const late = await user.put({ version, fields }).expect(409);
      assert.deepEqual(
        [late.body.error.code, late.body.error.discarded_version],
        ['DRAFT_DISCARDED', 2]
      );
    }
    await user.get().expect(404);
    const held = await stored(merchantId, user.id);
    assert.ok((held?.discarded_until?.getTime() ?? 0) > Date.now() + 6 * 24 * 3600_000);
    await db.formDraft.updateMany({
      where: { merchant_id: merchantId },
      data: { discarded_until: new Date(Date.now() - 1000) },
    });
    const later = await user.put({ version: null, fields: { subject: 'new' } }).expect(200);
    assert.equal(later.body.data.version, 3);
  });
  it('P0 D8 a DELETE retried after its dropped 204 never erases a newer draft', async () => {
    const merchantId = await shop();
    const tabA = await member(merchantId);
    await tabA.put({ version: null, fields }).expect(200);
    await tabA.del(1).expect(204); // the ticket is created; tab A drops this 204
    // The same user signs in again in tab B and starts a new draft from the tombstone.
    const tabB = await signIn(merchantId, tabA.id, 'OWNER');
    await tabB.put({ version: null, fields }).expect(409);
    const next = { subject: 'Yêu cầu mới' };
    await tabB.put({ version: 2, fields: next }).expect(200);
    for (const stale of [1, undefined]) {
      const refused = await tabA.del(stale).expect(409);
      assert.deepEqual(
        [refused.body.error.code, refused.body.error.current_version],
        ['CONFLICT', 3]
      );
      assert.ok(refused.body.meta.correlation_id);
    }
    const row = await stored(merchantId, tabA.id);
    assert.deepEqual([row?.version, row?.fields], [3, next]);
    await tabB.del(3).expect(204);
    await tabB.del(3).expect(204); // a retry of its own success writes nothing
    assert.equal((await stored(merchantId, tabA.id))?.version, 4);
    for (const bad of ['0', '01', 'x', '1&version=2']) {
      const invalid = await tabB.del().query(`version=${bad}`).expect(400);
      assert.equal(invalid.body.error.code, 'VALIDATION_ERROR');
    }
  });
});
