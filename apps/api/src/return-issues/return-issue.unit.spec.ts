import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { UnreadableIssueBody } from './return-issue-input';
import { ReturnIssueService } from './return-issue.service';

const WAYBILL = 'GHN-RET-0006';
const CORRELATION = '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f';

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
  const shipmentId = randomUUID();
  const evidence = [randomUUID(), randomUUID()];
  const state = {
    lockedPerms: perms,
    scopes: ['*'],
    receivedAt: new Date() as Date | null,
    evidence: evidence as string[],
    /** Scopes the user holds once the commit transaction starts (a grant removed meanwhile). */
    commitScopes: undefined as string[] | undefined,
    storeScopes: ['*'],
    /** Per-attachment warehouse and branch (COM-06); unset means none recorded. */
    placement: {} as Record<string, { warehouse_id?: string | null; branch_id?: string | null }>,
  };
  const cases: any[] = [];
  const discrepancies: any[] = [];
  const audits: any[] = [];
  const own = (where: any) =>
    where.merchant_id === merchantId &&
    (where.id === returnId || where.OR?.some((o: any) => o.id === returnId));
  const db: any = {
    returnRecord: {
      findFirst: async ({ where }: any) =>
        own(where)
          ? {
              id: returnId,
              tracking_code: WAYBILL,
              received_at: state.receivedAt,
              shipment_id: shipmentId,
              return_warehouse_id: 'warehouse',
              shipment: { branch_id: 'branch', warehouse_id: 'other-warehouse' },
            }
          : null,
      // One return in the shop: no other return answers to its ID or waybill.
      findMany: async () => [],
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
    $queryRaw: async (_sql: TemplateStringsArray, id: string, merchant: string) =>
      id === returnId && merchant === merchantId ? [{ id }] : [],
    returnIssueCase: {
      findFirst: async ({ where }: any) =>
        cases.find((c) => Object.entries(where).every(([k, v]) => c[k] === v)) ?? null,
      create: async ({ data }: any) => {
        const row = { id: randomUUID(), opened_at: new Date(), ...data };
        cases.push(row);
        return row;
      },
    },
    attachment: {
      findMany: async ({ where }: any) =>
        where.merchant_id === merchantId &&
        (where.id?.in || (where.status === 'ACTIVE' && where.deleted_at === null))
          ? evidence
              .filter((id) => (where.id?.in ?? state.evidence).includes(id))
              .map((id) => ({ id, warehouse_id: null, branch_id: null, ...state.placement[id] }))
              .filter((row) => matches(row, { AND: where.AND ?? [] }))
              .map(({ id }) => ({ id }))
          : [],
    },
    discrepancy: {
      create: async ({ data }: any) => {
        const row = { id: randomUUID(), ...data };
        discrepancies.push(row);
        return { id: row.id };
      },
    },
    auditLog: { create: async ({ data }: any) => audits.push(data) },
  };
  db.$transaction = async (fn: (tx: unknown) => unknown) => {
    if (state.commitScopes) state.scopes = state.commitScopes;
    return fn(db);
  };
  const rbac = {
    getActorPermissions: async () => perms,
    lockAndAuthorizeActor: async () => ({ permSet: new Set(state.lockedPerms) }),
  };
  const service = new ReturnIssueService(db, rbac as never);
  const open = (
    body: unknown = { issue_type: 'DAMAGED' },
    id: string = returnId,
    corr = CORRELATION
  ) => service.open(actor, id, body, corr);
  const written = () => cases.length + discrepancies.length + audits.length;
  return {
    db,
    actor,
    returnId,
    shipmentId,
    evidence,
    state,
    cases,
    discrepancies,
    audits,
    open,
    written,
  };
}

const rejects = (status: number, code: string) => (e: unknown) =>
  e instanceof CanonicalApiException && e.getStatus() === status && e.code === code;

test('AC-RET-06-01 opens a case with a discrepancy, the evidence snapshot and one audit row', async () => {
  const s = setup();
  const { created, data } = await s.open({ issue_type: 'MISSING_ITEM' });
  assert.equal(created, true);
  assert.equal(data.return_id, s.returnId);
  assert.equal(data.issue_type, 'MISSING_ITEM');
  assert.equal(data.waybill, WAYBILL);
  assert.deepEqual(data.evidence_attachment_ids, s.evidence);
  assert.equal(data.opened_by, (s.actor as any).userId);
  assert.ok(!Number.isNaN(Date.parse(data.opened_at)));
  assert.equal(s.discrepancies.length, 1);
  const d = s.discrepancies[0];
  assert.equal(data.discrepancy_id, d.id);
  assert.equal(d.type, 'R1_RETURN_GOODS');
  assert.equal(d.amount, 0n);
  assert.equal(d.status, 'OPEN');
  assert.equal(d.shipment_id, s.shipmentId);
  assert.equal(d.tracking_code, WAYBILL);
  assert.equal(d.warehouse_id, 'warehouse');
  assert.equal(d.branch_id, 'branch');
  assert.deepEqual(d.evidence_files, s.evidence);
  assert.equal(s.audits.length, 1);
  assert.equal(s.audits[0].action, 'RETURN_ISSUE_OPENED');
  assert.equal(s.audits[0].new_value.correlation_id, CORRELATION);
  assert.equal(s.audits[0].new_value.evidence_count, 2);
  assert.ok(!JSON.stringify(s.audits[0]).includes(WAYBILL));
});

