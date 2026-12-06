import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { orderScopes } from '../orders/order-scope';
import { AttachmentReadService } from './attachment-read.service';
import { claimAttachmentRowInScope, claimAttachmentRowScopeWhere } from './claim-scope';
import { jpeg, webp } from './format.unit-support';
import { matches } from './read.unit-support';
import { png } from './upload.unit-support';

type Row = Record<string, any>;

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

const rejectsWith = (status: number, code: string) => (e: unknown) =>
  e instanceof CanonicalApiException && e.getStatus() === status && e.code === code;

function assertSafeError(err: unknown, forbiddenSubstrings: string[]) {
  assert.ok(err instanceof CanonicalApiException);
  const serialized = JSON.stringify(err.getResponse());
  for (const token of forbiddenSubstrings) {
    assert.equal(
      serialized.includes(token),
      false,
      `Canonical error leaked sensitive token: ${token}`
    );
  }
}

function claimReadFixture() {
  const actor: ActorContext = {
    merchantId: SHOP,
    userId: randomUUID(),
    sessionId: randomUUID(),
    role: 'ACCOUNTANT',
  };
  const liveUser = {
    merchant_id: SHOP,
    status: 'active',
    role: 'ACCOUNTANT',
    custom_role_id: null as string | null,
    warehouse_scopes: [WH_A] as string[],
    store_scopes: [BR_A] as string[],
  };
  let liveSession = true;
  let permissions = ['claim:verify_submit'];
  let tenantPinnedObserved = false;
  let storageReads = 0;
  let claimLookups = 0;
  let discrepancyLookups = 0;

  const warehouses = [
    { id: WH_A, code: 'WH-HN', merchant_id: SHOP },
    { id: WH_B, code: 'WH-HCM', merchant_id: SHOP },
  ];
  const branches = [
    { id: BR_A, code: 'BR-HN', merchant_id: SHOP },
    { id: BR_B, code: 'BR-HCM', merchant_id: SHOP },
  ];
  const claims: Row[] = [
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
      shipment: {
        id: randomUUID(),
        merchant_id: OTHER_SHOP,
        warehouse_id: null,
        branch_id: null,
      },
    },
  ];
  const discrepancies: Row[] = [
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
      shipment: {
        id: randomUUID(),
        merchant_id: OTHER_SHOP,
        warehouse_id: null,
        branch_id: null,
      },
    },
  ];
  const rows: Row[] = [];
  const audits: Row[] = [];
  const objects = new Map<string, Buffer>();

  const add = (
    changes: Row = {},
    opts: { merchantId?: string; bytes?: Buffer; putObject?: boolean } = {}
  ) => {
    const merchantId = opts.merchantId ?? SHOP;
    const bytes = opts.bytes ?? png;
    const id = (changes.id as string | undefined) ?? randomUUID();
    const sum = createHash('sha256').update(bytes).digest('hex');
    const row: Row = {
      id,
      merchant_id: merchantId,
      file_name: 'claim-proof.png',
      file_size: BigInt(bytes.length),
      mime_type: 'image/png',
      checksum_sha256: sum,
      storage_key: `merchants/${merchantId}/attachments/${id}/${sum.slice(0, 16)}.png`,
      storage_bucket: 'test',
      entity_type: 'CLAIM',
      entity_id: CLAIM_A,
      warehouse_id: WH_A,
      branch_id: BR_A,
      uploaded_by: actor.userId,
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
    if (opts.putObject !== false) {
      objects.set(row.storage_key, bytes);
    }
    return row;
  };

  const matchLocation = (list: { id: string; code: string; merchant_id: string }[], where: Row) =>
    list.filter((item) => {
      if (where.merchant_id && item.merchant_id !== where.merchant_id) return false;
      if (where.id?.in) return where.id.in.includes(item.id);
      if (where.OR) {
        return where.OR.some(
          (clause: Row) =>
            (clause.id?.in && clause.id.in.includes(item.id)) ||
            (clause.code?.in && clause.code.in.includes(item.code)) ||
            (typeof clause.id === 'string' && clause.id === item.id) ||
            (typeof clause.code === 'string' && clause.code === item.code)
        );
      }
      return true;
    });

  const tx = {
    deviceSession: {
      findFirst: async ({ where }: Row) =>
        liveSession &&
        where.id === actor.sessionId &&
        where.user_id === actor.userId &&
        where.merchant_id === actor.merchantId
          ? { id: actor.sessionId }
          : null,
    },
    user: {
      findFirst: async ({ where }: Row) =>
        where.id === actor.userId && where.merchant_id === SHOP ? { ...liveUser } : null,
    },
    warehouse: {
      findMany: async ({ where }: Row) => matchLocation(warehouses, where),
    },
    branch: {
      findMany: async ({ where }: Row) => matchLocation(branches, where),
    },
    claim: {
      findFirst: async ({ where }: Row) => {
        claimLookups++;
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
    discrepancy: {
      findFirst: async ({ where }: Row) => {
        discrepancyLookups++;
        return (
          discrepancies.find(
            (d) =>
              d.id === where.id &&
              d.merchant_id === where.merchant_id &&
              (!where.shipment?.merchant_id ||
                d.shipment.merchant_id === where.shipment.merchant_id)
          ) ?? null
        );
      },
    },
    attachment: {
      findFirst: async ({ where }: Row) => rows.find((r) => matches(r, where)) ?? null,
      count: async ({ where }: Row) => rows.filter((r) => matches(r, where)).length,
      findMany: async ({ where, orderBy, skip = 0, take = 20 }: Row) =>
        rows
          .filter((r) => matches(r, where))
          .sort((a, b) => {
            if (orderBy?.[0]?.created_at === 'desc') {
              const dt = b.created_at.getTime() - a.created_at.getTime();
              return dt !== 0 ? dt : String(b.id).localeCompare(String(a.id));
            }
            return 0;
          })
          .slice(skip, skip + take),
    },
  };

  const prisma = {
    $transaction: async (fn: (client: typeof tx) => unknown, options?: Row) => {
      assert.equal(options?.isolationLevel, 'RepeatableRead');
      return fn(tx);
    },
    auditLog: {
      create: async ({ data }: Row) => {
        audits.push(data);
        return data;
      },
    },
  };

  const storage = {
    readPrivateObject: async (key: string, maxBytes: number) => {
      storageReads++;
      const bytes = objects.get(key);
      return bytes && bytes.length <= maxBytes ? bytes : null;
    },
  };

  const rbac = {
    getActorPermissions: async (
      _actor: ActorContext,
      client: unknown,
      opts?: { tenantPinned?: boolean }
    ) => {
      assert.equal(client, tx, 'permissions must be read inside the RepeatableRead snapshot');
      tenantPinnedObserved = opts?.tenantPinned === true;
      return [...permissions];
    },
  };

  const service = new AttachmentReadService(prisma as never, storage as never, rbac as never, {
    S3_BUCKET: 'test',
  });

  return {
    actor,
    liveUser,
    claims,
    discrepancies,
    warehouses,
    branches,
    rows,
    audits,
    objects,
    storage,
    tx,
    service,
    add,
    setPermissions: (next: string[]) => {
      permissions = next;
    },
    setLiveSession: (next: boolean) => {
      liveSession = next;
    },
    getTenantPinnedObserved: () => tenantPinnedObserved,
    getStorageReads: () => storageReads,
    getClaimLookups: () => claimLookups,
    getDiscrepancyLookups: () => discrepancyLookups,
  };
}

test('AC-COM-06-31 lists, reads metadata and downloads PNG/JPEG/WebP CLAIM attachments in scope with audit', async () => {
  const f = claimReadFixture();
  const pngRow = f.add({ file_name: 'a.png', mime_type: 'image/png' }, { bytes: png });
  const jpgRow = f.add({ file_name: 'b.jpg', mime_type: 'image/jpeg' }, { bytes: jpeg });
  const webpBytes = webp();
  const webpRow = f.add(
    { file_name: 'c.webp', mime_type: 'image/webp', metadata: { scan_status: 'CLEAN' } },
    { bytes: webpBytes }
  );
  // Excluded rows: out-of-scope row on same claim, inactive rows, other claim, RETURN, foreign tenant
  f.add({ warehouse_id: WH_B, branch_id: BR_B });
  f.add({ status: 'DELETED', deleted_at: new Date() });
  f.add({ status: 'PURGING' });
  f.add({ status: 'ARCHIVED' });
  f.add({ status: 'ACTIVE', deleted_at: new Date() });
  f.add({ entity_id: CLAIM_B });
  f.add({ entity_type: 'RETURN', entity_id: CLAIM_A });
  f.add({}, { merchantId: OTHER_SHOP });

  const page1 = await f.service.listClaimAttachments(f.actor, CLAIM_A.toUpperCase(), {
    page: '1',
    page_size: '2',
  });
  assert.equal(f.getTenantPinnedObserved(), true);
  assert.equal(page1.total, 3);
  assert.equal(page1.page, 1);
  assert.equal(page1.page_size, 2);
  assert.deepEqual(
    page1.data.map((r) => r.id),
    [webpRow.id, jpgRow.id]
  );

  const page2 = await f.service.listClaimAttachments(f.actor, CLAIM_A, {
    page: '2',
    page_size: '2',
  });
  assert.equal(page2.total, 3);
  assert.deepEqual(
    page2.data.map((r) => r.id),
    [pngRow.id]
  );

  const meta = await f.service.getClaimAttachment(f.actor, CLAIM_A, pngRow.id);
  assert.equal(meta.id, pngRow.id);
  assert.equal(meta.entity_type, 'CLAIM');
  assert.equal(meta.entity_id, CLAIM_A);
  assert.equal('storage_bucket' in meta, false);
  assert.equal(f.audits.length, 0);

  for (const [row, expectedBytes] of [
    [pngRow, png],
    [jpgRow, jpeg],
    [webpRow, webpBytes],
  ] as const) {
    const corr = randomUUID();
    const downloaded = await f.service.downloadClaimAttachment(
      f.actor,
      CLAIM_A,
      row.id,
      '198.51.100.7',
      corr
    );
    assert.deepEqual(downloaded.bytes, expectedBytes);
    assert.equal(downloaded.attachment.mime_type, row.mime_type);
    assert.match(downloaded.disposition, /^attachment; filename="/);
  }
  assert.equal(f.audits.length, 3);
  for (const audit of f.audits) {
    assert.equal(audit.action, 'ATTACHMENT_ACCESSED');
    assert.equal(audit.merchant_id, SHOP);
    assert.equal(audit.new_value.entity_type, 'CLAIM');
    assert.match(audit.ip_address, /^[0-9a-f]{16}$/);
  }
  assert.equal(JSON.stringify(f.audits).includes('198.51.100.7'), false);
  assert.equal(JSON.stringify(f.audits).includes('claim-proof'), false);
  assert.equal(JSON.stringify(f.audits).includes(pngRow.storage_key), false);
});

test('AC-COM-06-31 search:tenant_wide never bypasses claim, shipment or attachment location grants', async () => {
  const f = claimReadFixture();
  f.setPermissions(['claim:verify_submit', 'search:tenant_wide']);
  const outRow = f.add({ warehouse_id: WH_B, branch_id: BR_B });
  const unscopedRow = f.add({ warehouse_id: null, branch_id: null });
  const claimBRow = f.add({ entity_id: CLAIM_B, warehouse_id: WH_B, branch_id: BR_B });

  const listed = await f.service.listClaimAttachments(f.actor, CLAIM_A, {});
  assert.equal(listed.total, 0);
  assert.deepEqual(listed.data, []);

  for (const op of [
    () => f.service.getClaimAttachment(f.actor, CLAIM_A, outRow.id),
    () => f.service.downloadClaimAttachment(f.actor, CLAIM_A, outRow.id, '127.0.0.1', 'c'),
    () => f.service.getClaimAttachment(f.actor, CLAIM_A, unscopedRow.id),
    () => f.service.downloadClaimAttachment(f.actor, CLAIM_A, unscopedRow.id, '127.0.0.1', 'c'),
    () => f.service.listClaimAttachments(f.actor, CLAIM_B, {}),
    () => f.service.getClaimAttachment(f.actor, CLAIM_B, claimBRow.id),
    () => f.service.downloadClaimAttachment(f.actor, CLAIM_B, claimBRow.id, '127.0.0.1', 'c'),
  ]) {
    await assert.rejects(op(), (err) => {
      assert.ok(rejectsWith(403, 'SCOPE_FORBIDDEN')(err));
      assertSafeError(err, [CLAIM_A, CLAIM_B, WH_A, WH_B, BR_A, BR_B, outRow.storage_key]);
      return true;
    });
  }
  assert.equal(f.getStorageReads(), 0);
  assert.equal(f.audits.length, 0);
});

test('AC-COM-06-31 SQL row-scope filter and single-row check agree across all scope and reference forms', async () => {
  const f = claimReadFixture();
  // Add a UUID-code collision: branch A's code equals branch B's UUID id.
  f.branches.splice(
    0,
    f.branches.length,
    { id: BR_A, code: BR_B, merchant_id: SHOP },
    { id: BR_B, code: 'BR-HCM', merchant_id: SHOP }
  );

  const scopeChoices = [[], ['*'], [WH_A], ['WH-HN'], [BR_A], [BR_B], ['BR-HCM']];
  const rowWarehouses = [null, WH_A, 'WH-HN', WH_B, 'WH-HCM', 'UNRESOLVED-WH'];
  const rowBranches = [null, BR_A, BR_B, 'BR-HCM', 'UNRESOLVED-BR'];

  for (const warehouse_scopes of scopeChoices) {
    for (const store_scopes of scopeChoices) {
      for (const extra of [[], ['search:tenant_wide']]) {
        f.liveUser.warehouse_scopes = warehouse_scopes;
        f.liveUser.store_scopes = store_scopes;
        const scopes = await orderScopes(
          f.tx as never,
          f.actor,
          new Set(['claim:verify_submit', ...extra])
        );
        const sqlClauses = await claimAttachmentRowScopeWhere(f.tx as never, SHOP, scopes);
        for (const warehouse_id of rowWarehouses) {
          for (const branch_id of rowBranches) {
            const row = { warehouse_id, branch_id };
            const single = await claimAttachmentRowInScope(f.tx as never, SHOP, scopes, row);
            const sql = sqlClauses.length === 0 ? true : matches(row, { AND: sqlClauses });
            assert.equal(
              sql,
              single,
              `Mismatch for whScopes=${JSON.stringify(warehouse_scopes)} brScopes=${JSON.stringify(store_scopes)} extra=${JSON.stringify(extra)} row=${JSON.stringify(row)}`
            );
          }
        }
      }
    }
  }
});

test('AC-COM-06-31 enforces live session, live tenant-pinned claim:verify_submit and non-admin active shop user before claim/storage lookup', async () => {
  const f = claimReadFixture();
  const row = f.add();

  // Missing merchant session
  await assert.rejects(
    f.service.listClaimAttachments({ ...f.actor, merchantId: '' }, CLAIM_A, {}),
    rejectsWith(403, 'FORBIDDEN')
  );

  // Ended/revoked session
  f.setLiveSession(false);
  await assert.rejects(
    f.service.downloadClaimAttachment(f.actor, CLAIM_A, row.id, '127.0.0.1', 'c'),
    rejectsWith(401, 'SESSION_INVALID')
  );
  f.setLiveSession(true);

  // Roles with RETURN/shop permissions only lack claim:verify_submit
  f.setPermissions(['shipment:receive_return', 'iam:shop_config', 'search:tenant_wide']);
  for (const op of [
    () => f.service.listClaimAttachments(f.actor, CLAIM_A, {}),
    () => f.service.getClaimAttachment(f.actor, CLAIM_A, row.id),
    () => f.service.downloadClaimAttachment(f.actor, CLAIM_A, row.id, '127.0.0.1', 'c'),
  ]) {
    await assert.rejects(op(), rejectsWith(403, 'FORBIDDEN'));
  }

  // Inactive user & PLATFORM_ADMIN
  f.setPermissions(['claim:verify_submit']);
  f.liveUser.status = 'inactive';
  await assert.rejects(
    f.service.getClaimAttachment(f.actor, CLAIM_A, row.id),
    rejectsWith(403, 'FORBIDDEN')
  );
  f.liveUser.status = 'active';
  f.liveUser.role = 'PLATFORM_ADMIN';
  await assert.rejects(
    f.service.listClaimAttachments(f.actor, CLAIM_A, {}),
    rejectsWith(403, 'FORBIDDEN')
  );

  assert.equal(f.getClaimLookups(), 0);
  assert.equal(f.getStorageReads(), 0);
  assert.equal(f.audits.length, 0);
});

test('AC-COM-06-31 enforces parent drift, empty scopes, missing/foreign/inactive/cross-claim/RETURN isolation and safe validation errors', async () => {
  const f = claimReadFixture();
  const activeRow = f.add();
  const deletedRow = f.add({ status: 'DELETED', deleted_at: new Date() });
  const purgingRow = f.add({ status: 'PURGING' });
  const returnRow = f.add({ entity_type: 'RETURN', entity_id: CLAIM_A });
  const otherClaimRow = f.add({ entity_id: CLAIM_B, warehouse_id: WH_A, branch_id: BR_A });

  // Foreign or missing parent claim -> 404 RESOURCE_NOT_FOUND on list, 404 ATTACHMENT_NOT_FOUND on meta/download
  for (const targetClaim of [FOREIGN_CLAIM, randomUUID()]) {
    await assert.rejects(f.service.listClaimAttachments(f.actor, targetClaim, {}), (err) => {
      assert.ok(rejectsWith(404, 'RESOURCE_NOT_FOUND')(err));
      assertSafeError(err, [targetClaim, activeRow.storage_key]);
      return true;
    });
    await assert.rejects(
      f.service.getClaimAttachment(f.actor, targetClaim, activeRow.id),
      (err) => {
        assert.ok(rejectsWith(404, 'ATTACHMENT_NOT_FOUND')(err));
        assertSafeError(err, [targetClaim, activeRow.id, activeRow.storage_key]);
        return true;
      }
    );
    await assert.rejects(
      f.service.downloadClaimAttachment(f.actor, targetClaim, activeRow.id, '127.0.0.1', 'c'),
      rejectsWith(404, 'ATTACHMENT_NOT_FOUND')
    );
  }

  // Inactive, wrong-claim and RETURN rows -> 404 ATTACHMENT_NOT_FOUND
  for (const id of [deletedRow.id, purgingRow.id, returnRow.id, otherClaimRow.id, randomUUID()]) {
    await assert.rejects(
      f.service.getClaimAttachment(f.actor, CLAIM_A, id),
      rejectsWith(404, 'ATTACHMENT_NOT_FOUND')
    );
    await assert.rejects(
      f.service.downloadClaimAttachment(f.actor, CLAIM_A, id, '127.0.0.1', 'c'),
      rejectsWith(404, 'ATTACHMENT_NOT_FOUND')
    );
  }

  // Parent shipment moved out of scope AFTER upload -> 403 SCOPE_FORBIDDEN on list/meta/download
  f.claims[0].shipment.warehouse_id = WH_B;
  await assert.rejects(
    f.service.listClaimAttachments(f.actor, CLAIM_A, {}),
    rejectsWith(403, 'SCOPE_FORBIDDEN')
  );
  await assert.rejects(
    f.service.getClaimAttachment(f.actor, CLAIM_A, activeRow.id),
    rejectsWith(403, 'SCOPE_FORBIDDEN')
  );
  await assert.rejects(
    f.service.downloadClaimAttachment(f.actor, CLAIM_A, activeRow.id, '127.0.0.1', 'c'),
    rejectsWith(403, 'SCOPE_FORBIDDEN')
  );
  f.claims[0].shipment.warehouse_id = WH_A;

  // Empty scopes fail closed on parent claim
  f.liveUser.warehouse_scopes = [];
  f.liveUser.store_scopes = [];
  await assert.rejects(
    f.service.listClaimAttachments(f.actor, CLAIM_A, {}),
    rejectsWith(403, 'SCOPE_FORBIDDEN')
  );
  f.liveUser.warehouse_scopes = [WH_A];
  f.liveUser.store_scopes = [BR_A];

  // Validation errors: bad UUID, whitespace-padded UUID, bad pagination, unexpected query override
  for (const badClaim of ['not-a-uuid', ` ${CLAIM_A}`, `${CLAIM_A}\t`]) {
    await assert.rejects(f.service.listClaimAttachments(f.actor, badClaim, {}), (err) => {
      assert.ok(rejectsWith(400, 'VALIDATION_ERROR')(err));
      assertSafeError(err, [badClaim]);
      return true;
    });
  }
  for (const badId of ['not-a-uuid', ` ${activeRow.id}`, `${activeRow.id}\n`]) {
    await assert.rejects(
      f.service.getClaimAttachment(f.actor, CLAIM_A, badId),
      rejectsWith(400, 'VALIDATION_ERROR')
    );
  }
  for (const badQuery of [
    { page: '0' },
    { page_size: '101' },
    { entity_type: 'RETURN' },
    { entity_id: CLAIM_B },
  ]) {
    await assert.rejects(f.service.listClaimAttachments(f.actor, CLAIM_A, badQuery), (err) => {
      assert.ok(rejectsWith(400, 'VALIDATION_ERROR')(err));
      assertSafeError(err, [CLAIM_B, 'RETURN']);
      return true;
    });
  }

  assert.equal(f.getStorageReads(), 0);
  assert.equal(f.audits.length, 0);
});

test('AC-COM-06-31 storage owner, clearance, integrity and storage failures release and audit nothing', async () => {
  const f = claimReadFixture();
  const valid = f.add();
  const wrongBucket = f.add({ storage_bucket: 'foreign-bucket' });
  const wrongKey = f.add({ storage_key: valid.storage_key });
  const quarantined = f.add({ metadata: { scan_status: 'QUARANTINED' } });
  const missingScan = f.add({ metadata: {} });

  // Storage owner violations -> 404 ATTACHMENT_NOT_FOUND before storage read or audit
  for (const bad of [wrongBucket, wrongKey]) {
    await assert.rejects(
      f.service.downloadClaimAttachment(f.actor, CLAIM_A, bad.id, '127.0.0.1', 'c'),
      (err) => {
        assert.ok(rejectsWith(404, 'ATTACHMENT_NOT_FOUND')(err));
        assertSafeError(err, [bad.storage_key, bad.storage_bucket]);
        return true;
      }
    );
  }
  // Clearance violations -> 409 ATTACHMENT_NOT_CLEARED before storage read or audit
  for (const uncleared of [quarantined, missingScan]) {
    await assert.rejects(
      f.service.downloadClaimAttachment(f.actor, CLAIM_A, uncleared.id, '127.0.0.1', 'c'),
      rejectsWith(409, 'ATTACHMENT_NOT_CLEARED')
    );
  }
  assert.equal(f.getStorageReads(), 0);

  // Tampered bytes -> 500 ATTACHMENT_INTEGRITY_FAILED without audit
  f.objects.set(valid.storage_key, Buffer.from(png).fill(0, 20, 24));
  await assert.rejects(
    f.service.downloadClaimAttachment(f.actor, CLAIM_A, valid.id, '127.0.0.1', 'c'),
    (err) => {
      assert.ok(rejectsWith(500, 'ATTACHMENT_INTEGRITY_FAILED')(err));
      assertSafeError(err, [valid.storage_key]);
      return true;
    }
  );

  // Storage outage -> retryable 503 STORAGE_UNAVAILABLE omitting raw driver message and keys
  f.storage.readPrivateObject = async () => {
    throw new Error(`s3 timeout for ${valid.storage_key}`);
  };
  await assert.rejects(
    f.service.downloadClaimAttachment(f.actor, CLAIM_A, valid.id, '127.0.0.1', 'c'),
    (err) => {
      assert.ok(rejectsWith(503, 'STORAGE_UNAVAILABLE')(err));
      assert.equal((err as CanonicalApiException).retryable, true);
      assertSafeError(err, ['s3 timeout', valid.storage_key]);
      return true;
    }
  );

  assert.equal(f.audits.length, 0);
});

test('AC-COM-06-39 lists, reads metadata and downloads scoped DISCREPANCY images with pagination and audit', async () => {
  const f = claimReadFixture();
  f.setPermissions(['reconciliation:run_review_audit', 'claim:verify_submit']);
  const pngRow = f.add(
    {
      entity_type: 'DISCREPANCY',
      entity_id: FINDING_A,
      file_name: 'f1.png',
      mime_type: 'image/png',
    },
    { bytes: png }
  );
  const jpgRow = f.add(
    {
      entity_type: 'DISCREPANCY',
      entity_id: FINDING_A,
      file_name: 'f2.jpg',
      mime_type: 'image/jpeg',
    },
    { bytes: jpeg }
  );
  const webpBytes = webp();
  const webpRow = f.add(
    {
      entity_type: 'DISCREPANCY',
      entity_id: FINDING_A,
      file_name: 'f3.webp',
      mime_type: 'image/webp',
      metadata: { scan_status: 'CLEAN' },
    },
    { bytes: webpBytes }
  );
  // Excluded rows: moved location, inactive/deleted_at, other finding, other entity types, foreign tenant
  f.add({ entity_type: 'DISCREPANCY', entity_id: FINDING_A, branch_id: BR_B });
  f.add({
    entity_type: 'DISCREPANCY',
    entity_id: FINDING_A,
    status: 'DELETED',
    deleted_at: new Date(),
  });
  f.add({ entity_type: 'DISCREPANCY', entity_id: FINDING_A, status: 'PURGING' });
  f.add({ entity_type: 'DISCREPANCY', entity_id: FINDING_A, status: 'ARCHIVED' });
  f.add({
    entity_type: 'DISCREPANCY',
    entity_id: FINDING_A,
    status: 'ACTIVE',
    deleted_at: new Date(),
  });
  f.add({ entity_type: 'DISCREPANCY', entity_id: FINDING_B, warehouse_id: WH_B, branch_id: BR_B });
  f.add({ entity_type: 'RETURN', entity_id: FINDING_A });
  f.add({ entity_type: 'CLAIM', entity_id: FINDING_A });
  f.add({ entity_type: 'STATEMENT', entity_id: FINDING_A });
  f.add({ entity_type: 'DISCREPANCY', entity_id: FINDING_A }, { merchantId: OTHER_SHOP });

  const page1 = await f.service.listFindingAttachments(f.actor, FINDING_A.toUpperCase(), {
    page: '1',
    page_size: '2',
  });
  assert.equal(f.getTenantPinnedObserved(), true);
  assert.equal(page1.total, 3);
  assert.equal(page1.page, 1);
  assert.equal(page1.page_size, 2);
  assert.deepEqual(
    page1.data.map((r) => r.id),
    [webpRow.id, jpgRow.id]
  );

  const page2 = await f.service.listFindingAttachments(f.actor, FINDING_A, {
    page: '2',
    page_size: '2',
  });
  assert.equal(page2.total, 3);
  assert.deepEqual(
    page2.data.map((r) => r.id),
    [pngRow.id]
  );

  const meta = await f.service.getFindingAttachment(f.actor, FINDING_A, pngRow.id);
  assert.equal(meta.id, pngRow.id);
  assert.equal(meta.entity_type, 'DISCREPANCY');
  assert.equal(meta.entity_id, FINDING_A);
  assert.equal('storage_bucket' in meta, false);
  assert.equal(f.audits.length, 0);

  for (const [row, expectedBytes] of [
    [pngRow, png],
    [jpgRow, jpeg],
    [webpRow, webpBytes],
  ] as const) {
    const corr = randomUUID();
    const downloaded = await f.service.downloadFindingAttachment(
      f.actor,
      FINDING_A,
      row.id,
      '198.51.100.9',
      corr
    );
    assert.deepEqual(downloaded.bytes, expectedBytes);
    assert.equal(downloaded.attachment.mime_type, row.mime_type);
    assert.match(downloaded.disposition, /^attachment; filename="/);
  }
  assert.equal(f.audits.length, 3);
  for (const audit of f.audits) {
    assert.equal(audit.action, 'ATTACHMENT_ACCESSED');
    assert.equal(audit.merchant_id, SHOP);
    assert.equal(audit.new_value.entity_type, 'DISCREPANCY');
    assert.match(audit.ip_address, /^[0-9a-f]{16}$/);
  }
  assert.equal(JSON.stringify(f.audits).includes('198.51.100.9'), false);
  assert.equal(JSON.stringify(f.audits).includes(pngRow.storage_key), false);
});

test('AC-COM-06-39 enforces live session, audit+case-write permissions, finding+shipment scope, uniform 404 and verified download failures', async () => {
  const f = claimReadFixture();
  const valid = f.add({ entity_type: 'DISCREPANCY', entity_id: FINDING_A });
  const movedRow = f.add({ entity_type: 'DISCREPANCY', entity_id: FINDING_A, branch_id: BR_B });
  const deletedRow = f.add({
    entity_type: 'DISCREPANCY',
    entity_id: FINDING_A,
    status: 'DELETED',
    deleted_at: new Date(),
  });
  const wrongEntity = f.add({ entity_type: 'CLAIM', entity_id: FINDING_A });
  const wrongBucket = f.add({
    entity_type: 'DISCREPANCY',
    entity_id: FINDING_A,
    storage_bucket: 'foreign-bucket',
  });
  const quarantined = f.add({
    entity_type: 'DISCREPANCY',
    entity_id: FINDING_A,
    metadata: { scan_status: 'QUARANTINED' },
  });

  // Live session invalid -> 401 before validation or finding lookup
  f.setPermissions(['reconciliation:run_review_audit', 'claim:verify_submit']);
  f.setLiveSession(false);
  await assert.rejects(
    f.service.listFindingAttachments(f.actor, 'not-a-uuid', { entity_type: 'RETURN' }),
    rejectsWith(401, 'SESSION_INVALID')
  );
  f.setLiveSession(true);

  // Missing either permission (audit-only, claim-only, return-only, inactive, PLATFORM_ADMIN) -> 403 before lookup
  for (const perms of [
    ['reconciliation:run_review_audit'],
    ['claim:verify_submit'],
    ['shipment:receive_return', 'search:tenant_wide'],
  ]) {
    f.setPermissions(perms);
    await assert.rejects(
      f.service.listFindingAttachments(f.actor, FINDING_A, {}),
      rejectsWith(403, 'FORBIDDEN')
    );
    await assert.rejects(
      f.service.getFindingAttachment(f.actor, FINDING_A, valid.id),
      rejectsWith(403, 'FORBIDDEN')
    );
  }
  f.setPermissions(['reconciliation:run_review_audit', 'claim:verify_submit']);
  f.liveUser.status = 'inactive';
  await assert.rejects(
    f.service.getFindingAttachment(f.actor, FINDING_A, valid.id),
    rejectsWith(403, 'FORBIDDEN')
  );
  f.liveUser.status = 'active';
  f.liveUser.role = 'PLATFORM_ADMIN';
  await assert.rejects(
    f.service.listFindingAttachments(f.actor, FINDING_A, {}),
    rejectsWith(403, 'FORBIDDEN')
  );
  f.liveUser.role = 'ACCOUNTANT';
  assert.equal(f.getDiscrepancyLookups(), 0);

  // search:tenant_wide never bypasses out-of-scope finding; foreign/missing/out-of-scope return uniform 404
  f.setPermissions([
    'reconciliation:run_review_audit',
    'claim:verify_submit',
    'search:tenant_wide',
  ]);
  let missingMessage = '';
  for (const target of [randomUUID(), FOREIGN_FINDING, FINDING_B]) {
    await assert.rejects(f.service.listFindingAttachments(f.actor, target, {}), (err) => {
      assert.ok(rejectsWith(404, 'RESOURCE_NOT_FOUND')(err));
      assertSafeError(err, [target, FINDING_B, WH_B, BR_B, valid.storage_key]);
      if (!missingMessage) missingMessage = (err as CanonicalApiException).message;
      else assert.equal((err as CanonicalApiException).message, missingMessage);
      return true;
    });
    await assert.rejects(
      f.service.getFindingAttachment(f.actor, target, valid.id),
      rejectsWith(404, 'ATTACHMENT_NOT_FOUND')
    );
    await assert.rejects(
      f.service.downloadFindingAttachment(f.actor, target, valid.id, '127.0.0.1', 'c'),
      rejectsWith(404, 'ATTACHMENT_NOT_FOUND')
    );
  }

  // Finding vs shipment branch conflict -> 404
  f.discrepancies[0].branch_id = BR_B;
  await assert.rejects(
    f.service.listFindingAttachments(f.actor, FINDING_A, {}),
    rejectsWith(404, 'RESOURCE_NOT_FOUND')
  );
  f.discrepancies[0].branch_id = null;

  // Moved row, deleted row, wrong entity type -> 404 ATTACHMENT_NOT_FOUND
  for (const id of [movedRow.id, deletedRow.id, wrongEntity.id, randomUUID()]) {
    await assert.rejects(
      f.service.getFindingAttachment(f.actor, FINDING_A, id),
      rejectsWith(404, 'ATTACHMENT_NOT_FOUND')
    );
    await assert.rejects(
      f.service.downloadFindingAttachment(f.actor, FINDING_A, id, '127.0.0.1', 'c'),
      rejectsWith(404, 'ATTACHMENT_NOT_FOUND')
    );
  }

  // Bad finding_id, bad id, unknown query -> 400 VALIDATION_ERROR
  for (const bad of ['not-a-uuid', ` ${FINDING_A}`]) {
    await assert.rejects(
      f.service.listFindingAttachments(f.actor, bad, {}),
      rejectsWith(400, 'VALIDATION_ERROR')
    );
  }
  await assert.rejects(
    f.service.listFindingAttachments(f.actor, FINDING_A, { entity_type: 'RETURN' }),
    rejectsWith(400, 'VALIDATION_ERROR')
  );
  await assert.rejects(
    f.service.getFindingAttachment(f.actor, FINDING_A, ` ${valid.id}`),
    rejectsWith(400, 'VALIDATION_ERROR')
  );

  // Storage ownership & clearance failures -> no storage read, no audit
  await assert.rejects(
    f.service.downloadFindingAttachment(f.actor, FINDING_A, wrongBucket.id, '127.0.0.1', 'c'),
    rejectsWith(404, 'ATTACHMENT_NOT_FOUND')
  );
  await assert.rejects(
    f.service.downloadFindingAttachment(f.actor, FINDING_A, quarantined.id, '127.0.0.1', 'c'),
    rejectsWith(409, 'ATTACHMENT_NOT_CLEARED')
  );
  assert.equal(f.getStorageReads(), 0);

  // Integrity failure -> 500 without audit
  f.objects.set(valid.storage_key, Buffer.from(png).fill(0, 20, 24));
  await assert.rejects(
    f.service.downloadFindingAttachment(f.actor, FINDING_A, valid.id, '127.0.0.1', 'c'),
    rejectsWith(500, 'ATTACHMENT_INTEGRITY_FAILED')
  );

  // Storage failure -> retryable 503 without audit
  f.storage.readPrivateObject = async () => {
    throw new Error(`s3 timeout for ${valid.storage_key}`);
  };
  await assert.rejects(
    f.service.downloadFindingAttachment(f.actor, FINDING_A, valid.id, '127.0.0.1', 'c'),
    (err) => {
      assert.ok(rejectsWith(503, 'STORAGE_UNAVAILABLE')(err));
      assert.equal((err as CanonicalApiException).retryable, true);
      assertSafeError(err, ['s3 timeout', valid.storage_key]);
      return true;
    }
  );
  assert.equal(f.audits.length, 0);
});
