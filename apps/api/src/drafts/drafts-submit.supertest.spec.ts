import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';

// FEAT-COM-08 review round 7 (D8): POST /support/requests discards the form's draft in the
// transaction that creates the ticket. The client sends no DELETE afterwards.
const drafts = '/api/v1/drafts/support_request';
const tickets = '/api/v1/support/requests';
const ticket = { subject: 'Không in được nhãn', description: 'Máy in báo lỗi khi in nhãn GHN.' };
const text = { subject: ticket.subject, description: ticket.description };

describe('FEAT-COM-08 create discards its draft (D8)', () => {
  let db: PrismaService;
  let app: INestApplication;
  const merchants: string[] = [];
  const previousUrl = process.env.DATABASE_URL;
  const previousSecret = process.env.AUTH_TOKEN_SECRET;
  const signingKey = randomUUID();

  before(async () => {
    // CI and the isolated ai:check inject a throwaway database. Never fall back to .env.
    const ciUrl =
      process.env.CI === 'true' || process.env.CI === '1' || process.env.GITHUB_ACTIONS === 'true'
        ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
        : undefined;
    const url = process.env.DATABASE_URL?.trim() || ciUrl;
    assert.ok(url && URL.canParse(url), 'Inject DATABASE_URL for a dedicated test database');
    process.env.DATABASE_URL = url;
    process.env.AUTH_TOKEN_SECRET = signingKey;
    const { Test } = await import('@nestjs/testing');
    const { APP_CONFIG } = await import('../config.token.js');
    const { PrismaService } = await import('../prisma/prisma.service.js');
    const { RbacService } = await import('../rbac/rbac.service.js');
    const { DraftsModule } = await import('./drafts.module.js');
    const { SupportModule } = await import('../support/support.module.js');
    const { registerDraftBodyParser } = await import('./drafts-body-parser.js');
    db = new PrismaService({ datasourceUrl: url });
    const module = await Test.createTestingModule({ imports: [DraftsModule, SupportModule] })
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
        await db.supportRequest.deleteMany({ where: { merchant_id } });
        await db.auditLog.deleteMany({ where: { merchant_id } });
        await db.deviceSession.deleteMany({ where: { merchant_id } });
        await db.user.deleteMany({ where: { merchant_id } });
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

  /** One shop owner; each call to `tab()` is another signed-in tab with its own writer id. */
  async function owner() {
    const merchantId = randomUUID();
    const userId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'Draft submit', code: merchantId } });
    merchants.push(merchantId);
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        role: 'OWNER',
        status: 'active',
        full_name: 'Draft fixture',
        password_hash: randomUUID(),
      },
    });
    const { signAccessToken } = await import('../auth/token.util.js');
    const tab = async () => {
      const sessionId = randomUUID();
      const { token } = signAccessToken(
        { sub: userId, sid: sessionId, mid: merchantId, role: 'OWNER', st: 'ACTIVE' },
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
      const writer = randomUUID();
      const auth = (req: request.Test) => req.set('Authorization', `Bearer ${token}`);
      return {
        writer,
        get: () => auth(request(server).get(drafts)),
        put: (version: number | null, fields: object) =>
          auth(request(server).put(drafts))
            .set('Content-Type', 'application/json')
            .send({ version, fields, writer }),
        create: (draft_version: number | null, key = randomUUID(), draft_create_id?: string) =>
          auth(request(server).post(tickets))
            .set('Idempotency-Key', key)
            .send({ ...ticket, draft_version, draft_writer: writer, draft_create_id }),
      };
    };
    const stored = () =>
      db.formDraft.findUnique({
        where: {
          merchant_id_user_id_form_key: {
            merchant_id: merchantId,
            user_id: userId,
            form_key: 'support_request',
          },
        },
      });
    return { tab, stored };
  }

  it('P0 a newer draft with the same text from another tab survives the create', async () => {
    const shop = await owner();
    const tabA = await shop.tab();
    await tabA.put(null, text).expect(200);
    const tabB = await shop.tab();
    await tabB.put(1, text).expect(200); // the same text, newer version, another writer
    await tabA.create(1).expect(201);
    const kept = await tabB.get().expect(200);
    assert.deepEqual([kept.body.data.version, kept.body.data.fields], [2, text]);
  });

  it('P1 a save of the form that commits before the create is discarded with it', async () => {
    const shop = await owner();
    const tab = await shop.tab();
    await tab.put(null, { subject: 'Bản đầu' }).expect(200);
    await tab.put(1, { subject: 'A' }).expect(200); // its answer is lost: the form still knows 1
    await tab.create(1).expect(201);
    await tab.get().expect(404);
    const row = await shop.stored();
    assert.deepEqual([row?.version, row?.fields, row?.writer], [3, {}, null]);
  });

  it('P1 a save of the form that lands after the create is refused, never offered again', async () => {
    const shop = await owner();
    const tab = await shop.tab();
    await tab.put(null, { subject: 'Bản đầu' }).expect(200);
    // Round 9 (D8): the tombstone names the create that wrote it, so only that form ends its text.
    const createId = randomUUID();
    await tab.create(1, randomUUID(), createId).expect(201);
    for (const version of [1, null]) {
      const late = await tab.put(version, { subject: 'A' }).expect(409);
      assert.deepEqual(
        [
          late.body.error.code,
          late.body.error.discarded_version,
          late.body.error.discarded_by_create,
        ],
        ['DRAFT_DISCARDED', 2, createId]
      );
    }
    await tab.get().expect(404);
  });

  it('a replayed create never discards again: a draft begun after the ticket stays', async () => {
    const shop = await owner();
    const tab = await shop.tab();
    const key = randomUUID();
    const first = await tab.create(null, key).expect(201);
    // A new draft from the tombstone (version 1) after the ticket exists.
    await tab.put(1, { subject: 'Yêu cầu mới' }).expect(200);
    const replay = await tab.create(null, key).expect(201);
    assert.equal(replay.body.data.id, first.body.data.id);
    const kept = await tab.get().expect(200);
    assert.deepEqual(
      [kept.body.data.version, kept.body.data.fields],
      [2, { subject: 'Yêu cầu mới' }]
    );
  });

  it('a bad draft_version is a 400: no ticket, the draft untouched', async () => {
    const shop = await owner();
    const tab = await shop.tab();
    await tab.put(null, text).expect(200);
    const bad = await tab.create(0 as unknown as null).expect(400);
    assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
    assert.equal((await shop.stored())?.version, 1);
    await tab.get().expect(200);
  });
});
