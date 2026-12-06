import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { applyBodyParsers } from '../body-parsers';
import { isUuid } from '../branches/branches.service';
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
import { jpeg, webp } from './format.unit-support';
import { ATTACHMENT_COLUMNS, png } from './upload.unit-support';

const SHOP = '1a1b1c1d-1e1f-4a1b-8c1d-1e1f2a2b2c2d';
const OTHER_SHOP = '2a2b2c2d-2e2f-4a2b-8c2d-2e2f3a3b3c3d';
const WH_A = '3a3b3c3d-3e3f-4a3b-8c3d-3e3f4a4b4c4d';
const WH_B = '4a4b4c4d-4e4f-4a4b-8c4d-4e4f5a5b5c5d';
const BR_A = '5a5b5c5d-5e5f-4a5b-8c5d-5e5f6a6b6c6d';
const BR_B = '6a6b6c6d-6e6f-4a6b-8c6d-6e6f7a7b7c7d';
const CLAIM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLAIM_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FOREIGN_CLAIM = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

interface ActorSpec {
  id: string;
  sessionId: string;
  merchantId: string;
  role: string;
  permissions: string[];
  warehouseScopes: string[];
  storeScopes: string[];
}

const actors: Record<string, ActorSpec> = {
  owner: {
    id: randomUUID(),
    sessionId: randomUUID(),
    merchantId: SHOP,
    role: 'OWNER',
    permissions: ['claim:verify_submit', 'shipment:receive_return', 'iam:shop_config'],
    warehouseScopes: ['*'],
    storeScopes: ['*'],
  },
  accountantWhA: {
    id: randomUUID(),
    sessionId: randomUUID(),
    merchantId: SHOP,
    role: 'ACCOUNTANT',
    permissions: ['claim:verify_submit'],
    warehouseScopes: [WH_A],
    storeScopes: [BR_A],
  },
  accountantTenantWide: {
    id: randomUUID(),
    sessionId: randomUUID(),
    merchantId: SHOP,
    role: 'ACCOUNTANT',
    permissions: ['claim:verify_submit', 'search:tenant_wide'],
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
  foreignOwner: {
    id: randomUUID(),
    sessionId: randomUUID(),
    merchantId: OTHER_SHOP,
    role: 'OWNER',
    permissions: ['claim:verify_submit', 'shipment:receive_return', 'iam:shop_config'],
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

let app: NestExpressApplication;
const objects = new Map<string, Buffer>();
const attachments: any[] = [];
const intents: any[] = [];
const audits: any[] = [];
let putCalls = 0;

function matchLoc(rows: { id: string; code: string; merchant_id: string }[], where: any) {
  const or: any[] = where.OR ?? [];
  for (const clause of or) {
    if ('id' in clause) {
      const vals = typeof clause.id === 'string' ? [clause.id] : (clause.id?.in ?? []);
      for (const v of vals) {
        if (!isUuid(v)) throw Error('P2023');
      }
    }
  }
  return rows.filter((row) => {
    if (row.merchant_id !== where.merchant_id) return false;
    if (or.length === 0) return true;
    return or.some((clause) => {
      if ('id' in clause) {
        const vals = typeof clause.id === 'string' ? [clause.id] : (clause.id?.in ?? []);
        return vals.includes(row.id);
      }
      if ('code' in clause) {
        const vals = typeof clause.code === 'string' ? [clause.code] : (clause.code?.in ?? []);
        return vals.includes(row.code);
      }
      return false;
    });
  });
}

function findActorById(id: string | undefined, merchantId: string | undefined) {
  return Object.values(actors).find((a) => a.id === id && a.merchantId === merchantId);
}

before(async () => {
  const prisma = {
    deviceSession: {
      findFirst: async ({ where }: any) => {
        const a = findActorById(where.user_id, where.merchant_id);
        return a && a.sessionId === where.id ? { id: a.sessionId } : null;
      },
    },
    user: {
      findFirst: async ({ where }: any) => {
        const a = findActorById(where.id, where.merchant_id);
        return a
          ? {
              status: 'active',
              role: a.role,
              custom_role_id: null,
              warehouse_scopes: a.warehouseScopes,
              store_scopes: a.storeScopes,
            }
          : null;
      },
    },
    warehouse: {
      findFirst: async ({ where }: any) => matchLoc(warehouses, where)[0] ?? null,
      findMany: async ({ where }: any) => matchLoc(warehouses, where),
    },
    branch: {
      findFirst: async ({ where }: any) => matchLoc(branches, where)[0] ?? null,
      findMany: async ({ where }: any) => matchLoc(branches, where),
    },
    claim: {
      findFirst: async ({ where }: any) =>
        claims.find(
          (c) =>
            c.id === where.id &&
            c.merchant_id === where.merchant_id &&
            (!where.shipment?.merchant_id || c.shipment.merchant_id === where.shipment.merchant_id)
        ) ?? null,
    },
    returnRecord: {
      findFirst: async ({ where }: any) => {
        if (where.merchant_id !== SHOP) return null;
        const matches = (where.OR ?? []).some(
          (clause: any) => clause.id === CLAIM_A || clause.tracking_code === CLAIM_A
        );
        return matches
          ? {
              id: CLAIM_A,
              tracking_code: CLAIM_A,
              return_warehouse_id: WH_A,
              shipment: { branch_id: BR_A },
            }
          : null;
      },
    },
    attachmentOrphanCleanup: {
      create: async ({ data }: any) => {
        const row = { id: randomUUID(), ...data };
        intents.push(row);
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        const row = intents.find(
          (r) =>
            r.id === where.id &&
            r.merchant_id === where.merchant_id &&
            (!where.status || r.status === where.status)
        );
        if (row) Object.assign(row, data);
        return { count: row ? 1 : 0 };
      },
    },
    attachment: {
      create: async ({ data }: any) => {
        const unknown = Object.keys(data).filter((k) => !ATTACHMENT_COLUMNS.includes(k));
        if (unknown.length) throw Error(`Unknown argument ${unknown[0]}`);
        const row = { ...data, created_at: new Date(), updated_at: new Date() };
        attachments.push(row);
        return row;
      },
      count: async ({ where }: any) =>
        attachments.filter(
          (a) =>
            a.merchant_id === where.merchant_id &&
            a.entity_type === where.entity_type &&
            a.status === where.status
        ).length,
      findMany: async ({ where }: any) =>
        attachments.filter(
          (a) =>
            a.merchant_id === where.merchant_id &&
            a.entity_type === where.entity_type &&
            a.status === where.status
        ),
      findFirst: async ({ where }: any) =>
        attachments.find(
          (a) =>
            a.id === where.id &&
            a.merchant_id === where.merchant_id &&
            a.entity_type === where.entity_type &&
            (typeof where.status === 'string'
              ? a.status === where.status
              : (where.status?.in ?? []).includes(a.status))
        ) ?? null,
    },
    auditLog: {
      create: async ({ data }: any) => {
        audits.push(data);
      },
    },
    $queryRaw: async (query: TemplateStringsArray, merchant: string, key?: string) =>
      query.join('').includes('FROM merchants')
        ? [{ id: merchant }]
        : intents.filter((r) => r.merchant_id === merchant && r.idempotency_key === key),
    $executeRaw: async (query: TemplateStringsArray, ...args: string[]) => {
      const [first, second, , fourth] = args;
      const id = args.at(-1);
      const row = intents.find((i) => i.id === id && i.merchant_id === args.at(-2));
      if (!row) return 0;
      if (query.join('').includes('SET idempotency_key'))
        Object.assign(row, { idempotency_key: first, request_hash: second });
      else if (query.join('').includes('SET result')) row.result = JSON.parse(first);
      else if (fourth && ['PENDING', 'ORPHANED'].includes(row.status))
        Object.assign(row, { status: first, error_code: second });
      return 1;
    },
    $transaction: async (fn: any) => fn(prisma),
    get extended() {
      return prisma;
    },
  };

  const storage = {
    putObject: async (key: string, bytes: Buffer) => {
      putCalls += 1;
      objects.set(key, bytes);
    },
    deleteObject: async (key: string) => {
      objects.delete(key);
    },
    readPrivateObject: async (key: string) => objects.get(key) ?? null,
  };

  const rbac = {
    getActorPermissions: async (actor: ActorContext) => {
      const a = findActorById(actor.userId, actor.merchantId);
      return a?.permissions ?? [];
    },
    lockAndAuthorizeActor: async (_tx: unknown, actor: ActorContext) => {
      const a = findActorById(actor.userId, actor.merchantId);
      return { actorSnapshot: actor, permSet: new Set(a?.permissions ?? []) };
    },
  };

  const mod = await Test.createTestingModule({
    controllers: [AttachmentsController],
    providers: [
      AttachmentsService,
      AttachmentReadService,
      AttachmentDeleteService,
      { provide: PrismaService, useValue: prisma },
      { provide: StorageService, useValue: storage },
      { provide: RbacService, useValue: rbac },
      {
        provide: APP_CONFIG,
        useValue: {
          S3_BUCKET: 'test-bucket',
          ATTACHMENT_DEFAULT_RETENTION_DAYS: 90,
          MAX_ATTACHMENT_SIZE_BYTES: 4096,
        },
      },
    ],
  })
    .overrideGuard(RbacSeedGuard)
    .useValue({ canActivate: () => true })
    .overrideGuard(SessionGuard)
    .useValue({ canActivate: () => true })
    .overrideGuard(PermissionsGuard)
    .useValue({ canActivate: () => true })
    .compile();

  app = mod.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 4096);
  app.use((req: any, _res: any, next: () => void) => {
    const key = req.headers['x-test-actor'] as string | undefined;
    const spec = key ? actors[key] : undefined;
    if (spec) {
      req.actorContext = {
        merchantId: spec.merchantId,
        userId: spec.id,
        sessionId: spec.sessionId,
        role: spec.role,
      } satisfies ActorContext;
    }
    if (req.headers['x-correlation-id']) {
      req.correlationId = req.headers['x-correlation-id'];
    }
    next();
  });
  await app.init();
});

after(async () => {
  await app?.close();
});

const postUpload = (
  actorKey: string,
  payload: Record<string, unknown>,
  idempotencyKey?: string
) => {
  const correlationId = randomUUID();
  const req = request(app.getHttpServer())
    .post('/api/v1/attachments/upload')
    .set('x-test-actor', actorKey)
    .set('x-correlation-id', correlationId);
  if (idempotencyKey) req.set('Idempotency-Key', idempotencyKey);
  return { correlationId, req: req.send(payload) };
};

test('HTTP AC-COM-06-A2c1 same-tenant scoped ACCOUNTANT uploads CLAIM JPEG and WebP with canonical 201 envelope', async () => {
  const sum = createHash('sha256').update(jpeg).digest('hex');
  const { correlationId, req } = postUpload('accountantWhA', {
    file_name: 'claim-photo.JPG',
    mime_type: ' IMAGE/JPEG ',
    entity_type: 'CLAIM',
    entity_id: CLAIM_A.toUpperCase(),
    checksum_sha256: sum,
    content_base64: jpeg.toString('base64'),
  });
  const res = await req.expect(201);
  assert.equal(res.body.success, true);
  assert.equal(res.body.meta.correlation_id, correlationId);
  assert.equal(res.body.data.entity_type, 'CLAIM');
  assert.equal(res.body.data.entity_id, CLAIM_A);
  assert.equal(res.body.data.mime_type, 'image/jpeg');
  assert.equal(res.body.data.warehouse_id, WH_A);
  assert.equal(res.body.data.branch_id, BR_A);
  assert.equal(res.body.data.checksum_sha256, sum);

  // Uploaded CLAIM attachment is NEVER exposed by existing RETURN read, download, or delete routes.
  const claimAttachmentId = res.body.data.id as string;
  const listRes = await request(app.getHttpServer())
    .get('/api/v1/attachments')
    .set('x-test-actor', 'owner')
    .expect(200);
  assert.equal(
    listRes.body.data.some((row: any) => row.id === claimAttachmentId),
    false
  );
  await request(app.getHttpServer())
    .get(`/api/v1/attachments/${claimAttachmentId}`)
    .set('x-test-actor', 'owner')
    .expect(404);
  await request(app.getHttpServer())
    .get(`/api/v1/attachments/${claimAttachmentId}/download`)
    .set('x-test-actor', 'owner')
    .expect(404);
  await request(app.getHttpServer())
    .delete(`/api/v1/attachments/${claimAttachmentId}`)
    .set('x-test-actor', 'owner')
    .send({ confirm: true })
    .expect(404);
});

test('HTTP AC-COM-06-A2c1 enforces permission denial (403 FORBIDDEN), warehouse/branch scope (403 SCOPE_FORBIDDEN), and foreign tenant (400 VALIDATION_ERROR)', async () => {
  const basePayload = {
    file_name: 'proof.webp',
    mime_type: 'image/webp',
    entity_type: 'CLAIM',
    entity_id: CLAIM_A,
    content_base64: webp().toString('base64'),
  };

  // WAREHOUSE lacks claim:verify_submit -> 403 FORBIDDEN
  const denied = await postUpload('warehouseOnly', basePayload).req.expect(403);
  assert.equal(denied.body.error.code, 'FORBIDDEN');
  assert.ok(denied.body.meta.correlation_id);

  // ACCOUNTANT scoped to WH_A/BR_A denied on CLAIM_B (WH_B/BR_B) -> 403 SCOPE_FORBIDDEN
  const outOfScope = await postUpload('accountantWhA', {
    ...basePayload,
    entity_id: CLAIM_B,
  }).req.expect(403);
  assert.equal(outOfScope.body.error.code, 'SCOPE_FORBIDDEN');

  // search:tenant_wide does not widen CLAIM upload write scope -> 403 SCOPE_FORBIDDEN
  const tenantWideDenied = await postUpload('accountantTenantWide', {
    ...basePayload,
    entity_id: CLAIM_B,
  }).req.expect(403);
  assert.equal(tenantWideDenied.body.error.code, 'SCOPE_FORBIDDEN');

  // Foreign tenant claim -> 400 VALIDATION_ERROR
  const foreign = await postUpload('owner', {
    ...basePayload,
    entity_id: FOREIGN_CLAIM,
  }).req.expect(400);
  assert.equal(foreign.body.error.code, 'VALIDATION_ERROR');

  // Foreign actor targeting SHOP's claim -> 400 VALIDATION_ERROR
  const crossTenant = await postUpload('foreignOwner', basePayload).req.expect(400);
  assert.equal(crossTenant.body.error.code, 'VALIDATION_ERROR');

  // Non-UUID claim entity_id and unsupported entity_type -> 400 VALIDATION_ERROR
  const badId = await postUpload('owner', { ...basePayload, entity_id: 'NOT-A-UUID' }).req.expect(
    400
  );
  assert.equal(badId.body.error.code, 'VALIDATION_ERROR');
  const deferred = await postUpload('owner', {
    ...basePayload,
    entity_type: 'DISCREPANCY',
  }).req.expect(400);
  assert.equal(deferred.body.error.code, 'VALIDATION_ERROR');
});

test('HTTP AC-COM-06-A2c1 stable retry and preserved RETURN idempotency with same key and overlapping entity_id', async () => {
  const beforePuts = putCalls;
  const returnPayload = {
    file_name: 'overlap.png',
    mime_type: 'image/png',
    entity_type: 'RETURN',
    entity_id: CLAIM_A,
    content_base64: png.toString('base64'),
  };
  const claimPayload = { ...returnPayload, entity_type: 'CLAIM' };

  // RETURN upload commits with key 'http-overlap-key'
  const ret1 = await postUpload('owner', returnPayload, 'http-overlap-key').req.expect(201);
  assert.equal(ret1.body.data.entity_type, 'RETURN');
  assert.equal(putCalls, beforePuts + 1);

  // Same actor presents same key + overlapping entity_id for CLAIM -> 409 IDEMPOTENCY_CONFLICT
  const conflict = await postUpload('owner', claimPayload, 'http-overlap-key').req.expect(409);
  assert.equal(conflict.body.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(putCalls, beforePuts + 1);

  // RETURN replay with the original key still returns the original RETURN attachment
  const retReplay = await postUpload('owner', returnPayload, 'http-overlap-key').req.expect(201);
  assert.deepEqual(retReplay.body.data, ret1.body.data);
  assert.equal(putCalls, beforePuts + 1);

  // CLAIM upload with its own key commits and replays stably without a second S3 put
  const clm1 = await postUpload('owner', claimPayload, 'http-claim-key').req.expect(201);
  assert.equal(clm1.body.data.entity_type, 'CLAIM');
  assert.equal(clm1.body.data.entity_id, CLAIM_A);
  assert.equal(putCalls, beforePuts + 2);

  const clmReplay = await postUpload('owner', claimPayload, 'http-claim-key').req.expect(201);
  assert.deepEqual(clmReplay.body.data, clm1.body.data);
  assert.equal(putCalls, beforePuts + 2);
});
