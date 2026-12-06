import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { StorageService } from '../storage/storage.service';
import { AttachmentDeleteService } from './attachment-delete.service';
import { AttachmentReadService } from './attachment-read.service';
import { AttachmentsController } from './attachments.controller';
import { AttachmentsService } from './attachments.service';
import { ClaimAttachmentsController } from './claim-attachments.controller';
import { FindingAttachmentsController } from './finding-attachments.controller';
import { registerAttachmentDeleteParser } from './delete-confirmation';
import { jpeg, webp } from './format.unit-support';
import { matches } from './read.unit-support';
import { png } from './upload.unit-support';

const SHOP = '1a1b1c1d-1e1f-4a1b-8c1d-1e1f2a2b2c2d';
const OTHER_SHOP = '2a2b2c2d-2e2f-4a2b-8c2d-2e2f3a3b3c3d';
const WH_A = '3a3b3c3d-3e3f-4a3b-8c3d-3e3f4a4b4c4d';
const WH_B = '4a4b4c4d-4e4f-4a4b-8c4d-4e4f5a5b5c5d';
const BR_A = '5a5b5c5d-5e5f-4a5b-8c5d-5e5f6a6b6c6d';
const BR_B = '6a6b6c6d-6e6f-4a6b-8c6d-6e6f7a7b7c7d';
const CLAIM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLAIM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FOREIGN_CLAIM = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const FINDING_A = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const FINDING_B = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const FOREIGN_FINDING = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

interface ActorSpec {
  id: string;
  sessionId: string;
  merchantId: string;
  role: string;
  permissions: string[];
  warehouseScopes: string[];
  storeScopes: string[];
  liveSession?: boolean;
}

const actors: Record<string, ActorSpec> = {
  owner: {
    id: randomUUID(),
    sessionId: randomUUID(),
    merchantId: SHOP,
    role: 'OWNER',
    permissions: [
      'reconciliation:run_review_audit',
      'claim:verify_submit',
      'shipment:receive_return',
      'iam:shop_config',
    ],
    warehouseScopes: ['*'],
    storeScopes: ['*'],
  },
  accountantWhA: {
    id: randomUUID(),
    sessionId: randomUUID(),
    merchantId: SHOP,
    role: 'ACCOUNTANT',
    permissions: ['reconciliation:run_review_audit', 'claim:verify_submit'],
    warehouseScopes: [WH_A],
    storeScopes: [BR_A],
  },
  accountantTenantWide: {
    id: randomUUID(),
    sessionId: randomUUID(),
    merchantId: SHOP,
    role: 'ACCOUNTANT',
    permissions: ['reconciliation:run_review_audit', 'claim:verify_submit', 'search:tenant_wide'],
    warehouseScopes: [WH_A],
    storeScopes: [BR_A],
  },
  auditOnly: {
    id: randomUUID(),
    sessionId: randomUUID(),
    merchantId: SHOP,
    role: 'ACCOUNTANT',
    permissions: ['reconciliation:run_review_audit'],
    warehouseScopes: [WH_A],
    storeScopes: [BR_A],
  },
  claimOnly: {
    id: randomUUID(),
    sessionId: randomUUID(),
    merchantId: SHOP,
    role: 'ACCOUNTANT',
    permissions: ['claim:verify_submit'],
    warehouseScopes: [WH_A],
    storeScopes: [BR_A],
  },
  warehouseOnly: {
    id: randomUUID(),
    sessionId: randomUUID(),
    merchantId: SHOP,
    role: 'WAREHOUSE',
    permissions: ['shipment:receive_return'],
    warehouseScopes: ['*'],
    storeScopes: ['*'],
  },
  revokedSession: {
    id: randomUUID(),
    sessionId: randomUUID(),
    merchantId: SHOP,
    role: 'ACCOUNTANT',
    permissions: ['reconciliation:run_review_audit', 'claim:verify_submit'],
    warehouseScopes: [WH_A],
    storeScopes: [BR_A],
    liveSession: false,
  },
  foreignOwner: {
    id: randomUUID(),
    sessionId: randomUUID(),
    merchantId: OTHER_SHOP,
    role: 'OWNER',
    permissions: [
      'reconciliation:run_review_audit',
      'claim:verify_submit',
      'shipment:receive_return',
      'iam:shop_config',
    ],
    warehouseScopes: ['*'],
    storeScopes: ['*'],
  },
};

