import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, test } from 'node:test';
import type { ClaimStatusEnum, Prisma } from '@prisma/client';
import type { components } from '@shipde/contracts';
import request from 'supertest';
import {
  accountant,
  app,
  cases,
  db,
  otherOwner,
  owner,
  scoped,
  shop,
  useWorkboxSuite,
} from '../exceptions/exceptions.supertest-support';

type List = components['schemas']['ClaimQueueListResponse']['data'];
type Summary = components['schemas']['ClaimQueueSummaryResponse']['data'];
useWorkboxSuite();

const ticket = 'TICKET_' + randomUUID();
const day = '2026-03-08'; // 23-hour day in New York.
const start = new Date('2026-03-08T05:00:00Z');
let first: string, second: string, assignee: string, tracking: string;
const get = (token: string | null, suffix = '') => {
  const req = request(app.getHttpServer()).get('/api/v1/claims' + suffix);
  return token ? req.set('Authorization', 'Bearer ' + token) : req;
};
const list = async (token: string, query = ''): Promise<List> =>
  (await get(token, query).expect(200)).body.data;
const summary = async (token: string, query = ''): Promise<Summary> =>
  (await get(token, '/summary' + query).expect(200)).body.data;

before(async () => {
  const origin = (key: string) => db.exceptionCase.findUniqueOrThrow({ where: { id: cases[key] } });
  const visible = await origin('soonLowCod');
  const hidden = await origin('later');
  const foreign = await origin('foreign');
  tracking = visible.tracking_code;
  const user = await db.user.findFirstOrThrow({ where: { merchant_id: shop, role: 'WAREHOUSE' } });
  assignee = user.id;
  await db.user.update({ where: { id: assignee }, data: { full_name: '  An  ' } });
  await db.merchant.update({ where: { id: shop }, data: { timezone: 'America/New_York' } });
  const claim = (status: ClaimStatusEnum, extra: Partial<Prisma.ClaimUncheckedCreateInput> = {}) =>
    db.claim.create({
      data: {
        merchant_id: shop,
        shipment_id: visible.shipment_id,
        claim_type: 'LOST',
        carrier_ticket: ticket,
        status,
        created_at: start,
        updated_at: start,
        deadline_at: start,
        requested_amount: 500n,
        accepted_amount: 300n,
        recovered_amount: 175n,
        ...extra,
      },
    });
  first = (await claim('ACCEPTED', { assigned_to: assignee })).id;
  second = (await claim('SUBMITTED', { deadline_at: new Date(start.getTime() - 1000) })).id;
  await claim('IN_REVIEW', { warehouse_id: hidden.warehouse_id });
  await claim('REJECTED', { shipment_id: hidden.shipment_id });
  await claim('CLOSED', { merchant_id: foreign.merchant_id, shipment_id: foreign.shipment_id });
  // Separate single-column FKs allow a legacy claim to point at a shipment belonging to another shop.
  await claim('CLOSED', { shipment_id: foreign.shipment_id });
  await claim('DRAFT', { created_at: new Date('2026-03-09T03:59:59.999Z'), carrier_ticket: null });
  await claim('DRAFT', { created_at: new Date('2026-03-09T04:00:00Z'), carrier_ticket: null });
  for (const [location, status] of [
    [visible.warehouse_id, 'ACTIVE'],
    [hidden.warehouse_id, 'ACTIVE'],
    [visible.warehouse_id, 'ARCHIVED'],
  ] as const) {
    await db.attachment.create({
      data: {
        merchant_id: shop,
        entity_type: 'CLAIM',
        entity_id: first,
        warehouse_id: location,
        status,
        uploaded_by: assignee,
        file_name: 'photo.png',
        file_size: 32n,
        mime_type: 'image/png',
        checksum_sha256: 'a'.repeat(64),
        storage_key: randomUUID(),
        storage_bucket: 'fixture',
      },
    });
  }
});

