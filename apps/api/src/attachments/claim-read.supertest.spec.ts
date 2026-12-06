import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { jpeg, webp } from './format.unit-support';
import { checksum, withUpload } from './upload.supertest-support';

type Server = Parameters<typeof request>[0];

const authGet = (server: Server, path: string, token: string) =>
  request(server).get(path).set('Authorization', `Bearer ${token}`);

const binary = (res: request.Response, done: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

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
      full_name: `Claim read ${role}`,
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
      label: `claim-read-${randomUUID().slice(0, 8)}`,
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
      tracking_code: `CLMR${randomUUID().replaceAll('-', '').slice(0, 15).toUpperCase()}`,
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

test('AC-COM-06-31 authenticated CLAIM attachment list, metadata and PNG/JPEG/WebP downloads enforce scope, clearance, audit and RETURN preservation', async (t) => {
  await withUpload(
    process.env.DATABASE_URL,
    async ({ db, storage, merchant, token, secondToken, server, upload, returnId }) => {
      const whACode = `WH-RA-${merchant.slice(0, 6)}`;
      const whBCode = `WH-RB-${merchant.slice(0, 6)}`;
      const brACode = `BR-RA-${merchant.slice(0, 6)}`;
      const brBCode = `BR-RB-${merchant.slice(0, 6)}`;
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

      // Upload PNG, JPEG and WebP CLAIM attachments to claimA
      const pngRow = (
        await upload(
          {
            file_name: 'claim-1.png',
            mime_type: 'image/png',
            entity_type: 'CLAIM',
            entity_id: claimA.claimId,
            checksum_sha256: checksum,
          },
          accountant.token
        ).expect(201)
      ).body.data;

      const jpgRow = (
        await upload(
          {
            file_name: 'claim-2.jpg',
            mime_type: 'image/jpeg',
            entity_type: 'CLAIM',
            entity_id: claimA.claimId,
            content_base64: jpeg.toString('base64'),
          },
          accountant.token
        ).expect(201)
      ).body.data;

      const webpBytes = webp();
      const webpRow = (
        await upload(
          {
            file_name: 'claim-3.webp',
            mime_type: 'image/webp',
            entity_type: 'CLAIM',
            entity_id: claimA.claimId,
            content_base64: webpBytes.toString('base64'),
          },
          accountant.token
        ).expect(201)
      ).body.data;

      // Seed an out-of-scope row and an inactive DELETED row on claimA, plus a RETURN row
      const outOfScopeRow = await db.attachment.create({
        data: {
          merchant_id: merchant,
          file_name: 'other-wh.png',
          file_size: BigInt(10),
          mime_type: 'image/png',
          checksum_sha256: checksum,
          storage_key: `merchants/${merchant}/attachments/${randomUUID()}/unused.png`,
          storage_bucket: 'unused',
          entity_type: 'CLAIM',
          entity_id: claimA.claimId,
          warehouse_id: whB,
          branch_id: brB,
          uploaded_by: accountant.userId,
          status: 'ACTIVE',
        },
      });
      const inactiveRow = await db.attachment.create({
        data: {
          merchant_id: merchant,
          file_name: 'deleted.png',
          file_size: BigInt(10),
          mime_type: 'image/png',
          checksum_sha256: checksum,
          storage_key: `merchants/${merchant}/attachments/${randomUUID()}/deleted.png`,
          storage_bucket: 'unused',
          entity_type: 'CLAIM',
          entity_id: claimA.claimId,
          warehouse_id: whA,
          branch_id: brA,
          uploaded_by: accountant.userId,
          status: 'DELETED',
          deleted_at: new Date(),
        },
      });
      const returnRow = (await upload({ entity_type: 'RETURN', entity_id: returnId }).expect(201))
        .body.data;

      // 1. SQL-filtered paginated list returns only the 3 active in-scope rows
      const listPage1 = (
        await authGet(
          server,
          `/api/v1/claims/${claimA.claimId}/attachments?page=1&page_size=2`,
          accountant.token
        ).expect(200)
      ).body;
      assert.equal(listPage1.meta.total, 3);
      assert.equal(listPage1.data.length, 2);
      assert.deepEqual(
        listPage1.data.map((item: { id: string }) => item.id),
        [webpRow.id, jpgRow.id]
      );

      // 2. Metadata read matches upload contract without exposing storage_bucket or writing audit
      const meta = (
        await authGet(
          server,
          `/api/v1/claims/${claimA.claimId}/attachments/${pngRow.id}`,
          accountant.token
        ).expect(200)
      ).body.data;
      assert.deepEqual(meta, pngRow);
      assert.equal('storage_bucket' in meta, false);
      assert.equal(
        await db.auditLog.count({
          where: { merchant_id: merchant, action: 'ATTACHMENT_ACCESSED' },
        }),
        0
      );

      // 3. Verified PNG, JPEG and WebP downloads write exactly one masked ATTACHMENT_ACCESSED audit each
      for (const [row, expectedMime, expectedSum] of [
        [pngRow, 'image/png', checksum],
        [jpgRow, 'image/jpeg', createHash('sha256').update(jpeg).digest('hex')],
        [webpRow, 'image/webp', createHash('sha256').update(webpBytes).digest('hex')],
      ] as const) {
        const res = await authGet(
          server,
          `/api/v1/claims/${claimA.claimId}/attachments/${row.id}/download`,
          accountant.token
        )
          .buffer(true)
          .parse(binary)
          .expect(200);
        assert.equal(res.headers['content-type'], expectedMime);
        assert.equal(res.headers['x-content-type-options'], 'nosniff');
        assert.equal(res.headers['cache-control'], 'private, no-store');
        assert.equal(createHash('sha256').update(res.body).digest('hex'), expectedSum);
      }
      assert.equal(
        await db.auditLog.count({
          where: { merchant_id: merchant, action: 'ATTACHMENT_ACCESSED' },
        }),
        3
      );

      // 4. Denials: unauthenticated 401, WAREHOUSE role 403 FORBIDDEN, out-of-scope claim/row 403 SCOPE_FORBIDDEN
      await request(server).get(`/api/v1/claims/${claimA.claimId}/attachments`).expect(401);
      assert.equal(
        (
          await authGet(
            server,
            `/api/v1/claims/${claimA.claimId}/attachments`,
            warehouseRole.token
          ).expect(403)
        ).body.error.code,
        'FORBIDDEN'
      );
      assert.equal(
        (
          await authGet(
            server,
            `/api/v1/claims/${claimB.claimId}/attachments`,
            accountant.token
          ).expect(403)
        ).body.error.code,
        'SCOPE_FORBIDDEN'
      );
      for (const suffix of ['', '/download']) {
        assert.equal(
          (
            await authGet(
              server,
              `/api/v1/claims/${claimA.claimId}/attachments/${outOfScopeRow.id}${suffix}`,
              accountant.token
            ).expect(403)
          ).body.error.code,
          'SCOPE_FORBIDDEN'
        );
      }

      // 5. Foreign tenant, inactive row, wrong-entity RETURN row -> 404
      assert.equal(
        (
          await authGet(server, `/api/v1/claims/${claimA.claimId}/attachments`, secondToken).expect(
            404
          )
        ).body.error.code,
        'RESOURCE_NOT_FOUND'
      );
      assert.equal(
        (
          await authGet(
            server,
            `/api/v1/claims/${claimA.claimId}/attachments/${pngRow.id}`,
            secondToken
          ).expect(404)
        ).body.error.code,
        'ATTACHMENT_NOT_FOUND'
      );
      for (const badId of [inactiveRow.id, returnRow.id]) {
        assert.equal(
          (
            await authGet(
              server,
              `/api/v1/claims/${claimA.claimId}/attachments/${badId}`,
              accountant.token
            ).expect(404)
          ).body.error.code,
          'ATTACHMENT_NOT_FOUND'
        );
      }

      // 6. Storage outage -> 503 STORAGE_UNAVAILABLE without leaking message or writing audit
      t.mock.method(storage, 'readPrivateObject', async () => {
        throw new Error('fixture s3 failure');
      });
      const outage = await authGet(
        server,
        `/api/v1/claims/${claimA.claimId}/attachments/${pngRow.id}/download`,
        accountant.token
      ).expect(503);
      assert.equal(outage.body.error.code, 'STORAGE_UNAVAILABLE');
      assert.equal(outage.text.includes('fixture s3 failure'), false);
      assert.equal(
        await db.auditLog.count({
          where: { merchant_id: merchant, action: 'ATTACHMENT_ACCESSED' },
        }),
        3
      );

      // 7. Preserved RETURN routes and CLM-02 checklist
      const retList = (await authGet(server, '/api/v1/attachments', token).expect(200)).body;
      assert.deepEqual(
        retList.data.map((item: { id: string }) => item.id),
        [returnRow.id]
      );
      await authGet(server, `/api/v1/attachments/${pngRow.id}`, token).expect(404);
      const checklist = (
        await authGet(server, `/api/v1/claims/${claimA.claimId}/evidence`, token).expect(200)
      ).body;
      assert.equal(checklist.data.available_count, 0);

      // The claim path alone may delete this file, with a durable claim before storage.
      const stored = await db.attachment.findFirstOrThrow({
        where: { id: pngRow.id, merchant_id: merchant },
      });
      const remove = (path: string, actorToken = accountant.token) =>
        request(server)
          .delete(path)
          .set('Authorization', `Bearer ${actorToken}`)
          .send({ confirm: true });
      await remove(`/api/v1/attachments/${stored.id}`, token).expect(404);
      const deletePath = `/api/v1/claims/${claimA.claimId}/attachments/${stored.id}`;
      assert.equal((await storage.headObject(stored.storage_key)).exists, true);
      const deletion = await remove(deletePath).expect(200);
      assert.deepEqual(deletion.body.data, { id: stored.id, status: 'DELETED' });
      const deleted = await db.attachment.findFirstOrThrow({
        where: { id: stored.id, merchant_id: merchant },
      });
      assert.equal(deleted.status, 'DELETED');
      assert.ok(deleted.deleted_at);
      assert.equal((await storage.headObject(stored.storage_key)).exists, false);
      const deletionAudits = await db.auditLog.findMany({
        where: {
          merchant_id: merchant,
          entity_id: stored.id,
          action: { in: ['ATTACHMENT_DELETE_CONFIRMED', 'ATTACHMENT_DELETED'] },
        },
        select: { action: true, user_id: true },
      });
      assert.deepEqual(deletionAudits.map(({ action }) => action).sort(), [
        'ATTACHMENT_DELETED',
        'ATTACHMENT_DELETE_CONFIRMED',
      ]);
      assert.ok(deletionAudits.every(({ user_id }) => user_id === accountant.userId));
      await remove(deletePath).expect(404);
    }
  );
});