test('AC-RET-06-02 a closed body: unknown, missing or invalid issue types store nothing', async () => {
  const s = setup();
  const fieldCodes = async (body: unknown) => {
    const err = await s.open(body).then(
      () => assert.fail('accepted'),
      (e: CanonicalApiException) => e
    );
    assert.ok(rejects(400, 'VALIDATION_ERROR')(err));
    return (err.fields ?? []).map((f) => `${f.field}:${f.code}`);
  };
  assert.deepEqual(await fieldCodes({ issue_type: 'DAMAGED', waybill: 'X', amount: 5 }), [
    'waybill:UNKNOWN_FIELD',
    'amount:UNKNOWN_FIELD',
  ]);
  assert.deepEqual(await fieldCodes({}), ['issue_type:REQUIRED']);
  assert.deepEqual(await fieldCodes([]), ['body:INVALID_TYPE']);
  for (const issue_type of ['LOST-0912345678', 'damaged', 3, null]) {
    assert.deepEqual(await fieldCodes({ issue_type }), ['issue_type:INVALID_VALUE']);
  }
  const err = await s.open({ issue_type: 'LOST-0912345678' }).catch((e) => e);
  assert.ok(!JSON.stringify(err.getResponse()).includes('0912345678'));
  assert.equal(s.written(), 0);
});

test('AC-RET-06-03 permission before the return; one 404; scope enforced; nothing written', async () => {
  const denied = setup([]);
  await assert.rejects(denied.open({ issue_type: 'DAMAGED' }, '%FF'), rejects(403, 'FORBIDDEN'));
  const s = setup();
  for (const id of ['invalid', ` ${s.returnId}`, randomUUID()])
    await assert.rejects(s.open({ issue_type: 'DAMAGED' }, id), rejects(404, 'RETURN_NOT_FOUND'));
  // The body is read only after the return and scope checks.
  await assert.rejects(s.open({ bad: 1 }, randomUUID()), rejects(404, 'RETURN_NOT_FOUND'));
  s.state.scopes = ['another-warehouse'];
  await assert.rejects(s.open(), rejects(403, 'SCOPE_FORBIDDEN'));
  assert.equal(s.written(), 0);
});

test('AC-RET-06-04 one case per return and issue type; a repeat returns the stored case', async () => {
  const s = setup();
  const first = await s.open({ issue_type: 'DAMAGED' });
  const again = await s.open({ issue_type: 'DAMAGED' });
  assert.equal(again.created, false);
  assert.deepEqual(again.data, first.data);
  const wrong = await s.open({ issue_type: 'WRONG_ITEM' });
  assert.equal(wrong.created, true);
  assert.notEqual(wrong.data.discrepancy_id, first.data.discrepancy_id);
  assert.equal(s.cases.length, 2);
  assert.equal(s.discrepancies.length, 2);
  assert.equal(s.audits.length, 2);
});

test('AC-RET-06-05 not received, no evidence or a grant revoked at commit opens nothing', async () => {
  const s = setup();
  s.state.receivedAt = null;
  await assert.rejects(s.open(), rejects(409, 'RETURN_NOT_RECEIVED'));
  s.state.receivedAt = new Date();
  s.state.evidence = [];
  await assert.rejects(s.open(), rejects(409, 'EVIDENCE_REQUIRED'));
  s.state.evidence = s.evidence;
  s.state.lockedPerms = [];
  await assert.rejects(s.open(), rejects(403, 'FORBIDDEN'));
  s.state.lockedPerms = ['iam:shop_config'];
  s.state.commitScopes = [];
  await assert.rejects(s.open(), rejects(403, 'SCOPE_FORBIDDEN'));
  assert.equal(s.written(), 0);
});

test('AC-RET-06-06 a non-UUID correlation id never reaches the audit row', async () => {
  const s = setup();
  await s.open({ issue_type: 'DAMAGED' }, s.returnId, 'phone-0912345678');
  assert.equal(s.audits[0].new_value.correlation_id, null);
  assert.ok(s.audits[0].reason.startsWith('Opened return issue case '));
  assert.ok(!JSON.stringify(s.audits[0]).includes('0912345678'));
});

