import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { BranchActivityResponse } from '@shipde/contracts';
import {
  app,
  branch,
  branchEvents,
  db,
  denied,
  event,
  get,
  other,
  owner,
  platformEvent,
  session,
  shop,
  useActivitySuite,
} from './activity.supertest-support';

useActivitySuite();

test('AC-COM-07-08 visits tied events once while newer events arrive', async () => {
  const { id } = await branch();
  const created_at = new Date('2026-10-01T00:00:00.000Z');
  const original = await Promise.all(Array.from({ length: 3 }, () => event(id, { created_at })));
  const expected = original
    .map((row) => row.id)
    .sort()
    .reverse();
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < expected.length; i++) {
    const query = cursor ? { limit: 1, cursor } : { limit: 1 };
    const { body } = await get(id).query(query).expect(200);
    const page: BranchActivityResponse['data'] = body.data;
    assert.equal(page.items.length, 1);
    seen.push(page.items[0].id);
    cursor = page.next_cursor;
    assert.equal(Boolean(cursor), i + 1 < expected.length);
    if (i === 0) await event(id, { created_at: new Date(created_at.getTime() + 1000) });
  }
  assert.deepEqual(seen, expected);
  const fresh = (await get(id).expect(200)).body.data.items;
  assert.equal(fresh.length, 4);
  assert.ok(!seen.includes(fresh[0].id));
});

test('AC-COM-07-08 keeps microsecond order inside one millisecond', async () => {
  const { id } = await branch();
  const tail = randomUUID().slice(24);
  const low = `00000000-0000-4000-8000-${tail}`;
  const high = `ffffffff-ffff-4fff-bfff-${tail}`;
  for (const [rowId, at] of [
    [high, '2026-10-02T00:00:00.000100Z'],
    [low, '2026-10-02T00:00:00.000200Z'],
  ])
    await db.$executeRaw`INSERT INTO audit_logs (id, merchant_id, entity_type, entity_id, action, reason, created_at)
      VALUES (${rowId}::uuid, ${shop}::uuid, 'branch', ${id}, 'BRANCH_UPDATED', 'correlation_id:us', ${at}::timestamptz)`;
  const first = (await get(id).query({ limit: 1 }).expect(200)).body.data;
  const second = (await get(id).query({ limit: 1, cursor: first.next_cursor }).expect(200)).body
    .data;
  assert.deepEqual([first.items[0].id, second.items[0].id], [low, high]);
});

test('AC-COM-07-01 returns a legacy event stored with mixed-case branch ID', async () => {
  // A chosen ID with a fixed letter prefix, so the stored form always mixes cases.
  const id = `abcdef00-0000-4000-8000-${randomUUID().slice(24)}`;
  await db.branch.create({ data: { id, merchant_id: shop, code: id, name: 'Legacy branch' } });
  const mixed = 'aBcDeF00' + id.slice(8);
  assert.ok(mixed !== id && mixed !== id.toUpperCase());
  const legacy = await event(mixed, { created_at: new Date('2026-09-01T00:00:00.000Z') });
  await event(id);
  const first = (await get(id).query({ limit: 1 }).expect(200)).body.data;
  const second = (await get(id).query({ limit: 1, cursor: first.next_cursor }).expect(200)).body
    .data;
  assert.equal(second.items[0].id, legacy.id);
});

test('AC-COM-07-09 rejects invalid pagination and accepts a corrected request', async () => {
  const a = await branch();
  const b = await branch();
  await event(a.id);
  await event(a.id);
  const cursor = (await get(a.id).query({ limit: 1 }).expect(200)).body.data.next_cursor;
  assert.ok(cursor);
  for (const query of [
    { cursor },
    { cursor: 'PRIVATE_FIXTURE' },
    { limit: 0 },
    { limit: 101 },
    { limit: '1.5' },
  ]) {
    const correlation = randomUUID();
    const bad = await get(b.id, owner.token, correlation).query(query).expect(400);
    denied(bad.body, 'VALIDATION_ERROR');
    assert.equal(bad.headers['x-correlation-id'], correlation);
    assert.equal(bad.body.meta.correlation_id, correlation);
    assert.doesNotMatch(JSON.stringify(bad.body), /PRIVATE_FIXTURE|activity-shared/);
  }
  assert.deepEqual((await get(b.id).query({ limit: 1 }).expect(200)).body.data, {
    items: [],
    next_cursor: null,
  });
});
