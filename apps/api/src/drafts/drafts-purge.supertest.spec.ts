import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import type { DraftsPurge } from './drafts-purge';

const route = '/api/v1/drafts/support_request';
const DAY_MS = 24 * 60 * 60 * 1000;
const EPOCH = new Date(0);
// Purge cutoff inside 1970: real saves expire after their save, so only this suite's fixtures are due.
const CUTOFF = new Date(EPOCH.getTime() + DAY_MS);
const form_key = 'support_request';

describe('FEAT-COM-08 A2 draft purge', () => {
  let db: PrismaService;
  let app: INestApplication;
  let purge: DraftsPurge;
  const merchants: string[] = [];
  const runIds: string[] = [];
  const previousUrl = process.env.DATABASE_URL;
  const previousSecret = process.env.AUTH_TOKEN_SECRET;
  const signingKey = randomUUID();

  before(async () => {
    // CI copies .env.example without exporting DATABASE_URL; anywhere else the URL must be injected.
    const ciUrl =
      process.env.GITHUB_ACTIONS === 'true'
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
    const { DraftsPurge } = await import('./drafts-purge.js');
    const { registerDraftBodyParser } = await import('./drafts-body-parser.js');
    db = new PrismaService({ datasourceUrl: url });
    const module = await Test.createTestingModule({ imports: [DraftsModule] })
      .overrideProvider(APP_CONFIG)
      .useValue({ FORM_DRAFT_TTL_DAYS: 2 })
      .overrideProvider(PrismaService)
      .useValue(db)
      .compile();
    app = module.createNestApplication();
    registerDraftBodyParser(app);
    await app.init();
    await app.get(RbacService).seedPromise;
    purge = app.get(DraftsPurge);
  });

  after(async () => {
    try {
      if (runIds.length) {
        await db.auditLog.deleteMany({ where: { merchant_id: null, entity_id: { in: runIds } } });
      }
      if (merchants.length) {
        const merchant_id = { in: merchants };
        await db.formDraft.deleteMany({ where: { merchant_id } });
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

  async function shop() {
    const id = randomUUID();
    await db.merchant.create({ data: { id, name: 'Draft purge test', code: id } });
    merchants.push(id);
    return id;
  }

  async function user(merchantId: string) {
    const id = randomUUID();
    await db.user.create({
      data: {
        id,
        merchant_id: merchantId,
        role: 'OWNER',
        status: 'active',
        full_name: 'Draft purge fixture',
        password_hash: randomUUID(),
      },
    });
    return id;
  }

  async function signIn(merchantId: string, userId: string) {
    const { signAccessToken } = await import('../auth/token.util.js');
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
    return {
      get: () => request(server).get(route).set('Authorization', `Bearer ${token}`),
      put: (body: object) =>
        request(server)
          .put(route)
          .set('Authorization', `Bearer ${token}`)
          .set('Content-Type', 'application/json')
          .send(body),
    };
  }

  const stored = (merchant_id: string, user_id: string) =>
    db.formDraft.findUniqueOrThrow({
      where: { merchant_id_user_id_form_key: { merchant_id, user_id, form_key } },
    });

  it('AC-COM-08-11 the configured lifetime elapses for many drafts and concurrent purges clear each once', async () => {
    const shopA = await shop();
    const shopB = await shop();
    const owner = await user(shopA);
    const session = await signIn(shopA, owner);
    const saved = await session
      .put({ version: null, fields: { subject: 'Hàng chưa tới', description: 'Gọi lại sau' } })
      .expect(200);
    const savedAt = Date.parse(saved.body.data.saved_at);
    const lifetime = Date.parse(saved.body.data.expires_at) - savedAt;
    assert.ok(Math.abs(lifetime - 2 * DAY_MS) < 60_000, 'the configured 2-day lifetime applies');
    // Move the saved draft's elapsed lifetime into the suite-only window before the cutoff.
    await db.formDraft.update({
      where: { merchant_id_user_id_form_key: { merchant_id: shopA, user_id: owner, form_key } },
      data: { expires_at: new Date(CUTOFF.getTime() - 30_000) },
    });

    const now = CUTOFF;
    const expired: { merchant_id: string; user_id: string; version: number }[] = [
      { merchant_id: shopA, user_id: owner, version: 1 },
    ];
    for (let i = 0; i < 7; i += 1) {
      const merchant_id = i % 2 ? shopA : shopB;
      const row = { merchant_id, user_id: await user(merchant_id), version: i + 3 };
      await db.formDraft.create({
        data: {
          ...row,
          form_key,
          fields: { description: `old ${i}` },
          expires_at: new Date(now.getTime() - (i + 1) * 60_000),
        },
      });
      expired.push(row);
    }
    const liveUser = await user(shopB);
    const liveEnds = new Date(now.getTime() + DAY_MS);
    await db.formDraft.create({
      data: {
        merchant_id: shopB,
        user_id: liveUser,
        form_key,
        fields: { subject: 'live' },
        version: 4,
        expires_at: liveEnds,
      },
    });
    const discardedUser = await user(shopA);
    await db.formDraft.create({
      data: {
        merchant_id: shopA,
        user_id: discardedUser,
        form_key,
        fields: {},
        version: 9,
        expires_at: EPOCH,
      },
    });

    const dueWindow = { expires_at: { lte: now, gt: EPOCH } };
    const own = { ...dueWindow, merchant_id: { in: merchants } };
    assert.equal(await db.formDraft.count({ where: own }), expired.length);
    // Real saves never expire in 1970: the window holds this suite's fixtures (and at most a crashed run's).
    const due = await db.formDraft.count({ where: dueWindow });
    const limits = { batchSize: 3, maxBatches: 100 };
    const runs = await Promise.all([purge.run(now, limits), purge.run(now, limits)]);
    runIds.push(...runs.map((run) => run.runId));
    assert.equal(runs[0].cleared + runs[1].cleared, due, 'each expired draft is cleared once');

    for (const row of expired) {
      const after = await stored(row.merchant_id, row.user_id);
      assert.deepEqual(after.fields, {});
      assert.equal(after.expires_at.getTime(), 0);
      assert.equal(after.version, row.version, 'the purge keeps the version (D4)');
    }
    const live = await stored(shopB, liveUser);
    assert.deepEqual(live.fields, { subject: 'live' });
    assert.equal(live.expires_at.getTime(), liveEnds.getTime());
    assert.equal((await stored(shopA, discardedUser)).version, 9);

    const audits = await db.auditLog.findMany({
      where: { merchant_id: null, action: 'FORM_DRAFTS_PURGED', entity_id: { in: runIds } },
    });
    assert.equal(audits.length, runs.filter((run) => run.cleared > 0).length);
    for (const audit of audits) {
      const run = runs.find((r) => r.runId === audit.entity_id);
      assert.deepEqual(Object.keys(audit.new_value as object).sort(), [
        'batch_size',
        'batches',
        'cleared',
        'run_id',
      ]);
      assert.equal((audit.new_value as { cleared: number }).cleared, run?.cleared);
      assert.equal(audit.reason, 'Draft lifetime elapsed');
      assert.doesNotMatch(JSON.stringify(audit), /old \d|Hàng chưa tới|Gọi lại sau/);
    }

    const idle = await purge.run(now, limits);
    runIds.push(idle.runId);
    assert.equal(idle.cleared, 0);
    assert.equal(await db.auditLog.count({ where: { entity_id: idle.runId } }), 0);

    await session.get().expect(404);
    const resumed = await session.put({ version: null, fields: { subject: 'Mới' } }).expect(200);
    assert.equal(resumed.body.data.version, 2, 'a new draft continues after the purged version');
  });
});