test('AC-RET-06-03 an unreadable body is raised only after the session, return and scope checks', async () => {
  const s = setup();
  for (const status of [400, 413] as const) {
    const body = new UnreadableIssueBody(status);
    for (const id of ['invalid', randomUUID()])
      await assert.rejects(s.open(body, id), rejects(404, 'RETURN_NOT_FOUND'));
    s.state.scopes = ['another-warehouse'];
    await assert.rejects(s.open(body), rejects(403, 'SCOPE_FORBIDDEN'));
    s.state.scopes = ['*'];
    const code = status === 400 ? 'VALIDATION_ERROR' : 'PAYLOAD_TOO_LARGE';
    await assert.rejects(s.open(body), rejects(status, code));
  }
  await assert.rejects(
    setup([]).open(new UnreadableIssueBody(400), 'invalid'),
    rejects(403, 'FORBIDDEN')
  );
  assert.equal(s.written(), 0);
});

test('AC-RET-06-05 evidence outside the actor warehouse or branch scope is neither shown nor counted', async () => {
  const s = setup();
  const [visible, hidden] = s.evidence;
  s.state.scopes = ['warehouse'];
  s.state.storeScopes = ['branch'];
  s.state.placement[hidden] = { warehouse_id: 'restricted-warehouse' };
  const { data } = await s.open({ issue_type: 'DAMAGED' });
  assert.deepEqual(data.evidence_attachment_ids, [visible]);
  assert.deepEqual(s.discrepancies[0].evidence_files, [visible]);
  assert.equal(s.audits[0].new_value.evidence_count, 1);
  // Restricted evidence alone does not satisfy the evidence requirement.
  s.state.placement[visible] = { branch_id: 'restricted-branch' };
  await assert.rejects(s.open({ issue_type: 'WRONG_ITEM' }), rejects(409, 'EVIDENCE_REQUIRED'));
  // A wildcard grant still sees every attachment.
  s.state.scopes = ['*'];
  s.state.storeScopes = ['*'];
  const all = await s.open({ issue_type: 'MISSING_ITEM' });
  assert.deepEqual(all.data.evidence_attachment_ids, s.evidence);
});

test('AC-RET-06-05 a replayed case shows only the stored evidence inside the actor scope', async () => {
  const s = setup();
  const [visible, hidden] = s.evidence;
  s.state.placement[hidden] = { warehouse_id: 'restricted-warehouse' };
  // A wildcard owner opens the case with both attachments.
  const first = await s.open({ issue_type: 'DAMAGED' });
  assert.deepEqual(first.data.evidence_attachment_ids, s.evidence);
  // A scoped operator replays it: the out-of-scope id must not leak.
  s.state.scopes = ['warehouse'];
  s.state.storeScopes = ['branch'];
  const again = await s.open({ issue_type: 'DAMAGED' });
  assert.equal(again.created, false);
  assert.equal(again.data.id, first.data.id);
  assert.deepEqual(again.data.evidence_attachment_ids, [visible]);
  // D4: with every stored id outside the scope the replay is still the stored case, evidence [].
  s.state.placement[visible] = { branch_id: 'restricted-branch' };
  const empty = await s.open({ issue_type: 'DAMAGED' });
  assert.equal(empty.created, false);
  assert.deepEqual(empty.data.evidence_attachment_ids, []);
  // The stored snapshot itself is unchanged.
  assert.deepEqual(s.cases[0].evidence_attachment_ids, s.evidence);
  assert.equal(s.cases.length, 1);
  assert.equal(s.audits.length, 1);
});

test('AC-RET-06-03 a return whose waybill equals the path UUID never authorizes that return', async () => {
  const s = setup();
  // Return A (the path id) sits in a restricted warehouse; an in-scope return B carries A's UUID
  // as its tracking code. Prisma's findFirst over `id OR tracking_code` may pick B.
  const original = s.db.returnRecord.findFirst;
  s.db.returnRecord.findFirst = async (args: any) => {
    const row = await original(args);
    if (row && args.where.OR?.some((o: any) => o.tracking_code === s.returnId))
      return {
        ...row,
        id: randomUUID(),
        tracking_code: s.returnId,
        return_warehouse_id: 'allowed',
      };
    return row ? { ...row, return_warehouse_id: 'restricted-warehouse' } : row;
  };
  // A case already exists on A (opened by a wildcard owner).
  s.cases.push({
    id: randomUUID(),
    merchant_id: (s.actor as any).merchantId,
    return_record_id: s.returnId,
    discrepancy_id: randomUUID(),
    issue_type: 'DAMAGED',
    waybill: WAYBILL,
    evidence_attachment_ids: [],
    opened_by: randomUUID(),
    opened_at: new Date(),
  });
  s.state.scopes = ['allowed'];
  s.state.storeScopes = ['*'];
  for (const issue_type of ['DAMAGED', 'WRONG_ITEM'])
    await assert.rejects(s.open({ issue_type }), rejects(403, 'SCOPE_FORBIDDEN'));
  assert.equal(s.cases.length, 1);
  assert.equal(s.discrepancies.length + s.audits.length, 0);
});
