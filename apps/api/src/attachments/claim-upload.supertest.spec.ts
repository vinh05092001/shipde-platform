import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { jpeg, webp } from './format.unit-support';
import { checksum, withUpload } from './upload.supertest-support';

async function createActorSession(
  db: PrismaService,
  merchant_id: string,
  role: RoleEnum,
  warehouse_scopes: string[],
  store_scopes: string[]
) {
  const user = await db.user.create({
    data: {
      merchant_id,
      full_name: `Claim upload ${role}`,
      password_hash: 'unused',
      role,
      status: 'active',
      warehouse_scopes,
      store_scopes,
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, mid: merchant_id, sid, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      user_id: user.id,
      merchant_id,
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      device_id: sid,
      expires_at: new Date(Date.now() + 3600_000),
    },
  });
  return { userId: user.id, token };
}

async function createWarehouse(db: PrismaService, merchant_id: string, code: string) {
  const row = await db.warehouse.create({
    data: {
      merchant_id,
      code,
      name: code,
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Fixture',
      address_json: {},
    },
  });
  return row.id;
}

async function createBranch(db: PrismaService, merchant_id: string, code: string) {
  const row = await db.branch.create({
    data: {
      merchant_id,
      code,
      name: code,
    },
  });
  return row.id;
}

async function createClaimFixture(
  db: PrismaService,
  merchant_id: string,
  opts: {
    claimId?: string;
    claimWarehouseId?: string | null;
    claimBranchId?: string | null;
    shipmentWarehouseId?: string | null;
    shipmentBranchId?: string | null;
  }
) {
  const account = await db.carrierAccount.create({
    data: {
      merchant_id,
      carrier_code: 'GHN',
      label: `claim-upload-${randomUUID().slice(0, 8)}`,
      encrypted_credentials: 'unused',
    },
  });
  const order = await db.order.create({
    data: {
      merchant_id,
      order_code: `ORD-${randomUUID().slice(0, 12)}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const shipment = await db.shipment.create({
    data: {
      merchant_id,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account.id,
      tracking_code: `CLM${randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`,
      warehouse_id: opts.shipmentWarehouseId ?? null,
      branch_id: opts.shipmentBranchId ?? null,
    },
  });
  const claim = await db.claim.create({
    data: {
      ...(opts.claimId ? { id: opts.claimId } : {}),
      merchant_id,
      shipment_id: shipment.id,
      claim_type: 'DAMAGED',
      warehouse_id: opts.claimWarehouseId ?? null,
      branch_id: opts.claimBranchId ?? null,
      deadline_at: new Date(Date.now() + 72 * 3600_000),
    },
  });
  return { claimId: claim.id, shipmentId: shipment.id };
}

test('AC-COM-06-A2c1 authenticated CLAIM image upload enforces claim:verify_submit, warehouse/branch scope, foreign tenant isolation and non-widening', async () => {
  await withUpload(
    process.env.DATABASE_URL,
    async ({ db, storage, merchant, token, secondToken, server, upload }) => {
      const whACode = `WH-A-${merchant.slice(0, 6)}`;
      const whBCode = `WH-B-${merchant.slice(0, 6)}`;
      const brACode = `BR-A-${merchant.slice(0, 6)}`;
      const brBCode = `BR-B-${merchant.slice(0, 6)}`;
      const whA = await createWarehouse(db, merchant, whACode);
      const whB = await createWarehouse(db, merchant, whBCode);
      const brA = await createBranch(db, merchant, brACode);
      const brB = await createBranch(db, merchant, brBCode);

      const claimA = await createClaimFixture(db, merchant, {
        claimWarehouseId: whACode,
        claimBranchId: null,
        shipmentWarehouseId: whA,
        shipmentBranchId: brACode,
      });
      const claimB = await createClaimFixture(db, merchant, {
        claimWarehouseId: whB,
        claimBranchId: brB,
        shipmentWarehouseId: whB,
        shipmentBranchId: brB,
      });

      const accountant = await createActorSession(db, merchant, 'ACCOUNTANT', [whA], [brA]);
      const warehouseRole = await createActorSession(db, merchant, 'WAREHOUSE', ['*'], ['*']);

      const webpBytes = webp();
      const webpSum = createHash('sha256').update(webpBytes).digest('hex');

      // 1. Same-tenant scoped ACCOUNTANT uploads WebP to claimA -> 201 with explicit canonical claim scope
      const created = await upload(
        {
          file_name: 'claim-proof.webp',
          mime_type: 'image/webp',
          entity_type: 'CLAIM',
          entity_id: claimA.claimId.toUpperCase(),
          checksum_sha256: webpSum,
          content_base64: webpBytes.toString('base64'),
        },
        accountant.token,
        'claim-a2c1-key'
      ).expect(201);
      const row = created.body.data;
      assert.equal(row.entity_type, 'CLAIM');
      assert.equal(row.entity_id, claimA.claimId);
      assert.equal(row.warehouse_id, whA);
      assert.equal(row.branch_id, brA);
      assert.equal(row.mime_type, 'image/webp');
      assert.equal(row.checksum_sha256, webpSum);
      assert.equal((await storage.headObject(row.storage_key)).exists, true);

      // Stable retry replays identical attachment without extra writes
      const replay = await upload(
        {
          file_name: 'claim-proof.webp',
          mime_type: 'image/webp',
          entity_type: 'CLAIM',
          entity_id: claimA.claimId.toUpperCase(),
          checksum_sha256: webpSum,
          content_base64: webpBytes.toString('base64'),
        },
        accountant.token,
        'claim-a2c1-key'
      ).expect(201);
      assert.deepEqual(replay.body.data, row);

      // 2. Permission denial: WAREHOUSE lacks claim:verify_submit -> 403 FORBIDDEN
      const permDenied = await upload(
        {
          file_name: 'claim-proof.jpg',
          mime_type: 'image/jpeg',
          entity_type: 'CLAIM',
          entity_id: claimA.claimId,
          content_base64: jpeg.toString('base64'),
        },
        warehouseRole.token
      ).expect(403);
      assert.equal(permDenied.body.error.code, 'FORBIDDEN');

      // 3. Warehouse/branch claim scope denial -> 403 SCOPE_FORBIDDEN
      const scopeDenied = await upload(
        {
          file_name: 'claim-proof.jpg',
          mime_type: 'image/jpeg',
          entity_type: 'CLAIM',
          entity_id: claimB.claimId,
          content_base64: jpeg.toString('base64'),
        },
        accountant.token
      ).expect(403);
      assert.equal(scopeDenied.body.error.code, 'SCOPE_FORBIDDEN');

      // 4. Foreign tenant denial -> 400 VALIDATION_ERROR
      const foreignDenied = await upload(
        {
          file_name: 'claim-proof.jpg',
          mime_type: 'image/jpeg',
          entity_type: 'CLAIM',
          entity_id: claimA.claimId,
          content_base64: jpeg.toString('base64'),
        },
        secondToken
      ).expect(400);
      assert.equal(foreignDenied.body.error.code, 'VALIDATION_ERROR');

      // 5. Non-widening: existing RETURN read/download/delete ignore CLAIM attachments
      const list = await request(server)
        .get('/api/v1/attachments')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      assert.equal(
        list.body.data.some((item: { id: string }) => item.id === row.id),
        false
      );
      await request(server)
        .get(`/api/v1/attachments/${row.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
      await request(server)
        .get(`/api/v1/attachments/${row.id}/download`)
        .set('Authorization', `Bearer ${token}`)
        .expect(404);
      await request(server)
        .delete(`/api/v1/attachments/${row.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ confirm: true })
        .expect(404);

      // 6. Existing CLM-02 claim evidence checklist behavior is unchanged (still reads RETURN only)
      const checklist = await request(server)
        .get(`/api/v1/claims/${claimA.claimId}/evidence`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      assert.equal(checklist.body.data.available_count, 0);
    }
  );
});

test('AC-COM-06-A2c1 preserves RETURN idempotency when same actor presents same key and overlapping entity_id', async () => {
  await withUpload(process.env.DATABASE_URL, async ({ db, merchant, returnId, upload }) => {
    const wh = await createWarehouse(db, merchant, `WH-O-${merchant.slice(0, 6)}`);
    const br = await createBranch(db, merchant, `BR-O-${merchant.slice(0, 6)}`);
    // Create a tenant claim whose UUID matches returnId (overlapping identifier across entity tables).
    await createClaimFixture(db, merchant, {
      claimId: returnId,
      claimWarehouseId: wh,
      claimBranchId: br,
      shipmentWarehouseId: wh,
      shipmentBranchId: br,
    });

    const ret1 = await upload(
      { entity_type: 'RETURN', entity_id: returnId, checksum_sha256: checksum },
      undefined,
      'shared-overlap-key'
    ).expect(201);
    assert.equal(ret1.body.data.entity_type, 'RETURN');

    const conflict = await upload(
      { entity_type: 'CLAIM', entity_id: returnId, checksum_sha256: checksum },
      undefined,
      'shared-overlap-key'
    ).expect(409);
    assert.equal(conflict.body.error.code, 'IDEMPOTENCY_CONFLICT');

    const retReplay = await upload(
      { entity_type: 'RETURN', entity_id: returnId, checksum_sha256: checksum },
      undefined,
      'shared-overlap-key'
    ).expect(201);
    assert.deepEqual(retReplay.body.data, ret1.body.data);

    const clm1 = await upload(
      { entity_type: 'CLAIM', entity_id: returnId, checksum_sha256: checksum },
      undefined,
      'distinct-claim-key'
    ).expect(201);
    assert.equal(clm1.body.data.entity_type, 'CLAIM');
    assert.equal(clm1.body.data.entity_id, returnId);

    const revConflict = await upload(
      { entity_type: 'RETURN', entity_id: returnId, checksum_sha256: checksum },
      undefined,
      'distinct-claim-key'
    ).expect(409);
    assert.equal(revConflict.body.error.code, 'IDEMPOTENCY_CONFLICT');
  });
});