test('the same exact ticket is scoped before counting and paging by claim and shipment location', async () => {
  const query = '?q=' + encodeURIComponent('  ' + ticket + '  ');
  const sorted = [first, second].sort();
  const rows = await list(scoped, query);
  assert.deepEqual(
    rows.items.map((item) => item.id),
    sorted
  );
  assert.equal(rows.total, 2);
  assert.deepEqual(await summary(scoped, query), {
    total: 2,
    by_status: {
      DRAFT: 0,
      SUBMITTED: 1,
      IN_REVIEW: 0,
      ACCEPTED: 1,
      REJECTED: 0,
      CLOSED: 0,
    },
  });
  assert.deepEqual(
    (await list(scoped, query + '&status=ACCEPTED')).items.map((i) => i.id),
    [first]
  );
  for (const sort of ['updated_at:desc', 'created_at:desc']) {
    for (const [index, id] of sorted.entries()) {
      const page = await list(scoped, query + '&sort=' + sort + '&page_size=1&page=' + (index + 1));
      assert.deepEqual(
        [page.total, page.page, page.page_size, page.items.map((i) => i.id)],
        [2, index + 1, 1, [id]]
      );
    }
  }
  assert.deepEqual(
    (await list(scoped, query + '&sort=carrier_deadline:asc')).items.map((i) => i.id),
    [second, first]
  );
  assert.equal((await list(owner, query)).total, 4);
  assert.equal((await summary(owner, query)).total, 4);
  assert.equal((await summary(otherOwner, query)).total, 1);
  assert.equal((await list(otherOwner, '?q=' + tracking)).total, 0);
  assert.equal((await summary(scoped, '?q=' + ticket.slice(0, -1))).total, 0);
});

test('combined filters use shop-local calendar days and expose only the queue projection', async () => {
  const dates = '?q=' + tracking + '&created_from=' + day + '&created_to=' + day;
  assert.equal((await list(scoped, dates)).total, 3);
  assert.equal((await summary(scoped, dates)).total, 3);
  const filters = dates + '&carrier=GHN&type=LOST&assignee_id=' + assignee;
  const result = await list(scoped, filters);
  assert.deepEqual(result.items, [
    {
      id: first,
      tracking_code: tracking,
      carrier_code: 'GHN',
      claim_type: 'LOST',
      status: 'ACCEPTED',
      carrier_ticket: ticket,
      evidence_count: 1,
      assignee_display_name: 'An',
      requested_amount: 500,
      accepted_amount: 300,
      deadline_at: start.toISOString(),
      created_at: start.toISOString(),
      updated_at: start.toISOString(),
    },
  ]);
  assert.equal((await summary(scoped, filters)).by_status.ACCEPTED, result.total);
  assert.equal((await list(scoped, dates + '&type=COD')).total, 0);
  assert.equal((await summary(scoped, dates + '&carrier=JT')).total, 0);
  assert.equal((await list(scoped, '?status=SUBMITTED')).items[0].assignee_display_name, null);
  const response = await get(scoped).expect(200);
  assert.equal(response.headers['cache-control'], 'private, no-store');
  assert.equal(response.headers.etag, undefined);
});

test('both routes enforce session and permission before rejecting invalid filters', async () => {
  for (const suffix of ['', '/summary']) {
    const invalid = suffix + '?merchant_id=' + shop;
    for (const [token, status, code] of [
      [null, 401, 'UNAUTHENTICATED'],
      [accountant, 403, 'FORBIDDEN'],
      [owner, 400, 'VALIDATION_ERROR'],
    ] as const) {
      const response = await get(token, invalid).expect(status);
      assert.equal(response.body.error.code, code);
      assert.equal(response.body.data, undefined);
    }
    await get(owner, suffix + '?q=A&q=B').expect(400);
  }
  await get(owner, '/summary?status=ACCEPTED').expect(400);
});
