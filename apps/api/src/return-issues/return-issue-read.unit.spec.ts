import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { ReturnIssueReadService } from './return-issue-read.service';

/** Evaluates the AND / OR / null / `in` subset of a Prisma where clause on one row. */
function matches(row: Record<string, unknown>, where: any): boolean {
  return Object.entries(where).every(([key, cond]: [string, any]) => {
    if (key === 'AND') return cond.every((w: any) => matches(row, w));
    if (key === 'OR') return cond.some((w: any) => matches(row, w));
    if (cond && typeof cond === 'object' && 'in' in cond) return cond.in.includes(row[key]);
    return row[key] === cond;
  });
}

function setup(perms = ['shipment:receive_return']) {
  const merchantId = randomUUID();
  const actor = { merchantId, userId: randomUUID(), sessionId: randomUUID() } as never;
  const returnId = randomUUID();
  const [e1, e2, e3] = [randomUUID(), randomUUID(), randomUUID()];
  const state = {
    scopes: ['*'],
    storeScopes: ['*'],
    placement: {} as Record<string, { warehouse_id?: string | null }>,
    calls: [] as string[],
  };
  const file = (id: string, at: number) => ({
    id,
    merchant_id: merchantId,
    entity_type: 'RETURN',
    file_name: 'nguyen-van-a.png',
    storage_key: `private/${id}`,
    uploaded_by: 'someone',
    mime_type: 'image/png',
    file_size: 2048n,
    checksum_sha256: 'a'.repeat(64),
    status: 'ACTIVE',
    created_at: new Date(at),
  });
  const files = [file(e1, 1000), file(e2, 2000), file(e3, 3000)];
  const discrepancy = (id: string) => ({
    id,
    type: 'R1_RETURN_GOODS',
    status: 'OPEN',
    amount: 0n,
    resolved_at: null,
  });
  const cases = [
    {
      id: randomUUID(),
      merchant_id: merchantId,
      return_record_id: returnId,
      issue_type: 'DAMAGED',
      waybill: 'GHN-RET-0006',
      // Stored order is kept, not attachment order.
      evidence_attachment_ids: [e2, e1],
      opened_by: randomUUID(),
      opened_at: new Date(5000),
      discrepancy: discrepancy(randomUUID()),
    },
    {
      id: randomUUID(),
      merchant_id: merchantId,
      return_record_id: returnId,
      issue_type: 'MISSING_ITEM',
      waybill: 'GHN-RET-0006',
      evidence_attachment_ids: [e3],
      opened_by: randomUUID(),
      opened_at: new Date(6000),
      discrepancy: discrepancy(randomUUID()),
    },
  ];
  const caseWhere = (where: any) => (c: any) =>
    c.merchant_id === where.merchant_id &&
    c.return_record_id === where.return_record_id &&
    where.discrepancy?.merchant_id === merchantId &&
    (where.id === undefined || c.id === where.id);
  const own = (where: any) =>
    where.merchant_id === merchantId &&
    (where.id === returnId || where.OR?.some((o: any) => o.id === returnId));
  const track =
    (name: string, fn: (...args: any[]) => unknown) =>
    async (...args: any[]) => {
      state.calls.push(name);
      return fn(...args);
    };
  const db: any = {
    returnRecord: {
      findFirst: track('returnRecord.findFirst', ({ where }: any) =>
        own(where)
          ? { id: returnId, return_warehouse_id: 'warehouse', shipment: { branch_id: 'branch' } }
          : null
      ),
    },
    user: {
      findFirst: async () => ({
        status: 'active',
        warehouse_scopes: state.scopes,
        store_scopes: state.storeScopes,
      }),
    },
    warehouse: { findFirst: async () => null, findMany: async () => [] },
    branch: { findFirst: async () => null, findMany: async () => [] },
    returnIssueCase: {
      findMany: track('returnIssueCase.findMany', ({ where, orderBy }: any) => {
        assert.deepEqual(orderBy, [{ opened_at: 'asc' }, { id: 'asc' }]);
        return cases.filter(caseWhere(where));
      }),
      findFirst: track(
        'returnIssueCase.findFirst',
        ({ where }: any) => cases.find(caseWhere(where)) ?? null
      ),
    },
    attachment: {
      findMany: track('attachment.findMany', ({ where, select }: any) =>
        files
          .map((f) => ({ warehouse_id: null, branch_id: null, ...f, ...state.placement[f.id] }))
          .filter((f) => matches(f, where))
          .map((f) => Object.fromEntries(Object.keys(select).map((k) => [k, (f as any)[k]])))
      ),
    },
  };
  const rbac = { getActorPermissions: async () => perms };
  const service = new ReturnIssueReadService(db, rbac as never);
  return { service, actor, returnId, cases, state, evidence: [e1, e2, e3] };
}