const warehouses = [
  { id: WH_A, code: 'WH-HN', merchant_id: SHOP },
  { id: WH_B, code: 'WH-HCM', merchant_id: SHOP },
];
const branches = [
  { id: BR_A, code: 'BR-HN', merchant_id: SHOP },
  { id: BR_B, code: 'BR-HCM', merchant_id: SHOP },
];
const claims = [
  {
    id: CLAIM_A,
    merchant_id: SHOP,
    warehouse_id: WH_A,
    branch_id: BR_A,
    shipment: { id: randomUUID(), merchant_id: SHOP, warehouse_id: WH_A, branch_id: BR_A },
  },
  {
    id: CLAIM_B,
    merchant_id: SHOP,
    warehouse_id: WH_B,
    branch_id: BR_B,
    shipment: { id: randomUUID(), merchant_id: SHOP, warehouse_id: WH_B, branch_id: BR_B },
  },
  {
    id: FOREIGN_CLAIM,
    merchant_id: OTHER_SHOP,
    warehouse_id: null,
    branch_id: null,
    shipment: { id: randomUUID(), merchant_id: OTHER_SHOP, warehouse_id: null, branch_id: null },
  },
];
const discrepancies = [
  {
    id: FINDING_A,
    merchant_id: SHOP,
    warehouse_id: null,
    branch_id: null,
    shipment: { id: randomUUID(), merchant_id: SHOP, warehouse_id: WH_A, branch_id: BR_A },
  },
  {
    id: FINDING_B,
    merchant_id: SHOP,
    warehouse_id: WH_B,
    branch_id: BR_B,
    shipment: { id: randomUUID(), merchant_id: SHOP, warehouse_id: WH_B, branch_id: BR_B },
  },
  {
    id: FOREIGN_FINDING,
    merchant_id: OTHER_SHOP,
    warehouse_id: null,
    branch_id: null,
    shipment: { id: randomUUID(), merchant_id: OTHER_SHOP, warehouse_id: null, branch_id: null },
  },
];

