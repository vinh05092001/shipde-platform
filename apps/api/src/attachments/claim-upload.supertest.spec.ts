import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { jpeg, webp } from './format.unit-support';
import { statementWorkbook } from './statement-xlsx.fixture';
import { STATEMENT_XLSX_MIME } from './statement-xlsx';
import { checksum, withUpload } from './upload.supertest-support';

async function createActorSession(
  db: PrismaService,
  merchant_id: string,
  role: RoleEnum,
  warehouse_scopes: string[],
  store_scopes: string[],
  carrier_account_scopes: string[] = []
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
      carrier_account_scopes,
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

test('AC-COM-06-A2c4/A2b1/42 writes statement images, CSV and XLSX only inside live grants', async () => {
  await withUpload(
    process.env.DATABASE_URL,
    async ({ db, storage, merchant, token, secondToken, server, upload }) => {
      const warehouseCode = 'WH-EVIDENCE';
      const branchCode = 'BR-EVIDENCE';
      const warehouse = await createWarehouse(db, merchant, warehouseCode);
      const branch = await createBranch(db, merchant, branchCode);
      const otherBranch = await createBranch(db, merchant, 'BR-OTHER');
      const account = await db.carrierAccount.create({
        data: {
          merchant_id: merchant,
          warehouse_id: warehouse,
          carrier_code: 'GHN',
          label: 'Statement evidence',
          encrypted_credentials: 'unused',
        },
      });
      const statement = await db.carrierStatement.create({
        data: {
          merchant_id: merchant,
          carrier_account_id: account.id,
          warehouse_id: warehouseCode,
          branch_id: branchCode,
          period_start: new Date('2026-01-01'),
          period_end: new Date('2026-01-07'),
          checksum,
          file_storage_key: 'fixture-statement',
        },
      });
      const accountant = await createActorSession(
        db,
        merchant,
        'ACCOUNTANT',
        [warehouseCode],
        [branch],
        [account.id]
      );
      const wrongAccount = await createActorSession(
        db,
        merchant,
        'ACCOUNTANT',
        [warehouseCode],
        [branch],
        [randomUUID()]
      );
      const wrongBranch = await createActorSession(
        db,
        merchant,
        'ACCOUNTANT',
        [warehouseCode],
        [otherBranch],
        [account.id]
      );
      const warehouseRole = await createActorSession(
        db,
        merchant,
        'WAREHOUSE',
        ['*'],
        ['*'],
        ['*']
      );
      const evidence = {
        file_name: 'bang-ke.png',
        entity_type: 'STATEMENT',
        entity_id: statement.id.toUpperCase(),
        branch_id: branchCode,
        warehouse_id: warehouseCode,
      };
      const key = 'statement-evidence';
      const forbidden = await upload(evidence, warehouseRole.token, key).expect(403);
      assert.equal(forbidden.body.error.code, 'FORBIDDEN');
      const denied = await upload(evidence, wrongBranch.token, key).expect(403);
      assert.equal(denied.body.error.code, 'SCOPE_FORBIDDEN');
      const missing = await upload({ ...evidence, entity_id: randomUUID() }, token, key).expect(
        400
      );
      for (const actorToken of [wrongAccount.token, secondToken]) {
        const hidden = await upload(evidence, actorToken, key).expect(400);
        assert.equal(hidden.body.error.code, 'VALIDATION_ERROR');
        assert.equal(hidden.body.error.message, missing.body.error.message);
        assert.ok(!hidden.text.includes(statement.id));
      }
      const override = await upload(
        { ...evidence, branch_id: otherBranch },
        accountant.token,
        key
      ).expect(400);
      assert.equal(override.body.error.code, 'VALIDATION_ERROR');
      assert.equal(await db.attachment.count({ where: { merchant_id: merchant } }), 0);

      const result = await upload(evidence, accountant.token, key).expect(201);
      const row = result.body.data;
      assert.equal(row.entity_type, 'STATEMENT');
      assert.equal(row.entity_id, statement.id);
      assert.equal(row.branch_id, branch);
      assert.equal(row.warehouse_id, warehouse);
      assert.equal((await storage.headObject(row.storage_key)).exists, true);
      const replay = await upload(evidence, accountant.token, key).expect(201);
      assert.deepEqual(replay.body.data, row);
      assert.equal(await db.attachment.count({ where: { merchant_id: merchant } }), 1);
      await request(server)
        .get(`/api/v1/attachments/${row.id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(404);

      const attachments = `/api/v1/carrier-statements/${statement.id}/attachments`;
      const get = (path: string, actorToken = accountant.token) =>
        request(server).get(path).set('Authorization', `Bearer ${actorToken}`);
      const listed = await get(`${attachments}?page_size=1`).expect(200);
      assert.equal(listed.headers['cache-control'], 'private, no-store');
      assert.equal(listed.body.meta.total, 1);
      assert.deepEqual(listed.body.data, [row]);
      const found = await get(`${attachments}/${row.id}`).expect(200);
      assert.deepEqual(found.body.data, row);
      const download = await get(`${attachments}/${row.id}/download`).expect(200);
      assert.equal(download.headers['content-type'], 'image/png');
      assert.match(download.headers['content-disposition'], /^attachment;/);
      assert.equal(download.headers['x-checksum-sha256'], row.checksum_sha256);
      assert.equal(
        await db.auditLog.count({
          where: { merchant_id: merchant, action: 'ATTACHMENT_ACCESSED', entity_id: row.id },
        }),
        1
      );
      await get(attachments, warehouseRole.token).expect(403);
      await get(attachments, wrongBranch.token).expect(403);
      await get(attachments, wrongAccount.token).expect(404);
      await get(attachments, secondToken).expect(404);
      await get(`${attachments}?entity_type=RETURN`).expect(400);
      await db.attachment.update({
        where: { merchant_id: merchant, id: row.id },
        data: { branch_id: otherBranch },
      });
      const moved = await get(attachments).expect(200);
      assert.equal(moved.body.meta.total, 0);
      await get(`${attachments}/${row.id}/download`).expect(404);

      const statementCsv = Buffer.from('Mã vận đơn,Phí\r\nGHN-1,3000\r\n');
      const csvEvidence = {
        ...evidence,
        file_name: 'bang-ke.csv',
        mime_type: 'text/csv',
        content_base64: statementCsv.toString('base64'),
      };
      const csvKey = 'statement-evidence-csv';
      await upload(csvEvidence, secondToken, csvKey).expect(400);
      await upload(csvEvidence, wrongAccount.token, csvKey).expect(400);
      const uploadedCsv = await upload(csvEvidence, accountant.token, csvKey).expect(201);
      const csvRow = uploadedCsv.body.data;
      assert.equal(csvRow.mime_type, 'text/csv');
      assert.equal(csvRow.entity_id, statement.id);
      assert.equal(csvRow.checksum_sha256, createHash('sha256').update(statementCsv).digest('hex'));
      assert.equal((await storage.headObject(csvRow.storage_key)).exists, true);
      const replayedCsv = await upload(csvEvidence, accountant.token, csvKey).expect(201);
      assert.deepEqual(replayedCsv.body.data, csvRow);
      const csvList = await get(attachments).expect(200);
      assert.equal(csvList.body.meta.total, 1);
      assert.deepEqual(csvList.body.data, [csvRow]);
      const csvDownload = await get(`${attachments}/${csvRow.id}/download`).expect(200);
      assert.match(csvDownload.headers['content-type'], /^text\/csv\b/);
      assert.equal(csvDownload.headers['x-checksum-sha256'], csvRow.checksum_sha256);
      assert.equal(csvDownload.text, statementCsv.toString('utf8'));

      const xlsxEvidence = {
        ...evidence,
        file_name: 'bang-ke.xlsx',
        mime_type: STATEMENT_XLSX_MIME,
        content_base64: statementWorkbook.toString('base64'),
      };
      const xlsxKey = 'statement-evidence-xlsx';
      await upload(xlsxEvidence, secondToken, xlsxKey).expect(400);
      await upload(xlsxEvidence, wrongAccount.token, xlsxKey).expect(400);
      const beforeXlsx = await db.attachment.count({ where: { merchant_id: merchant } });
      const truncated = await upload(
        { ...xlsxEvidence, content_base64: statementWorkbook.subarray(0, -30).toString('base64') },
        accountant.token,
        xlsxKey
      ).expect(400);
      assert.equal(truncated.body.error.code, 'INVALID_FILE_TYPE');
      assert.equal(await db.attachment.count({ where: { merchant_id: merchant } }), beforeXlsx);
      const validXlsx = await upload(xlsxEvidence, accountant.token, xlsxKey).expect(201);
      const xlsxRow = validXlsx.body.data;
      assert.equal(xlsxRow.entity_id, statement.id);
      assert.equal(xlsxRow.mime_type, STATEMENT_XLSX_MIME);
      assert.equal(
        xlsxRow.checksum_sha256,
        createHash('sha256').update(statementWorkbook).digest('hex')
      );
      const xlsxReplay = await upload(xlsxEvidence, accountant.token, xlsxKey).expect(201);
      assert.deepEqual(xlsxReplay.body.data, xlsxRow);
      const xlsxDownload = await get(`${attachments}/${xlsxRow.id}/download`)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      assert.equal(xlsxDownload.headers['content-type'], STATEMENT_XLSX_MIME);
      assert.deepEqual(xlsxDownload.body, statementWorkbook);
    },
    statementWorkbook.length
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

test('AC-COM-06-35 discrepancy images follow the finding and shipment write scope', async () => {
  await withUpload(
    process.env.DATABASE_URL,
    async ({ db, storage, merchant, token, secondToken, server, upload }) => {
      const warehouse = await createWarehouse(db, merchant, 'WH-FINDING');
      const branch = await createBranch(db, merchant, 'BR-FINDING');
      const otherBranch = await createBranch(db, merchant, 'BR-ELSEWHERE');
      const { shipmentId } = await createClaimFixture(db, merchant, {
        shipmentWarehouseId: warehouse,
        shipmentBranchId: branch,
      });
      const finding = await db.discrepancy.create({
        data: {
          merchant_id: merchant,
          warehouse_id: null,
          branch_id: null,
          shipment_id: shipmentId,
          tracking_code: 'GHN-FINDING-FIXTURE',
          type: 'D1_WEIGHT',
        },
      });
      const accountant = await createActorSession(
        db,
        merchant,
        'ACCOUNTANT',
        [warehouse],
        [branch]
      );
      const wrongBranch = await createActorSession(
        db,
        merchant,
        'ACCOUNTANT',
        [warehouse],
        [otherBranch]
      );
      const noPermission = await createActorSession(db, merchant, 'WAREHOUSE', ['*'], ['*']);
      const input = {
        file_name: 'phat-hien.png',
        entity_type: 'DISCREPANCY',
        entity_id: finding.id,
      };
      const key = 'finding-evidence';
      const requestFor = (accessToken: string) => upload(input, accessToken, key);

      await requestFor(noPermission.token).expect(403);
      const missing = await upload({ ...input, entity_id: randomUUID() }, token, key).expect(404);
      for (const accessToken of [secondToken, wrongBranch.token]) {
        const hidden = await requestFor(accessToken).expect(404);
        assert.equal(hidden.body.error.message, missing.body.error.message);
      }
      await upload({ ...input, branch_id: otherBranch }, accountant.token, key).expect(400);
      assert.equal(await db.attachment.count({ where: { merchant_id: merchant } }), 0);

      const result = await requestFor(accountant.token).expect(201);
      const file = result.body.data;
      assert.equal(file.entity_type, 'DISCREPANCY');
      assert.equal(file.entity_id, finding.id);
      assert.equal(file.warehouse_id, warehouse);
      assert.equal(file.branch_id, branch);
      assert.equal((await storage.headObject(file.storage_key)).exists, true);
      assert.deepEqual((await requestFor(accountant.token).expect(201)).body.data, file);
      await request(server)
        .get('/api/v1/attachments/' + file.id)
        .set('Authorization', 'Bearer ' + token)
        .expect(404);

      const secondUpload = await upload(
        {
          ...input,
          file_name: 'phat-hien-2.jpg',
          mime_type: 'image/jpeg',
          content_base64: jpeg.toString('base64'),
        },
        accountant.token,
        'finding-evidence-2'
      ).expect(201);
      const secondFile = secondUpload.body.data;

      const findingAttachments = `/api/v1/findings/${finding.id}/attachments`;
      const getFinding = (path: string, accessToken = accountant.token) =>
        request(server).get(path).set('Authorization', `Bearer ${accessToken}`);
      const page1 = await getFinding(`${findingAttachments}?page=1&page_size=1`).expect(200);
      assert.equal(page1.headers['cache-control'], 'private, no-store');
      assert.equal(page1.body.meta.total, 2);
      assert.equal(page1.body.meta.page, 1);
      assert.equal(page1.body.meta.page_size, 1);
      assert.deepEqual(page1.body.data, [secondFile]);
      const page2 = await getFinding(`${findingAttachments}?page=2&page_size=1`).expect(200);
      assert.equal(page2.body.meta.total, 2);
      assert.deepEqual(page2.body.data, [file]);

      const foundMeta = await getFinding(`${findingAttachments}/${file.id}`).expect(200);
      assert.equal(foundMeta.headers['cache-control'], 'private, no-store');
      assert.deepEqual(foundMeta.body.data, file);

      const downloaded = await getFinding(`${findingAttachments}/${file.id}/download`).expect(200);
      assert.equal(downloaded.headers['content-type'], 'image/png');
      assert.match(downloaded.headers['content-disposition'], /^attachment;/);
      assert.equal(downloaded.headers['x-checksum-sha256'], file.checksum_sha256);
      assert.equal(
        await db.auditLog.count({
          where: { merchant_id: merchant, action: 'ATTACHMENT_ACCESSED', entity_id: file.id },
        }),
        1
      );

      await getFinding(findingAttachments, noPermission.token).expect(403);
      const missingList = await getFinding(
        `/api/v1/findings/${randomUUID()}/attachments`,
        token
      ).expect(404);
      for (const accessToken of [secondToken, wrongBranch.token]) {
        const hiddenList = await getFinding(findingAttachments, accessToken).expect(404);
        assert.equal(hiddenList.body.error.code, 'RESOURCE_NOT_FOUND');
        assert.equal(hiddenList.body.error.message, missingList.body.error.message);
        await getFinding(`${findingAttachments}/${file.id}`, accessToken).expect(404);
        await getFinding(`${findingAttachments}/${file.id}/download`, accessToken).expect(404);
      }
      await getFinding(`${findingAttachments}?entity_type=RETURN`).expect(400);

      await db.attachment.update({
        where: { merchant_id: merchant, id: file.id },
        data: { branch_id: otherBranch },
      });
      await db.attachment.update({
        where: { merchant_id: merchant, id: secondFile.id },
        data: { status: 'DELETED', deleted_at: new Date() },
      });
      const hiddenRows = await getFinding(findingAttachments).expect(200);
      assert.equal(hiddenRows.body.meta.total, 0);
      assert.deepEqual(hiddenRows.body.data, []);
      await getFinding(`${findingAttachments}/${file.id}/download`).expect(404);
      await getFinding(`${findingAttachments}/${secondFile.id}`).expect(404);

      await db.discrepancy.update({ where: { id: finding.id }, data: { branch_id: otherBranch } });
      await requestFor(accountant.token).expect(404);
      await getFinding(findingAttachments).expect(404);
      assert.equal(await db.attachment.count({ where: { merchant_id: merchant } }), 2);
    }
  );
});