const rejects = (status: number, code: string) => (e: unknown) =>
  e instanceof CanonicalApiException && e.getStatus() === status && e.code === code;

test('AC-RET-06-09 lists cases with their discrepancy and evidence metadata; shows one', async () => {
  const s = setup();
  const [e1, e2, e3] = s.evidence;
  const list = await s.service.list(s.actor, s.returnId);
  assert.deepEqual(
    list.map((c) => c.id),
    s.cases.map((c) => c.id)
  );
  const first = list[0];
  assert.equal(first.issue_type, 'DAMAGED');
  assert.equal(first.waybill, 'GHN-RET-0006');
  assert.equal(first.opened_at, new Date(5000).toISOString());
  assert.deepEqual(first.discrepancy, {
    id: s.cases[0].discrepancy.id,
    type: 'R1_RETURN_GOODS',
    status: 'OPEN',
    amount: 0,
    resolved_at: null,
  });
  assert.deepEqual(
    first.evidence.map((e) => e.id),
    [e2, e1]
  );
  assert.deepEqual(first.evidence[0], {
    id: e2,
    mime_type: 'image/png',
    file_size: 2048,
    checksum_sha256: 'a'.repeat(64),
    status: 'ACTIVE',
    uploaded_at: new Date(2000).toISOString(),
  });
  assert.deepEqual(
    list[1].evidence.map((e) => e.id),
    [e3]
  );
  const text = JSON.stringify(list);
  for (const hidden of ['nguyen-van-a', 'private/', 'someone', 'merchant_id'])
    assert.ok(!text.includes(hidden), hidden);
  const shown = await s.service.get(s.actor, s.returnId, s.cases[1].id);
  assert.deepEqual(shown, list[1]);
  // Reads only: no create, update, lock or transaction was reached.
  assert.ok(s.state.calls.every((c) => c.endsWith('.findFirst') || c.endsWith('.findMany')));
});

test('AC-RET-06-10 a malformed, unknown or other-return case id is one 404', async () => {
  const s = setup();
  const other = setup();
  for (const id of ['invalid', randomUUID(), other.cases[0].id, ` ${s.cases[0].id}`])
    await assert.rejects(
      s.service.get(s.actor, s.returnId, id),
      rejects(404, 'ISSUE_CASE_NOT_FOUND')
    );
});

test('AC-RET-06-11 permission before the return; one 404; scope enforced', async () => {
  const denied = setup([]);
  await assert.rejects(denied.service.list(denied.actor, 'invalid'), rejects(403, 'FORBIDDEN'));
  await assert.rejects(
    denied.service.get(denied.actor, denied.returnId, denied.cases[0].id),
    rejects(403, 'FORBIDDEN')
  );
  const s = setup();
  const other = setup();
  for (const id of ['invalid', randomUUID(), other.returnId]) {
    await assert.rejects(s.service.list(s.actor, id), rejects(404, 'RETURN_NOT_FOUND'));
    await assert.rejects(
      s.service.get(s.actor, id, s.cases[0].id),
      rejects(404, 'RETURN_NOT_FOUND')
    );
  }
  s.state.scopes = ['another-warehouse'];
  await assert.rejects(s.service.list(s.actor, s.returnId), rejects(403, 'SCOPE_FORBIDDEN'));
  await assert.rejects(
    s.service.get(s.actor, s.returnId, s.cases[0].id),
    rejects(403, 'SCOPE_FORBIDDEN')
  );
  assert.ok(!s.state.calls.includes('returnIssueCase.findMany'));
});

test('AC-RET-06-12 evidence outside the reader scope is neither listed nor counted', async () => {
  const s = setup();
  const [e1, e2, e3] = s.evidence;
  s.state.placement[e1] = { warehouse_id: 'restricted' };
  s.state.placement[e2] = { warehouse_id: 'warehouse' };
  s.state.placement[e3] = { warehouse_id: 'restricted' };
  // Wildcard reader: every stored id.
  const all = await s.service.list(s.actor, s.returnId);
  assert.deepEqual(
    all.map((c) => c.evidence.map((e) => e.id)),
    [[e2, e1], [e3]]
  );
  s.state.scopes = ['warehouse'];
  const scoped = await s.service.list(s.actor, s.returnId);
  assert.deepEqual(
    scoped.map((c) => c.evidence.map((e) => e.id)),
    [[e2], []]
  );
  const shown = await s.service.get(s.actor, s.returnId, s.cases[1].id);
  assert.deepEqual(shown.evidence, []);
  assert.ok(!JSON.stringify(scoped).includes(e1));
});
