import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';

const FILE_LIMIT = 4096;

test('FEAT-IMP-03 A2 source-order staging over HTTP', async (t) => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'. Else fail fast.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  assert.ok(
    parsed &&
      /^postgres(?:ql)?:$/.test(parsed.protocol) &&
      parsed.hostname &&
      parsed.pathname.length > 1,
    '[FAIL_CLOSED] Inject DATABASE_URL for a PostgreSQL test database'
  );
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
  const { applyBodyParsers } = await import('../body-parsers');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { StorageService } = await import('../storage/storage.service');
  const { SourceOrderImportsModule } = await import('./source-order-imports.module');

  // Private storage stand-in: the gate has no object store for this suite.
  const objects = new Map<string, Buffer>();
  const storage = {
    objectPath: (key: string) => `s3://test-bucket/${key}`,
    putObject: async (key: string, body: Buffer) => {
      objects.set(`s3://test-bucket/${key}`, Buffer.from(body));
      return `s3://test-bucket/${key}`;
    },
    discardObject: async (path: string) => objects.delete(path) || true,
  };
  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [SourceOrderImportsModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({ MALWARE_SCANNER_ENABLED: true, MAX_IMPORT_FILE_SIZE_BYTES: FILE_LIMIT })
    .overrideProvider(PrismaService)
    .useValue(db)
    .overrideProvider(StorageService)
    .useValue(storage)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024, FILE_LIMIT);
  await app.init();
  await app.get(RbacService).seedPromise;
  const merchants: string[] = [];
  const route = '/api/v1/imports/source-orders';
  t.after(async () => {
    try {
      if (merchants.length) {
        const merchant_id = { in: merchants };
        await db.auditLog.deleteMany({ where: { merchant_id } });
        await db.deviceSession.deleteMany({ where: { merchant_id } });
        await db.user.deleteMany({ where: { merchant_id } });
        await db.merchant.deleteMany({ where: { id: merchant_id } });
      }
    } finally {
      await app.close();
    }
  });

  async function member(role: RoleEnum) {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'Staging', code: merchantId } });
    merchants.push(merchantId);
    const userId = randomUUID();
    const sessionId = randomUUID();
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        role,
        status: 'active',
        full_name: 'Test user',
        password_hash: randomUUID(),
      },
    });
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
    return {
      merchantId,
      post: (body: string | Buffer, name = 'orders-dec.csv') =>
        request(app.getHttpServer())
          .post(`${route}?file_name=${encodeURIComponent(name)}`)
          .set('Authorization', `Bearer ${token}`)
          .set('Content-Type', 'text/csv; charset=utf-8')
          .send(body),
    };
  }

  const blocked = 'source_order_id,expected_cod_vnd,fee_payer\nP-1,450000,SHOP\nP-2,1.5,secret-x\n';
  const clean = 'source_order_id,expected_cod_vnd\nP-1,450000\nP-2,0\n';

  await t.test(
    'AC-IMP-03-05: a file is staged with every row, lineage and an audit row, then replays',
    async () => {
      const owner = await member('OWNER');
      const first = await owner.post(blocked).expect(201);
      assert.equal(first.headers['cache-control'], 'private, no-store');
      const data = first.body.data;
      assert.deepEqual([data.revision, data.status, data.row_count], [1, 'BLOCKED', 2]);
      assert.equal(data.file_sha256, createHash('sha256').update(blocked).digest('hex'));
      assert.equal(data.expected_cod_total_vnd, 450000);
      assert.equal(data.profile.blocked, true);
      assert.equal('storage_path' in data || 'merchant_id' in data, false);
      assert.equal(JSON.stringify(first.body).includes('secret-x'), false);
      const rows = await db.sourceOrderImportRow.findMany({
        where: { import_id: data.id, merchant_id: owner.merchantId },
        orderBy: { row_number: 'asc' },
      });
      assert.deepEqual(
        rows.map((r) => [r.row_number, r.status, r.expected_cod_vnd]),
        [
          [1, 'VALID', 450000n],
          [2, 'ERROR', null],
        ]
      );
      const stored = await db.sourceOrderImport.findUniqueOrThrow({ where: { id: data.id } });
      assert.deepEqual(objects.get(stored.storage_path), Buffer.from(blocked));
      const audits = await db.auditLog.findMany({ where: { merchant_id: owner.merchantId } });
      assert.deepEqual(
        audits.map((a) => a.action),
        ['source_order_import.blocked']
      );
      // The same bytes under another name replay the stored revision; nothing new is written.
      const again = await owner.post(blocked, 'copy.csv').expect(200);
      assert.deepEqual(
        [again.body.data.id, again.body.data.file_name],
        [data.id, 'orders-dec.csv']
      );
      assert.equal(
        await db.sourceOrderImport.count({ where: { merchant_id: owner.merchantId } }),
        1
      );
      assert.equal(await db.auditLog.count({ where: { merchant_id: owner.merchantId } }), 1);
      const next = await owner.post(clean).expect(201);
      assert.deepEqual([next.body.data.revision, next.body.data.status], [2, 'STAGED']);
      // Another shop staging the same bytes gets its own revision 1, never this shop's.
      const other = await member('OWNER');
      const theirs = await other.post(blocked).expect(201);
      assert.equal(theirs.body.data.revision, 1);
      assert.notEqual(theirs.body.data.id, data.id);
    }
  );

  await t.test('AC-IMP-03-05: refused files and access store nothing', async () => {
    const owner = await member('OWNER');
    const off = await owner.post('source_order_id,expected_cod_vnd,phone\nA,1,0901\n').expect(400);
    assert.equal(off.body.error.fields[0].code, 'UNKNOWN_COLUMN');
    const xlsx = await owner.post(clean, 'orders.xlsx').expect(400);
    assert.equal(xlsx.body.error.fields[0].field, 'file_name');
    const accountant = await member('ACCOUNTANT');
    await accountant.post(clean).expect(403);
    const anonymous = await request(app.getHttpServer())
      .post(`${route}?file_name=a.csv`)
      .set('Content-Type', 'text/csv')
      .send(clean);
    assert.equal(anonymous.status, 401);
    for (const m of [owner, accountant])
      assert.equal(await db.sourceOrderImport.count({ where: { merchant_id: m.merchantId } }), 0);
    const warehouse = await member('WAREHOUSE');
    await warehouse.post(clean).expect(201);
  });
});
