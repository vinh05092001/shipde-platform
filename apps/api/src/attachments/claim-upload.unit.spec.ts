import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUuid } from '../branches/branches.service';
import { type UploadAttachmentDto, validateUploadAttachmentDto } from './attachments.dto';
import { AttachmentsService } from './attachments.service';
import { jpeg, webp } from './format.unit-support';
import { ATTACHMENT_COLUMNS, png, UPLOAD_CORRELATION } from './upload.unit-support';

const SHOP = '1a1b1c1d-1e1f-4a1b-8c1d-1e1f2a2b2c2d';
const OTHER_SHOP = '2a2b2c2d-2e2f-4a2b-8c2d-2e2f3a3b3c3d';
const WH_A = '3a3b3c3d-3e3f-4a3b-8c3d-3e3f4a4b4c4d';
const WH_B = '4a4b4c4d-4e4f-4a4b-8c4d-4e4f5a5b5c5d';
const BR_A = '5a5b5c5d-5e5f-4a5b-8c5d-5e5f6a6b6c6d';
const BR_B = '6a6b6c6d-6e6f-4a6b-8c6d-6e6f7a7b7c7d';
const CLAIM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FOREIGN_CLAIM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

interface ClaimFixtureOptions {
  role?: string;
  customRoleId?: string;
  userStatus?: string;
  sessionActive?: boolean;
  permissions?: string[];
  warehouseScopes?: string[];
  storeScopes?: string[];
  claimWarehouseId?: string | null;
  claimBranchId?: string | null;
  shipmentWarehouseId?: string | null;
  shipmentBranchId?: string | null;
  shipmentMerchantId?: string;
  hasReturnWithClaimId?: boolean;
}

function claimBody(changes: Partial<UploadAttachmentDto> = {}): UploadAttachmentDto {
  return {
    file_name: 'claim_damage.png',
    mime_type: 'image/png',
    entity_type: 'CLAIM',
    entity_id: CLAIM_ID,
    content_base64: png.toString('base64'),
    ...changes,
  };
}