const binary = (res: request.Response, done: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

let app: NestExpressApplication;
const rows: Record<string, any>[] = [];
const audits: Record<string, any>[] = [];
const objects = new Map<string, Buffer>();
let forceStorageFailure = false;

function seedAttachment(
  changes: Record<string, any> = {},
  opts: { merchantId?: string; bytes?: Buffer } = {}
) {
  const merchantId = opts.merchantId ?? SHOP;
  const bytes = opts.bytes ?? png;
  const id = (changes.id as string | undefined) ?? randomUUID();
  const sum = createHash('sha256').update(bytes).digest('hex');
  const row: Record<string, any> = {
    id,
    merchant_id: merchantId,
    file_name: 'claim-proof.png',
    file_size: BigInt(bytes.length),
    mime_type: 'image/png',
    checksum_sha256: sum,
    storage_key: `merchants/${merchantId}/attachments/${id}/${sum.slice(0, 16)}.png`,
    storage_bucket: 'test-bucket',
    entity_type: 'CLAIM',
    entity_id: CLAIM_A,
    warehouse_id: WH_A,
    branch_id: BR_A,
    uploaded_by: actors.owner.id,
    status: 'ACTIVE',
    deleted_at: null,
    retention_days: 90,
    expires_at: new Date(Date.now() + 90 * 86400_000),
    metadata: { scan_status: 'HEURISTIC_PASSED', scan_clearance: false },
    created_at: new Date(Date.now() + rows.length * 1000),
    updated_at: new Date(),
    ...changes,
  };
  rows.push(row);
  objects.set(row.storage_key, bytes);
  return row;
}

const actorById = (userId: string) => Object.values(actors).find((a) => a.id === userId);
const matchLocation = (list: { id: string; code: string; merchant_id: string }[], where: any) =>
  list.filter((item) => {
    if (where.merchant_id && item.merchant_id !== where.merchant_id) return false;
    if (where.id?.in) return where.id.in.includes(item.id);
    if (where.OR) {
      return where.OR.some(
        (clause: any) =>
          (clause.id?.in && clause.id.in.includes(item.id)) ||
          (clause.code?.in && clause.code.in.includes(item.code))
      );
    }
    return true;
  });

const dbClient = {
  deviceSession: {
    findFirst: async ({ where }: any) => {
      const spec = actorById(where.user_id);
      return spec &&
        spec.liveSession !== false &&
        spec.sessionId === where.id &&
        spec.merchantId === where.merchant_id
        ? { id: spec.sessionId }
        : null;
    },
  },
  user: {
    findFirst: async ({ where }: any) => {
      const spec = actorById(where.id);
      if (!spec || spec.merchantId !== where.merchant_id) return null;
      return {
        merchant_id: spec.merchantId,
        status: 'active',
        role: spec.role,
        custom_role_id: null,
        warehouse_scopes: spec.warehouseScopes,
        store_scopes: spec.storeScopes,
      };
    },
  },
  warehouse: { findMany: async ({ where }: any) => matchLocation(warehouses, where) },
  branch: { findMany: async ({ where }: any) => matchLocation(branches, where) },
  claim: {
    findFirst: async ({ where }: any) =>
      claims.find(
        (c) =>
          c.id === where.id &&
          c.merchant_id === where.merchant_id &&
          (!where.shipment?.merchant_id || c.shipment.merchant_id === where.shipment.merchant_id)
      ) ?? null,
  },
  discrepancy: {
    findFirst: async ({ where }: any) =>
      discrepancies.find(
        (d) =>
          d.id === where.id &&
          d.merchant_id === where.merchant_id &&
          (!where.shipment?.merchant_id || d.shipment.merchant_id === where.shipment.merchant_id)
      ) ?? null,
  },
  returnRecord: {
    findFirst: async () => null,
  },
  attachment: {
    findFirst: async ({ where }: any) => rows.find((r) => matches(r, where)) ?? null,
    count: async ({ where }: any) => rows.filter((r) => matches(r, where)).length,
    findMany: async ({ where, orderBy, skip = 0, take = 20 }: any) =>
      rows
        .filter((r) => matches(r, where))
        .sort((a, b) =>
          orderBy?.[0]?.created_at === 'desc' ? b.created_at.getTime() - a.created_at.getTime() : 0
        )
        .slice(skip, skip + take),
  },
  auditLog: {
    create: async ({ data }: any) => {
      audits.push(data);
      return data;
    },
  },
  $queryRaw: async (_sql: TemplateStringsArray, id: string, merchantId: string) => {
    const row = rows.find((item) => item.id === id && item.merchant_id === merchantId);
    if (!row || row.status !== 'ACTIVE') return [];
    row.status = 'PURGING';
    return [{ claimed_at: row.updated_at }];
  },
  $executeRaw: async (_sql: TemplateStringsArray, id: string, merchantId: string) => {
    const row = rows.find((item) => item.id === id && item.merchant_id === merchantId);
    if (!row || row.status !== 'PURGING') return 0;
    row.status = 'DELETED';
    row.deleted_at = new Date();
    return 1;
  },
  $transaction: async (fn: (tx: any) => Promise<unknown>) => fn(dbClient),
};

before(async () => {
  const rbacMock = {
    lockAndAuthorizeActor: async () => undefined,
    resolveActorFromSession: async (req: any) => req.actorContext,
    getActorPermissions: async (actor: ActorContext) => actorById(actor.userId)?.permissions ?? [],
  };
  const storageMock = {
    deleteObject: async (key: string) => {
      if (forceStorageFailure) throw new Error('Storage unavailable');
      objects.delete(key);
    },
    readPrivateObject: async (key: string, maxBytes: number) => {
      if (forceStorageFailure) throw new Error(`driver error on ${key}`);
      const bytes = objects.get(key);
      return bytes && bytes.length <= maxBytes ? bytes : null;
    },
  };

  const moduleRef = await Test.createTestingModule({
    controllers: [AttachmentsController, ClaimAttachmentsController, FindingAttachmentsController],
    providers: [
      { provide: AttachmentsService, useValue: {} },
      AttachmentReadService,
      AttachmentDeleteService,
      { provide: PrismaService, useValue: { ...dbClient, extended: dbClient } },
      { provide: StorageService, useValue: storageMock },
      { provide: RbacService, useValue: rbacMock },
      { provide: APP_CONFIG, useValue: { S3_BUCKET: 'test-bucket' } },
    ],
  })
    .overrideGuard(RbacSeedGuard)
    .useValue({ canActivate: () => true })
    .overrideGuard(PermissionsGuard)
    .useValue({ canActivate: () => true })
    .overrideGuard(SessionGuard)
    .useValue({
      canActivate: (ctx: any) => {
        const req = ctx.switchToHttp().getRequest();
        const key = String(req.headers['x-test-actor'] ?? '');
        const spec = actors[key];
        if (!spec) return false;
        req.actorContext = {
          userId: spec.id,
          merchantId: spec.merchantId,
          sessionId: spec.sessionId,
          role: spec.role,
        } satisfies ActorContext;
        req.merchantId = spec.merchantId;
        req.correlationId = String(req.headers['x-correlation-id'] ?? randomUUID());
        return true;
      },
    })
    .compile();

  app = moduleRef.createNestApplication<NestExpressApplication>();
  registerAttachmentDeleteParser(app);
  await app.init();
});

after(async () => {
  await app.close();
});

test('HTTP requires confirmation on the scoped claim attachment delete route', async () => {
  const row = seedAttachment();
  const response = await request(app.getHttpServer())
    .delete(`/api/v1/claims/${CLAIM_A}/attachments/${row.id}`)
    .set('x-test-actor', 'accountantWhA')
    .send({ confirm: false })
    .expect(400);
  assert.equal(response.body.error.code, 'CONFIRMATION_REQUIRED');
  assert.equal(row.status, 'ACTIVE');
  assert.equal(objects.has(row.storage_key), true);
});

test('HTTP confirmed claim deletion checks tenant, parent, entity, row scope and storage ownership', async () => {
  const server = request(app.getHttpServer());
  const remove = (actor: string, row: { id?: string }, claim = CLAIM_A) =>
    server
      .delete(`/api/v1/claims/${claim}/attachments/${row.id}`)
      .set('x-test-actor', actor)
      .send({ confirm: true });
  const owned = seedAttachment();
  const wrongParent = seedAttachment({ entity_id: CLAIM_B });
  const wrongType = seedAttachment({ entity_type: 'RETURN' });
  const outsideScope = seedAttachment({ warehouse_id: WH_B });
  const wrongOwner = seedAttachment({ storage_bucket: 'another-bucket' });

  await remove('warehouseOnly', owned).expect(403);
  await remove('revokedSession', owned).expect(401);
  await remove('foreignOwner', owned).expect(404);
  await remove('accountantWhA', owned, CLAIM_B).expect(403);
  await remove('accountantWhA', wrongParent).expect(404);
  await remove('accountantWhA', wrongType).expect(404);
  await remove('accountantTenantWide', outsideScope).expect(403);
  await remove('accountantWhA', wrongOwner).expect(404);
  for (const row of [owned, wrongParent, wrongType, outsideScope, wrongOwner]) {
    assert.equal(row.status, 'ACTIVE');
    assert.equal(objects.has(row.storage_key), true);
  }

  const before = audits.length;
  const done = await remove('accountantWhA', owned).expect(200);
  assert.deepEqual(done.body.data, { id: owned.id, status: 'DELETED' });
  assert.equal(owned.status, 'DELETED');
  assert.equal(objects.has(owned.storage_key), false);
  assert.equal(audits.length - before, 2);
  await remove('accountantWhA', owned).expect(404);

  const pending = seedAttachment();
  forceStorageFailure = true;
  try {
    const failed = await remove('accountantWhA', pending).expect(503);
    assert.equal(failed.body.error.code, 'STORAGE_UNAVAILABLE');
  } finally {
    forceStorageFailure = false;
  }
  assert.equal(pending.status, 'PURGING');
  const retry = await remove('accountantWhA', pending).expect(409);
  assert.equal(retry.body.error.code, 'ATTACHMENT_DELETE_PENDING');
  assert.equal(objects.has(pending.storage_key), true);
});

test('HTTP AC-COM-06-31 scoped ACCOUNTANT lists, reads metadata and downloads PNG/JPEG/WebP CLAIM attachments with hardened headers and audit', async () => {
  rows.length = 0;
  audits.length = 0;
  objects.clear();
  forceStorageFailure = false;

  const pngRow = seedAttachment({ file_name: 'anh-1.png', mime_type: 'image/png' }, { bytes: png });
  const jpgRow = seedAttachment(
    { file_name: 'anh-2.jpg', mime_type: 'image/jpeg' },
    { bytes: jpeg }
  );
  const webpBytes = webp();
  const webpRow = seedAttachment(
    { file_name: 'anh-3.webp', mime_type: 'image/webp' },
    { bytes: webpBytes }
  );
  seedAttachment({ warehouse_id: WH_B, branch_id: BR_B });
  seedAttachment({ status: 'DELETED', deleted_at: new Date() });
  const retRow = seedAttachment({
    entity_type: 'RETURN',
    entity_id: CLAIM_A,
    file_name: 'ret.png',
  });

  const list = await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments?page=1&page_size=2`)
    .set('x-test-actor', 'accountantWhA')
    .expect(200);
  assert.equal(list.headers['cache-control'], 'private, no-store');
  assert.equal(list.body.success, true);
  assert.equal(list.body.meta.total, 3);
  assert.equal(list.body.meta.page, 1);
  assert.equal(list.body.meta.page_size, 2);
  assert.deepEqual(
    list.body.data.map((item: { id: string }) => item.id),
    [webpRow.id, jpgRow.id]
  );

  const meta = await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments/${pngRow.id}`)
    .set('x-test-actor', 'accountantWhA')
    .expect(200);
  assert.equal(meta.headers['cache-control'], 'private, no-store');
  assert.equal(meta.body.data.id, pngRow.id);
  assert.equal(meta.body.data.entity_type, 'CLAIM');
  assert.equal('storage_bucket' in meta.body.data, false);
  assert.equal(audits.length, 0);

  for (const [row, bytes] of [
    [pngRow, png],
    [jpgRow, jpeg],
    [webpRow, webpBytes],
  ] as const) {
    const corr = randomUUID();
    const res = await request(app.getHttpServer())
      .get(`/api/v1/claims/${CLAIM_A}/attachments/${row.id}/download`)
      .set('x-test-actor', 'accountantWhA')
      .set('x-correlation-id', corr)
      .buffer(true)
      .parse(binary)
      .expect(200);
    assert.equal(res.headers['content-type'], row.mime_type);
    assert.equal(res.headers['content-length'], String(bytes.length));
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['content-security-policy'], "default-src 'none'; sandbox");
    assert.equal(res.headers['x-checksum-sha256'], row.checksum_sha256);
    assert.equal(res.headers['x-correlation-id'], corr);
    assert.match(
      res.headers['content-disposition'],
      /^attachment; filename="[^"]+"; filename\*=UTF-8''/
    );
    assert.deepEqual(res.body, bytes);
  }
  assert.equal(audits.length, 3);

  // Legacy implicit and explicit RETURN routes stay strictly RETURN-only
  const retImplicit = await request(app.getHttpServer())
    .get('/api/v1/attachments')
    .set('x-test-actor', 'owner')
    .expect(200);
  assert.deepEqual(
    retImplicit.body.data.map((item: { id: string }) => item.id),
    [retRow.id]
  );
  const retExplicit = await request(app.getHttpServer())
    .get('/api/v1/attachments?entity_type=RETURN')
    .set('x-test-actor', 'owner')
    .expect(200);
  assert.deepEqual(
    retExplicit.body.data.map((item: { id: string }) => item.id),
    [retRow.id]
  );
  await request(app.getHttpServer())
    .get(`/api/v1/attachments/${pngRow.id}`)
    .set('x-test-actor', 'owner')
    .expect(404);
  await request(app.getHttpServer())
    .get(`/api/v1/attachments/${pngRow.id}/download`)
    .set('x-test-actor', 'owner')
    .expect(404);
  // And CLAIM route never leaks RETURN attachment even when entity_id matches
  await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments/${retRow.id}`)
    .set('x-test-actor', 'owner')
    .expect(404);
});

test('HTTP AC-COM-06-31 enforces canonical safe errors for auth, capability, scope, missing, clearance, integrity and storage', async () => {
  rows.length = 0;
  audits.length = 0;
  objects.clear();
  forceStorageFailure = false;

  const valid = seedAttachment();
  const outRow = seedAttachment({ warehouse_id: WH_B, branch_id: BR_B });
  const quarantined = seedAttachment({ metadata: { scan_status: 'QUARANTINED' } });
  const badOwner = seedAttachment({ storage_bucket: 'other-bucket' });

  // 401 ended session
  const revoked = await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments`)
    .set('x-test-actor', 'revokedSession')
    .expect(401);
  assert.equal(revoked.body.error.code, 'SESSION_INVALID');
  assert.ok(revoked.body.meta.correlation_id);

  // 403 missing claim:verify_submit (WAREHOUSE role)
  const denied = await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments/${valid.id}/download`)
    .set('x-test-actor', 'warehouseOnly')
    .expect(403);
  assert.equal(denied.body.error.code, 'FORBIDDEN');

  // 403 SCOPE_FORBIDDEN even with search:tenant_wide
  const scopeClaim = await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_B}/attachments`)
    .set('x-test-actor', 'accountantTenantWide')
    .expect(403);
  assert.equal(scopeClaim.body.error.code, 'SCOPE_FORBIDDEN');
  assert.equal(scopeClaim.text.includes(CLAIM_B), false);

  const scopeRow = await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments/${outRow.id}/download`)
    .set('x-test-actor', 'accountantTenantWide')
    .expect(403);
  assert.equal(scopeRow.body.error.code, 'SCOPE_FORBIDDEN');
  assert.equal(scopeRow.text.includes(outRow.storage_key), false);

  // 404 foreign tenant
  const foreignList = await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments`)
    .set('x-test-actor', 'foreignOwner')
    .expect(404);
  assert.equal(foreignList.body.error.code, 'RESOURCE_NOT_FOUND');
  assert.equal(foreignList.text.includes(CLAIM_A), false);

  const foreignGet = await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments/${valid.id}`)
    .set('x-test-actor', 'foreignOwner')
    .expect(404);
  assert.equal(foreignGet.body.error.code, 'ATTACHMENT_NOT_FOUND');

  // 400 validation (bad UUID, unexpected query override)
  const badUuid = await request(app.getHttpServer())
    .get('/api/v1/claims/not-a-uuid/attachments')
    .set('x-test-actor', 'accountantWhA')
    .expect(400);
  assert.equal(badUuid.body.error.code, 'VALIDATION_ERROR');
  assert.ok(badUuid.body.meta.correlation_id);

  const badQuery = await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments?entity_type=RETURN`)
    .set('x-test-actor', 'accountantWhA')
    .expect(400);
  assert.equal(badQuery.body.error.code, 'VALIDATION_ERROR');

  // 404 unowned storage & 409 uncleared
  await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments/${badOwner.id}/download`)
    .set('x-test-actor', 'accountantWhA')
    .expect(404);
  const uncleared = await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments/${quarantined.id}/download`)
    .set('x-test-actor', 'accountantWhA')
    .expect(409);
  assert.equal(uncleared.body.error.code, 'ATTACHMENT_NOT_CLEARED');

  // 500 integrity failure
  objects.set(valid.storage_key, Buffer.from(png).fill(0, 20, 24));
  const corrupted = await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments/${valid.id}/download`)
    .set('x-test-actor', 'accountantWhA')
    .expect(500);
  assert.equal(corrupted.body.error.code, 'ATTACHMENT_INTEGRITY_FAILED');
  assert.equal(corrupted.text.includes(valid.storage_key), false);

  // 503 storage failure
  forceStorageFailure = true;
  const outage = await request(app.getHttpServer())
    .get(`/api/v1/claims/${CLAIM_A}/attachments/${valid.id}/download`)
    .set('x-test-actor', 'accountantWhA')
    .expect(503);
  assert.equal(outage.body.error.code, 'STORAGE_UNAVAILABLE');
  assert.equal(outage.text.includes('driver error'), false);
  assert.equal(outage.text.includes(valid.storage_key), false);

  assert.equal(audits.length, 0);
});

test('HTTP AC-COM-06-39 serves scoped finding attachment list, metadata and audited verified download without widening legacy routes', async () => {
  rows.length = 0;
  audits.length = 0;
  objects.clear();
  forceStorageFailure = false;

  const pngRow = seedAttachment(
    { entity_type: 'DISCREPANCY', entity_id: FINDING_A, file_name: 'finding-1.png' },
    { bytes: png }
  );
  const jpgRow = seedAttachment(
    {
      entity_type: 'DISCREPANCY',
      entity_id: FINDING_A,
      file_name: 'finding-2.jpg',
      mime_type: 'image/jpeg',
    },
    { bytes: jpeg }
  );
  const movedRow = seedAttachment({
    entity_type: 'DISCREPANCY',
    entity_id: FINDING_A,
    branch_id: BR_B,
  });
  const deletedRow = seedAttachment({
    entity_type: 'DISCREPANCY',
    entity_id: FINDING_A,
    status: 'DELETED',
    deleted_at: new Date(),
  });
  const retRow = seedAttachment({ entity_type: 'RETURN', entity_id: FINDING_A });
  const quarantined = seedAttachment({
    entity_type: 'DISCREPANCY',
    entity_id: FINDING_A,
    metadata: { scan_status: 'QUARANTINED' },
  });

  const list = await request(app.getHttpServer())
    .get(`/api/v1/findings/${FINDING_A.toUpperCase()}/attachments?page=1&page_size=1`)
    .set('x-test-actor', 'accountantWhA')
    .expect(200);
  assert.equal(list.headers['cache-control'], 'private, no-store');
  assert.equal(list.headers.etag, undefined);
  assert.equal(list.body.success, true);
  assert.equal(list.body.meta.total, 3);
  assert.equal(list.body.meta.page, 1);
  assert.equal(list.body.meta.page_size, 1);
  assert.ok(list.body.meta.correlation_id);
  assert.deepEqual(
    list.body.data.map((item: { id: string }) => item.id),
    [quarantined.id]
  );

  const meta = await request(app.getHttpServer())
    .get(`/api/v1/findings/${FINDING_A}/attachments/${jpgRow.id}`)
    .set('x-test-actor', 'accountantWhA')
    .expect(200);
  assert.equal(meta.headers['cache-control'], 'private, no-store');
  assert.equal(meta.body.success, true);
  assert.equal(meta.body.data.id, jpgRow.id);
  assert.equal(meta.body.data.entity_type, 'DISCREPANCY');
  assert.equal(meta.body.data.entity_id, FINDING_A);
  assert.equal('storage_bucket' in meta.body.data, false);
  assert.equal(audits.length, 0);

  const dl = await request(app.getHttpServer())
    .get(`/api/v1/findings/${FINDING_A}/attachments/${pngRow.id}/download`)
    .set('x-test-actor', 'accountantWhA')
    .buffer(true)
    .parse(binary)
    .expect(200);
  assert.equal(dl.headers['content-type'], 'image/png');
  assert.equal(dl.headers['cache-control'], 'private, no-store');
  assert.equal(dl.headers['x-content-type-options'], 'nosniff');
  assert.equal(dl.headers['content-security-policy'], "default-src 'none'; sandbox");
  assert.equal(dl.headers['x-checksum-sha256'], pngRow.checksum_sha256);
  assert.match(dl.headers['content-disposition'], /^attachment; filename="/);
  assert.deepEqual(dl.body, png);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'ATTACHMENT_ACCESSED');
  assert.equal(audits[0].entity_id, pngRow.id);

  // Auth, capability, scope, tenant, moved/deleted/wrong-entity and clearance refusals
  const revoked = await request(app.getHttpServer())
    .get(`/api/v1/findings/${FINDING_A}/attachments`)
    .set('x-test-actor', 'revokedSession')
    .expect(401);
  assert.equal(revoked.body.error.code, 'SESSION_INVALID');
  assert.ok(revoked.body.meta.correlation_id);

  for (const deniedActor of ['warehouseOnly', 'auditOnly', 'claimOnly']) {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/findings/${FINDING_A}/attachments`)
      .set('x-test-actor', deniedActor)
      .expect(403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  }

  const missing = await request(app.getHttpServer())
    .get(`/api/v1/findings/${randomUUID()}/attachments`)
    .set('x-test-actor', 'accountantTenantWide')
    .expect(404);
  assert.equal(missing.body.error.code, 'RESOURCE_NOT_FOUND');

  for (const [actorKey, findingId] of [
    ['accountantTenantWide', FINDING_B],
    ['foreignOwner', FINDING_A],
  ] as const) {
    const hidden = await request(app.getHttpServer())
      .get(`/api/v1/findings/${findingId}/attachments`)
      .set('x-test-actor', actorKey)
      .expect(404);
    assert.equal(hidden.body.error.code, 'RESOURCE_NOT_FOUND');
    assert.equal(hidden.body.error.message, missing.body.error.message);
    assert.equal(hidden.text.includes(findingId), false);
  }

  for (const hiddenId of [movedRow.id, deletedRow.id, retRow.id]) {
    await request(app.getHttpServer())
      .get(`/api/v1/findings/${FINDING_A}/attachments/${hiddenId}`)
      .set('x-test-actor', 'accountantWhA')
      .expect(404);
    await request(app.getHttpServer())
      .get(`/api/v1/findings/${FINDING_A}/attachments/${hiddenId}/download`)
      .set('x-test-actor', 'accountantWhA')
      .expect(404);
  }

  const badQuery = await request(app.getHttpServer())
    .get(`/api/v1/findings/${FINDING_A}/attachments?entity_type=RETURN`)
    .set('x-test-actor', 'accountantWhA')
    .expect(400);
  assert.equal(badQuery.body.error.code, 'VALIDATION_ERROR');
  assert.ok(badQuery.body.meta.correlation_id);

  const uncleared = await request(app.getHttpServer())
    .get(`/api/v1/findings/${FINDING_A}/attachments/${quarantined.id}/download`)
    .set('x-test-actor', 'accountantWhA')
    .expect(409);
  assert.equal(uncleared.body.error.code, 'ATTACHMENT_NOT_CLEARED');

  // Legacy RETURN routes never expose DISCREPANCY rows
  await request(app.getHttpServer())
    .get(`/api/v1/attachments/${pngRow.id}`)
    .set('x-test-actor', 'owner')
    .expect(404);
  await request(app.getHttpServer())
    .get(`/api/v1/attachments/${pngRow.id}/download`)
    .set('x-test-actor', 'owner')
    .expect(404);
  assert.equal(audits.length, 1);
});
