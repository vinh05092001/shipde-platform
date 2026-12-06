import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';
import type { INestApplication } from '@nestjs/common';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';

const route = '/api/v1/drafts/support_request';
const marker = `fixture-${randomUUID()}`;
const fields = { subject: 'Đơn chưa giao', description: `Khách hỏi lại ${marker}` };

describe('FEAT-COM-08 draft recovery', () => {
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
      raw: (type: string) => auth(request(server).put(route)).set('Content-Type', type),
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

  it('AC-COM-08-01 input saved before the session expires is recovered after signing in again', async () => {
    const merchantId = await shop();
    const user = await member(merchantId);
    const first = await user.put({ version: null, fields }).expect(200);
    assert.equal(first.body.data.version, 1);
    assert.ok(first.body.meta.correlation_id);
    await user.put({ version: 1, fields }).expect(200);
    await db.deviceSession.update({
      where: { id: user.sessionId },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    await user.get().expect(401);
    const again = await signIn(merchantId, user.id, 'OWNER');
    const { data } = (await again.get().expect(200)).body;
    assert.deepEqual([data.form_key, data.version, data.fields], ['support_request', 2, fields]);
    assert.ok(Date.parse(data.expires_at) > Date.now() + 6 * 24 * 3600_000);
  });

  it('AC-COM-08-02 a request without a live session is refused and changes nothing', async () => {
    const merchantId = await shop();
    const user = await member(merchantId);
    await user.put({ version: null, fields }).expect(200);
    const anonymous = await request(app.getHttpServer()).put(route).send({ fields }).expect(401);
    assert.ok(anonymous.body.error.code);
    assert.ok(anonymous.body.meta.correlation_id);
    await db.deviceSession.update({
      where: { id: user.sessionId },
      data: { is_revoked: true, status: 'REVOKED' },
    });
    await user.put({ version: 1, fields: { subject: 'changed' } }).expect(401);
    await user.del().expect(401);
    const row = await stored(merchantId, user.id);
    assert.deepEqual([row?.version, row?.fields], [1, fields]);
  });

  it('AC-COM-08-03 another user or shop cannot read or replace the draft', async () => {
    const merchantId = await shop();
    const owner = await member(merchantId);
    await owner.put({ version: null, fields }).expect(200);
    const colleague = await member(merchantId, 'OPS_CSKH');
    const outsider = await member(await shop());
    for (const reader of [colleague, outsider]) {
      const denied = await reader.get().expect(404);
      assert.equal(denied.body.error.code, 'RESOURCE_NOT_FOUND');
      assert.ok(denied.body.meta.correlation_id);
      assert.equal(JSON.stringify(denied.body).includes(marker), false);
    }
    await colleague.put({ version: null, fields: { subject: 'own' } }).expect(200);
    await outsider.del().expect(204);
    const row = await stored(merchantId, owner.id);
    assert.deepEqual([row?.version, row?.fields], [1, fields]);
  });

  it('AC-COM-08-04 a user without the form capability cannot save, read or discard', async () => {
    const merchantId = await shop();
    const role = await db.role.create({
      data: { merchant_id: merchantId, name: 'No support', name_lower: 'no support' },
    });
    const user = await member(merchantId, 'OWNER', role.id);
    for (const call of [() => user.put({ version: null, fields }), user.get, user.del]) {
      const denied = await call().expect(403);
      assert.equal(denied.body.error.code, 'FORBIDDEN_PERMISSION_REQUIRED');
      assert.ok(denied.body.meta.correlation_id);
    }
    assert.equal(await db.formDraft.count({ where: { merchant_id: merchantId } }), 0);
  });

  it('AC-COM-08-05 a null, malformed, versionless or oversized body is a canonical VALIDATION_ERROR', async () => {
    const merchantId = await shop();
    const user = await member(merchantId);
    for (const [body, field] of [
      ['null', 'body'],
      ['{"fields":', 'body'],
      [{ fields }, 'version'],
    ] as const) {
      const bad = await user.put(body).expect(400);
      assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
      assert.deepEqual(
        bad.body.error.fields.map((f: { field: string }) => f.field),
        [field]
      );
      assert.ok(bad.body.meta.correlation_id);
    }
    const form = `subject=${'x'.repeat(70 * 1024)}`;
    const large = await user.raw('application/x-www-form-urlencoded').send(form).expect(413);
    assert.equal(large.body.error.code, 'VALIDATION_ERROR');
    assert.ok(large.body.meta.correlation_id);
    assert.equal(await stored(merchantId, user.id), null);
    const zipped = gzipSync(JSON.stringify({ version: null, fields }));
    const saved = await user
      .raw('application/json')
      .set('Content-Encoding', 'gzip')
      .serialize((raw: Buffer) => raw as never) // send the bytes, not a JSON-encoded Buffer
      .send(zipped)
      .expect(200);
    assert.deepEqual(saved.body.data.fields, fields);
  });

  it('AC-COM-08-06 a save based on an older version is refused with the current version', async () => {
    const merchantId = await shop();
    const user = await member(merchantId);
    await user.put({ version: null, fields }).expect(200);
    const fresh = await user.put({ version: null, fields: { subject: 'tab 2' } }).expect(409);
    assert.deepEqual([fresh.body.error.code, fresh.body.error.current_version], ['CONFLICT', 1]);
    assert.ok(fresh.body.meta.correlation_id);
    await user.put({ version: 1, fields: { subject: 'tab 1' } }).expect(200);
    const stale = await user.put({ version: 1, fields }).expect(409);
    assert.equal(stale.body.error.current_version, 2);
    // Another tab discards and starts over from the tombstone's version (D8): versions continue.
    await user.del(2).expect(204);
    const held = (await user.put({ version: null, fields }).expect(409)).body.error;
    assert.deepEqual([held.code, held.discarded_version], ['DRAFT_DISCARDED', 3]);
    await user.put({ version: 3, fields: { subject: 'tab 2' } }).expect(200);
    for (const version of [1, 2, 3]) {
      const late = await user.put({ version, fields }).expect(409);
      assert.equal(late.body.error.current_version, 4);
    }
    const row = await stored(merchantId, user.id);
    assert.deepEqual([row?.version, row?.fields], [4, { subject: 'tab 2' }]);
  });

  it('AC-COM-08-07 an expired draft is not recovered and a new save continues the version', async () => {
    const merchantId = await shop();
    const user = await member(merchantId);
    await user.put({ version: null, fields }).expect(200);
    await user.put({ version: 1, fields }).expect(200);
    await db.formDraft.updateMany({
      where: { merchant_id: merchantId },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    await user.get().expect(404);
    await user.put({ version: 2, fields }).expect(409);
    const restarted = await user.put({ version: null, fields: { subject: 'new' } }).expect(200);
    assert.deepEqual(restarted.body.data.fields, { subject: 'new' });
    assert.equal(restarted.body.data.version, 3);
  });

  it('AC-COM-08-08 discard clears the draft, repeats safely and audits no values', async () => {
    const merchantId = await shop();
    const user = await member(merchantId);
    await user.put({ version: null, fields }).expect(200);
    await user.put({ version: 1, fields }).expect(200);
    await user.del(2).expect(204);
    await user.get().expect(404);
    await user.del().expect(204);
    const tombstone = await stored(merchantId, user.id);
    // Ended at the epoch, so an instance whose clock runs behind still treats it as discarded.
    assert.deepEqual([tombstone?.fields, tombstone?.expires_at.getTime()], [{}, 0]);
    const audits = await db.auditLog.findMany({
      where: { merchant_id: merchantId, entity_type: 'FormDraft' },
      orderBy: { created_at: 'asc' },
    });
    assert.deepEqual(
      audits.map((a) => [
        a.action,
        a.user_id,
        a.entity_id,
        (a.new_value as { version: number }).version,
      ]),
      [
        ['FORM_DRAFT_STARTED', user.id, 'support_request', 1],
        ['FORM_DRAFT_DISCARDED', user.id, 'support_request', 2],
      ]
    );
    assert.equal(JSON.stringify(audits).includes(marker), false);
  });
});