function claimFixture(opts: ClaimFixtureOptions = {}) {
  const userId = randomUUID();
  const sessionId = randomUUID();
  const role = opts.role ?? 'ACCOUNTANT';
  const actor: ActorContext = {
    merchantId: SHOP,
    userId,
    sessionId,
    role,
    customRoleId: opts.customRoleId,
  };

  const warehouses = [
    { id: WH_A, code: 'WH-HN', merchant_id: SHOP },
    { id: WH_B, code: 'WH-HCM', merchant_id: SHOP },
    { id: randomUUID(), code: 'WH-OTHER', merchant_id: OTHER_SHOP },
  ];
  const branches = [
    { id: BR_A, code: 'BR-HN', merchant_id: SHOP },
    { id: BR_B, code: 'BR-HCM', merchant_id: SHOP },
    { id: randomUUID(), code: 'BR-OTHER', merchant_id: OTHER_SHOP },
  ];

  const claimRow = {
    id: CLAIM_ID,
    merchant_id: SHOP,
    warehouse_id: opts.claimWarehouseId === undefined ? WH_A : opts.claimWarehouseId,
    branch_id: opts.claimBranchId === undefined ? BR_A : opts.claimBranchId,
    shipment: {
      id: randomUUID(),
      merchant_id: opts.shipmentMerchantId ?? SHOP,
      warehouse_id: opts.shipmentWarehouseId === undefined ? WH_A : opts.shipmentWarehouseId,
      branch_id: opts.shipmentBranchId === undefined ? BR_A : opts.shipmentBranchId,
    },
  };
  const foreignClaimRow = {
    id: FOREIGN_CLAIM_ID,
    merchant_id: OTHER_SHOP,
    warehouse_id: null,
    branch_id: null,
    shipment: {
      id: randomUUID(),
      merchant_id: OTHER_SHOP,
      warehouse_id: null,
      branch_id: null,
    },
  };
  const claims = [claimRow, foreignClaimRow];

  const objects = new Map<string, Buffer>();
  const audits: any[] = [];
  const attachments: any[] = [];
  const intents: any[] = [];
  const createData: any[] = [];
  let claimLookupCount = 0;

  const storage = {
    putObject: async (key: string, bytes: Buffer) => {
      objects.set(key, bytes);
    },
    deleteObject: async (key: string) => {
      objects.delete(key);
    },
  };

  const matchLoc = (rows: { id: string; code: string; merchant_id: string }[], where: any) => {
    const merchant = where.merchant_id;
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
      if (row.merchant_id !== merchant) return false;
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
  };

  const prisma = {
    deviceSession: {
      findFirst: async ({ where }: any) =>
        (opts.sessionActive ?? true) &&
        where.id === sessionId &&
        where.user_id === userId &&
        where.merchant_id === SHOP
          ? { id: sessionId }
          : null,
    },
    user: {
      findFirst: async ({ where }: any) =>
        where.id === userId && where.merchant_id === SHOP
          ? {
              status: opts.userStatus ?? 'active',
              role,
              custom_role_id: opts.customRoleId ?? null,
              warehouse_scopes: opts.warehouseScopes ?? [WH_A],
              store_scopes: opts.storeScopes ?? [BR_A],
            }
          : null,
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
      findFirst: async ({ where }: any) => {
        claimLookupCount += 1;
        return (
          claims.find(
            (c) =>
              c.id === where.id &&
              c.merchant_id === where.merchant_id &&
              (!where.shipment?.merchant_id ||
                c.shipment.merchant_id === where.shipment.merchant_id)
          ) ?? null
        );
      },
    },
    returnRecord: {
      findFirst: async ({ where }: any) => {
        if (!opts.hasReturnWithClaimId || where.merchant_id !== SHOP) return null;
        const matches = (where.OR ?? []).some(
          (clause: any) => clause.id === CLAIM_ID || clause.tracking_code === CLAIM_ID
        );
        return matches
          ? {
              id: CLAIM_ID,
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
        if (unknown.length)
          throw Error(`Unknown argument \`${unknown[0]}\` (PrismaClientValidationError)`);
        createData.push(data);
        const row = { ...data, created_at: new Date(), updated_at: new Date() };
        attachments.push(row);
        return row;
      },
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
  };

  const permissions = opts.permissions ?? ['claim:verify_submit'];
  const service = new AttachmentsService(
    prisma as never,
    storage as never,
    { S3_BUCKET: 'test', ATTACHMENT_DEFAULT_RETENTION_DAYS: 90 } as never,
    { getActorPermissions: async () => permissions } as never
  );

  const upload = (dto: UploadAttachmentDto = claimBody(), key?: string, bytes: Buffer = png) =>
    service.uploadAttachment(actor, dto, bytes, '127.0.0.1', UPLOAD_CORRELATION, key);
  const counts = () => [intents.length, objects.size, attachments.length, audits.length];

  return {
    upload,
    counts,
    objects,
    storage,
    audits,
    attachments,
    intents,
    createData,
    claimRow,
    getClaimLookupCount: () => claimLookupCount,
  };
}

test('AC-COM-06-A2c1 DTO accepts CLAIM for PNG, JPEG and WebP and rejects non-UUID or deferred entities', () => {
  const validFormats: [string, string, Buffer][] = [
    ['image/png', 'claim.png', png],
    [' IMAGE/JPEG ', 'claim.JPG', jpeg],
    ['image/webp', 'claim.webp', webp()],
  ];
  for (const [mime_type, file_name, bytes] of validFormats) {
    const res = validateUploadAttachmentDto(
      claimBody({
        entity_type: ' claim ',
        entity_id: CLAIM_ID.toUpperCase(),
        mime_type,
        file_name,
        content_base64: bytes.toString('base64'),
      }),
      1024
    );
    assert.equal(res.valid, true, mime_type);
  }

  const badClaimId = validateUploadAttachmentDto(claimBody({ entity_id: 'CLM-NOT-A-UUID' }), 1024);
  assert.equal(badClaimId.valid, false);
  assert.equal(badClaimId.errorCode, 'VALIDATION_ERROR');
  assert.equal(badClaimId.fields?.[0].field, 'entity_id');

  for (const entity_type of ['SHOP', 'GENERAL']) {
    const res = validateUploadAttachmentDto(claimBody({ entity_type }), 1024);
    assert.equal(res.valid, false, entity_type);
    assert.equal(res.errorCode, 'VALIDATION_ERROR');
    assert.equal(res.fields?.[0].field, 'entity_type');
    assert.equal(res.fields?.[0].code, 'INVALID_ENTITY_TYPE');
  }

  const pdf = validateUploadAttachmentDto(
    claimBody({
      file_name: 'claim.pdf',
      mime_type: 'application/pdf',
      content_base64: Buffer.from('%PDF-1.4').toString('base64'),
    }),
    1024
  );
  assert.equal(pdf.valid, false);
  assert.equal(pdf.errorCode, 'INVALID_FILE_TYPE');
});

test('AC-COM-06-A2c1 same-tenant authorized actor uploads CLAIM image with explicit claim scope and audit', async () => {
  const f = claimFixture({
    claimWarehouseId: 'WH-HN',
    claimBranchId: null,
    shipmentWarehouseId: WH_A,
    shipmentBranchId: 'BR-HN',
  });
  const bytes = webp();
  const sum = createHash('sha256').update(bytes).digest('hex');
  const result = await f.upload(
    claimBody({
      entity_type: ' claim ',
      entity_id: CLAIM_ID.toUpperCase(),
      file_name: 'damage.webp',
      mime_type: ' IMAGE/WEBP ',
      content_base64: bytes.toString('base64'),
      checksum_sha256: sum,
    }),
    undefined,
    bytes
  );

  assert.equal(result.entity_type, 'CLAIM');
  assert.equal(result.entity_id, CLAIM_ID);
  assert.equal(result.mime_type, 'image/webp');
  assert.equal(result.checksum_sha256, sum);
  assert.equal(result.warehouse_id, WH_A);
  assert.equal(result.branch_id, BR_A);
  assert.equal(result.status, 'ACTIVE');
  assert.deepEqual(f.objects.get(result.storage_key), bytes);
  assert.deepEqual(f.counts(), [1, 1, 1, 1]);
  assert.equal(f.audits[0].action, 'ATTACHMENT_UPLOADED');
  assert.equal(f.audits[0].new_value.entity_type, 'CLAIM');
  assert.equal(f.audits[0].new_value.warehouse_id, WH_A);
  assert.equal(f.audits[0].new_value.branch_id, BR_A);
});

test('AC-COM-06-A2c1 permission denial refuses before claim lookup or storage', async () => {
  for (const permissions of [['shipment:receive_return'], ['iam:shop_config'], []]) {
    const f = claimFixture({
      role: 'WAREHOUSE',
      permissions,
      warehouseScopes: ['*'],
      storeScopes: ['*'],
    });
    await assert.rejects(
      f.upload(),
      (e: unknown) =>
        e instanceof CanonicalApiException && e.getStatus() === 403 && e.code === 'FORBIDDEN'
    );
    assert.equal(f.getClaimLookupCount(), 0);
    assert.deepEqual(f.counts(), [0, 0, 0, 0]);
  }

  const revoked = claimFixture({ sessionActive: false });
  await assert.rejects(
    revoked.upload(),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 401 && e.code === 'SESSION_INVALID'
  );
  assert.equal(revoked.getClaimLookupCount(), 0);
});

test('AC-COM-06-A2c1 enforces warehouse/branch write scope on both claim and shipment (tenant-wide search never widens write)', async () => {
  // Shipment warehouse out of scope
  const badShipWh = claimFixture({
    claimWarehouseId: WH_A,
    shipmentWarehouseId: WH_B,
    warehouseScopes: [WH_A],
    storeScopes: [BR_A],
  });
  await assert.rejects(
    badShipWh.upload(),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 403 && e.code === 'SCOPE_FORBIDDEN'
  );

  // Claim own branch out of scope even when shipment is in scope
  const badClaimBr = claimFixture({
    claimWarehouseId: WH_A,
    claimBranchId: BR_B,
    shipmentWarehouseId: WH_A,
    shipmentBranchId: BR_A,
    warehouseScopes: [WH_A],
    storeScopes: [BR_A],
  });
  await assert.rejects(
    badClaimBr.upload(),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 403 && e.code === 'SCOPE_FORBIDDEN'
  );

  // search:tenant_wide never grants write access
  const tenantWide = claimFixture({
    permissions: ['claim:verify_submit', 'search:tenant_wide'],
    claimWarehouseId: WH_B,
    shipmentWarehouseId: WH_B,
    warehouseScopes: [WH_A],
    storeScopes: [BR_A],
  });
  await assert.rejects(
    tenantWide.upload(),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 403 && e.code === 'SCOPE_FORBIDDEN'
  );

  // Empty scopes fail closed
  const emptyScopes = claimFixture({ warehouseScopes: [], storeScopes: [] });
  await assert.rejects(
    emptyScopes.upload(),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 403 && e.code === 'SCOPE_FORBIDDEN'
  );

  // Unscoped shipment denied for non-wildcard actor, allowed for OWNER
  const unscopedRestricted = claimFixture({
    claimWarehouseId: null,
    claimBranchId: null,
    shipmentWarehouseId: null,
    shipmentBranchId: null,
    warehouseScopes: [WH_A],
    storeScopes: [BR_A],
  });
  await assert.rejects(
    unscopedRestricted.upload(),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 403 && e.code === 'SCOPE_FORBIDDEN'
  );

  const unscopedOwner = claimFixture({
    role: 'OWNER',
    claimWarehouseId: null,
    claimBranchId: null,
    shipmentWarehouseId: null,
    shipmentBranchId: null,
    warehouseScopes: ['*'],
    storeScopes: ['*'],
  });
  const ownerRes = await unscopedOwner.upload();
  assert.equal(ownerRes.entity_type, 'CLAIM');
  assert.equal(ownerRes.warehouse_id, null);
  assert.equal(ownerRes.branch_id, null);

  // Requested warehouse mismatch rejected with 400; out-of-scope requested warehouse rejected with 403
  const mismatch = claimFixture({ warehouseScopes: ['*'], storeScopes: ['*'] });
  await assert.rejects(
    mismatch.upload(claimBody({ warehouse_id: 'WH-HCM' })),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 400 && e.code === 'VALIDATION_ERROR'
  );

  const outOfScopeReq = claimFixture({
    claimWarehouseId: null,
    shipmentWarehouseId: null,
    claimBranchId: BR_A,
    shipmentBranchId: BR_A,
    warehouseScopes: [WH_A],
    storeScopes: [BR_A],
  });
  await assert.rejects(
    outOfScopeReq.upload(claimBody({ warehouse_id: 'WH-HCM' })),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 403 && e.code === 'SCOPE_FORBIDDEN'
  );
});

test('AC-COM-06-A2c1 foreign tenant claim or foreign shipment returns 400 VALIDATION_ERROR without writes', async () => {
  const f = claimFixture({ role: 'OWNER', warehouseScopes: ['*'], storeScopes: ['*'] });
  await assert.rejects(
    f.upload(claimBody({ entity_id: FOREIGN_CLAIM_ID })),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 400 && e.code === 'VALIDATION_ERROR'
  );
  assert.deepEqual(f.counts(), [0, 0, 0, 0]);

  const foreignShip = claimFixture({
    role: 'OWNER',
    shipmentMerchantId: OTHER_SHOP,
    warehouseScopes: ['*'],
    storeScopes: ['*'],
  });
  await assert.rejects(
    foreignShip.upload(),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 400 && e.code === 'VALIDATION_ERROR'
  );
  assert.deepEqual(foreignShip.counts(), [0, 0, 0, 0]);
});

test('AC-COM-06-A2c1 stable CLAIM retry and RETURN idempotency preservation with overlapping entity_id', async (t) => {
  const f = claimFixture({
    role: 'OWNER',
    permissions: ['claim:verify_submit', 'shipment:receive_return'],
    warehouseScopes: ['*'],
    storeScopes: ['*'],
    hasReturnWithClaimId: true,
  });
  const put = t.mock.method(f.storage, 'putObject');

  // 1. Stable CLAIM retry
  const firstClaim = await f.upload(claimBody(), 'claim-key-1');
  assert.equal(firstClaim.entity_type, 'CLAIM');
  assert.equal(firstClaim.entity_id, CLAIM_ID);
  const replayClaim = await f.upload(claimBody(), 'claim-key-1');
  assert.deepEqual(replayClaim, firstClaim);
  assert.equal(put.mock.callCount(), 1);
  assert.deepEqual(f.counts(), [1, 1, 1, 1]);

  // 2. Overlapping entity_id: RETURN first with key 'overlap-key', then CLAIM with same key -> 409; RETURN replay preserved
  const returnDto: UploadAttachmentDto = {
    file_name: 'overlap.png',
    mime_type: 'image/png',
    entity_type: 'RETURN',
    entity_id: CLAIM_ID,
    content_base64: png.toString('base64'),
  };
  const claimOverlapDto: UploadAttachmentDto = {
    ...returnDto,
    entity_type: 'CLAIM',
  };

  const firstReturn = await f.upload(returnDto, 'overlap-key');
  assert.equal(firstReturn.entity_type, 'RETURN');
  assert.equal(firstReturn.entity_id, CLAIM_ID);

  await assert.rejects(
    f.upload(claimOverlapDto, 'overlap-key'),
    (e: unknown) =>
      e instanceof CanonicalApiException &&
      e.getStatus() === 409 &&
      e.code === 'IDEMPOTENCY_CONFLICT'
  );
  // Original RETURN replay is completely preserved
  const replayReturn = await f.upload({ ...returnDto }, 'overlap-key');
  assert.deepEqual(replayReturn, firstReturn);
  assert.equal(put.mock.callCount(), 2);

  // 3. Reverse direction: CLAIM key cannot be hijacked by RETURN with overlapping entity_id
  await assert.rejects(
    f.upload({ ...claimBody(), entity_type: 'RETURN' }, 'claim-key-1'),
    (e: unknown) =>
      e instanceof CanonicalApiException &&
      e.getStatus() === 409 &&
      e.code === 'IDEMPOTENCY_CONFLICT'
  );
  assert.deepEqual(await f.upload(claimBody(), 'claim-key-1'), firstClaim);
  assert.equal(put.mock.callCount(), 2);

  // 4. Scope change before CLAIM replay refuses with 403 SCOPE_FORBIDDEN
  f.claimRow.warehouse_id = WH_B;
  await assert.rejects(
    f.upload(claimBody(), 'claim-key-1'),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 403 && e.code === 'SCOPE_FORBIDDEN'
  );
  assert.equal(put.mock.callCount(), 2);
});

test('AC-COM-06-A2c1 CLAIM upload enforces checksum mismatch and storage failure idempotency', async (t) => {
  const f = claimFixture({ warehouseScopes: [WH_A, WH_B], storeScopes: [BR_A, BR_B] });
  await assert.rejects(
    f.upload(claimBody({ checksum_sha256: '0'.repeat(64) })),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 400 && e.code === 'CHECKSUM_MISMATCH'
  );
  assert.deepEqual(f.counts(), [0, 0, 0, 0]);

  const put = t.mock.method(f.storage, 'putObject', async () => {
    throw Error('storage timeout');
  });
  await assert.rejects(
    f.upload(claimBody(), 'claim-fail-key'),
    (e: unknown) =>
      e instanceof CanonicalApiException &&
      e.getStatus() === 503 &&
      e.code === 'STORAGE_UNAVAILABLE' &&
      e.retryable === true
  );
  await assert.rejects(
    f.upload(claimBody(), 'claim-fail-key'),
    (e: unknown) =>
      e instanceof CanonicalApiException &&
      e.getStatus() === 503 &&
      e.code === 'STORAGE_UNAVAILABLE' &&
      e.retryable === false &&
      /Idempotency-Key/.test(e.next_action ?? '')
  );
  assert.equal(put.mock.callCount(), 1);
  assert.equal(f.attachments.length, 0);
});

test('AC-COM-06-A2c1 claim explicit warehouse/branch takes precedence over shipment when both are in scope', async () => {
  const f = claimFixture({
    claimWarehouseId: WH_A,
    claimBranchId: BR_A,
    shipmentWarehouseId: WH_B,
    shipmentBranchId: BR_B,
    warehouseScopes: [WH_A, WH_B],
    storeScopes: [BR_A, BR_B],
  });
  const res = await f.upload(claimBody({ warehouse_id: 'WH-HN', branch_id: 'BR-HN' }));
  assert.equal(res.entity_type, 'CLAIM');
  assert.equal(res.warehouse_id, WH_A);
  assert.equal(res.branch_id, BR_A);
  assert.equal(f.audits[0].new_value.entity_type, 'CLAIM');
});

test('AC-COM-06-A2c1 CLAIM upload re-checks actor permission inside commit transaction and deletes orphan object on mid-upload revocation', async () => {
  const livePermissions = ['claim:verify_submit'];
  const f = claimFixture({
    claimWarehouseId: WH_A,
    claimBranchId: BR_A,
    warehouseScopes: [WH_A],
    storeScopes: [BR_A],
    permissions: livePermissions,
  });
  const put = f.storage.putObject;
  f.storage.putObject = async (key: string, bytes: Buffer) => {
    await put(key, bytes);
    // Simulate permission revoked after object write, before metadata commit
    livePermissions.length = 0;
  };
  await assert.rejects(
    f.upload(),
    (e: unknown) =>
      e instanceof CanonicalApiException && e.getStatus() === 403 && e.code === 'FORBIDDEN'
  );
  assert.equal(f.objects.size, 0);
  assert.equal(f.attachments.length, 0);
});
