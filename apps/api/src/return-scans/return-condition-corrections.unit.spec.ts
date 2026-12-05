import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { correctionInput } from './return-condition-correction-input';
import { ReturnConditionCorrectionsService } from './return-condition-corrections.service';
import { rewriteConditionPath } from './return-condition-path-guard';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const R1 = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const R2 = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
const R3 = '3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f';
const R4 = '4d5e6f7a-8b9c-4d0e-9f1a-2b3c4d5e6f7a';
const C1 = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';
const CID = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const CHECKER = '8a1c2b3d-0e1f-4a2b-9c3d-4e5f6a7b8c9d';
const USER = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const KEY = 'correct-0001-offline-queue';
const actor = { userId: USER, merchantId: 'm1', role: 'WAREHOUSE' } as ActorContext;
/** The recorded checklist counted 2 of 3 units (ISSUE); the correction counts all 3. */
const FIX = {
  package: 'INTACT',
  seal: 'INTACT',
  item: 'MATCHES',
  received_quantity: 3,
  damage: 'NONE',
  reason: 'MISCOUNTED',
  revision: 1,
};

type Row = Record<string, any>;
const matches = (row: Row, where: Row) =>
  Object.entries(where).every(([k, v]) =>
    v && typeof v === 'object' && 'not' in v ? row[k] != null : row[k] === v
  );

/** R1 scanned and checked by CHECKER; R2 foreign; R3 unscanned; R4 scanned, not checked. */
function shop(warehouse_id: string | null = W1) {
  const shipments: Row[] = ['s1', 's2', 's3', 's4'].map((id, i) => ({
    id,
    merchant_id: id === 's2' ? 'm2' : 'm1',
    order_id: `o${i + 1}`,
    tracking_code: `GHN${i + 1}`,
    branch_id: null,
    warehouse_id,
  }));
  const records: Row[] = [R1, R2, R3, R4].map((id, i) => ({
    id,
    merchant_id: shipments[i].merchant_id,
    shipment_id: shipments[i].id,
    received_at: id === R3 ? null : new Date(),
  }));
  const checks: Row[] = [
    {
      id: C1,
      merchant_id: 'm1',
      return_record_id: R1,
      package_state: 'INTACT',
      seal_state: 'INTACT',
      item_state: 'MATCHES',
      received_quantity: 2,
      expected_quantity: 3,
      damage_state: 'NONE',
      outcome: 'ISSUE',
      checked_at: new Date('2026-12-04T01:00:00Z'),
      checked_by: CHECKER,
      request_hash: 'a'.repeat(64),
      revision: 1,
      corrected_at: null,
      corrected_by: null,
    },
  ];
  const corrections: Row[] = [];
  const audits: Row[] = [];
  const tx = {
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: [W1] }) },
    warehouse: {
      findMany: async () => [
        { id: W1, code: 'WH-1' },
        { id: W2, code: 'WH-2' },
      ],
    },
    branch: { findMany: async () => [] },
    returnRecord: {
      findFirst: async ({ where }: Row) => {
        const r = records.find((x) => matches(x, where));
        return r ? { id: r.id, shipment: shipments.find((s) => s.id === r.shipment_id) } : null;
      },
    },
    returnConditionCheck: {
      findFirst: async ({ where }: Row) => {
        const c = checks.find((x) => matches(x, where));
        return c ? { ...c } : null;
      },
      updateMany: async ({ where, data }: Row) => {
        const hit = checks.filter((c) => matches(c, where));
        for (const c of hit) Object.assign(c, data);
        return { count: hit.length };
      },
    },
    returnConditionCorrection: {
      findFirst: async ({ where }: Row) => corrections.find((c) => matches(c, where)) ?? null,
      findMany: async ({ where }: Row) =>
        corrections.filter((c) => matches(c, where)).sort((a, b) => a.revision - b.revision),
      create: async ({ data }: Row) => {
        const taken = corrections.some(
          (c) =>
            (c.check_id === data.check_id && c.revision === data.revision) ||
            (c.merchant_id === data.merchant_id && c.idempotency_key === data.idempotency_key)
        );
        if (taken)
          throw new Prisma.PrismaClientKnownRequestError('unique', {
            code: 'P2002',
            clientVersion: 'x',
          });
        corrections.push({ ...data });
        return data;
      },
    },
    auditLog: { create: async ({ data }: Row) => audits.push(data) },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  return { checks, corrections, audits, tx, db: db as unknown as PrismaService };
}

function rbacWith(permissions = ['shipment:receive_return'], who = actor) {
  return {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: { ...who },
      permSet: new Set(permissions),
    }),
  } as unknown as RbacService;
}

const svc = (s: ReturnType<typeof shop>, rbac = rbacWith()) =>
  new ReturnConditionCorrectionsService(s.db, rbac);

async function code(run: Promise<unknown>) {
  try {
    await run;
  } catch (e) {
    assert.ok(e instanceof CanonicalApiException);
    const error = (e.getResponse() as Row).error;
    return [e.getStatus(), e.code, error.check_id ?? e.fields?.[0]?.code];
  }
  return assert.fail('expected a canonical error');
}

describe('FEAT-RET-03 A2 read and correct a return condition checklist', () => {
  it('AC-RET-03-06: the checklist is read with its revision; anything else is a canonical 404/403', async () => {
    const s = shop();
    const out = await svc(s).read(actor, R1.toUpperCase(), CID);
    assert.equal(out.data.checklist.id, C1);
    assert.equal(out.data.checklist.outcome, 'ISSUE');
    assert.deepEqual(out.data.checklist.quantity, { received: 2, expected: 3, result: 'SHORT' });
    assert.deepEqual(
      [out.data.revision, out.data.corrected_by, out.data.corrections],
      [1, null, []]
    );
    assert.deepEqual(await code(svc(s).read(actor, R4, CID)), [
      404,
      'CONDITION_NOT_RECORDED',
      undefined,
    ]);
    for (const id of [R2, R3, 'not-a-uuid', 'invalid'])
      assert.deepEqual(await code(svc(s).read(actor, id, CID)), [
        404,
        'RESOURCE_NOT_FOUND',
        undefined,
      ]);
    assert.deepEqual(await code(svc(shop(W2)).read(actor, R1, CID)), [
      404,
      'RESOURCE_NOT_FOUND',
      undefined,
    ]);
    assert.deepEqual(await code(svc(s, rbacWith(['order:view'])).read(actor, R1, CID)), [
      403,
      'FORBIDDEN',
      undefined,
    ]);
    // D9: reading needs only read access, so tenant-wide search reads what it can see.
    const wide = rbacWith(['shipment:receive_return', 'search:tenant_wide']);
    assert.equal((await svc(shop(W2), wide).read(actor, R1, CID)).data.checklist.id, C1);
  });

  it('AC-RET-03-07: a second user corrects the count; the replaced answers become history', async () => {
    const s = shop();
    const out = await svc(s).correct(actor, R1, FIX, KEY, CID);
    const { checklist, revision, corrected_by, corrections } = out.data;
    assert.deepEqual(
      [checklist.outcome, checklist.issues, checklist.quantity.result],
      ['OK', [], 'MATCH']
    );
    // The checker stays the original one; the corrector is the second user.
    assert.deepEqual([checklist.checked_by, revision, corrected_by], [CHECKER, 2, USER]);
    assert.equal(corrections.length, 1);
    assert.deepEqual(
      { ...corrections[0], corrected_at: typeof corrections[0].corrected_at },
      {
        revision: 2,
        reason: 'MISCOUNTED',
        previous: {
          package: 'INTACT',
          seal: 'INTACT',
          item: 'MATCHES',
          received_quantity: 2,
          damage: 'NONE',
          outcome: 'ISSUE',
        },
        corrected_at: 'string',
        corrected_by: USER,
      }
    );
    assert.equal(s.audits.length, 1);
    assert.equal(s.audits[0].action, 'RETURN_CONDITION_CORRECT');
    assert.deepEqual(s.audits[0].old_value, { revision: 1, outcome: 'ISSUE' });
    assert.deepEqual(s.audits[0].new_value, {
      return_record_id: R1,
      revision: 2,
      reason: 'MISCOUNTED',
      outcome: 'OK',
      correlation_id: CID,
    });
    assert.deepEqual((await svc(s).read(actor, R1, CID)).data, out.data);
  });

  it('AC-RET-03-08: the last writer, a stale revision, no change and read-only scope are refused', async () => {
    const checker = { ...actor, userId: CHECKER };
    const s = shop();
    assert.deepEqual(
      await code(svc(s, rbacWith(undefined, checker)).correct(checker, R1, FIX, KEY, CID)),
      [403, 'SECOND_PERSON_REQUIRED', undefined]
    );
    assert.deepEqual(await code(svc(s).correct(actor, R1, { ...FIX, revision: 2 }, KEY, CID)), [
      409,
      'CONDITION_REVISION_STALE',
      C1,
    ]);
    const same = { ...FIX, received_quantity: 2 };
    assert.deepEqual(await code(svc(s).correct(actor, R1, same, KEY, CID)), [
      400,
      'VALIDATION_ERROR',
      'NO_CHANGE',
    ]);
    const wide = rbacWith(['shipment:receive_return', 'search:tenant_wide']);
    assert.deepEqual(await code(svc(shop(W2), wide).correct(actor, R1, FIX, KEY, CID)), [
      403,
      'SCOPE_FORBIDDEN',
      undefined,
    ]);
    assert.deepEqual(await code(svc(s).correct(actor, R4, FIX, KEY, CID)), [
      404,
      'CONDITION_NOT_RECORDED',
      undefined,
    ]);
    assert.deepEqual([s.corrections.length, s.audits.length, s.checks[0].revision], [0, 0, 1]);
    // After the second user's correction, that user is the last writer and the checker may correct.
    await svc(s).correct(actor, R1, FIX, KEY, CID);
    const again = { ...FIX, damage: 'MINOR', reason: 'FOUND_LATER', revision: 2 };
    assert.deepEqual(await code(svc(s).correct(actor, R1, again, `${KEY}-2`, CID)), [
      403,
      'SECOND_PERSON_REQUIRED',
      undefined,
    ]);
    const third = await svc(s, rbacWith(undefined, checker)).correct(
      checker,
      R1,
      again,
      `${KEY}-2`,
      CID
    );
    assert.deepEqual(
      third.data.corrections.map((c) => c.revision),
      [2, 3]
    );
  });

  it('AC-RET-03-09: the same correction replays, its key with another body conflicts, a race retries', async () => {
    const s = shop();
    const first = await svc(s).correct(actor, R1, FIX, KEY, CID);
    assert.deepEqual(
      (await svc(s).correct(actor, R1.toUpperCase(), FIX, KEY, CID)).data,
      first.data
    );
    assert.deepEqual(
      await code(svc(s).correct(actor, R1, { ...FIX, reason: 'MISREAD' }, KEY, CID)),
      [409, 'IDEMPOTENCY_CONFLICT', undefined]
    );
    assert.deepEqual([s.corrections.length, s.audits.length], [1, 1]);
    // Another device corrects revision 1 between this snapshot's read and its write: the retry's
    // new snapshot sees revision 2 and answers stale with the check id.
    const raced = shop();
    const create = raced.tx.returnConditionCorrection.create;
    let once = false;
    raced.tx.returnConditionCorrection.create = async (args: Row) => {
      if (!once) {
        once = true;
        raced.corrections.push({
          check_id: C1,
          revision: 2,
          merchant_id: 'm1',
          idempotency_key: 'k',
        });
        Object.assign(raced.checks[0], {
          revision: 2,
          corrected_at: new Date(),
          corrected_by: CHECKER,
        });
      }
      return create(args);
    };
    assert.deepEqual(await code(svc(raced).correct(actor, R1, FIX, KEY, CID)), [
      409,
      'CONDITION_REVISION_STALE',
      C1,
    ]);
  });

  it('AC-RET-03-09: strict correction body, integer revision and the corrections path guard', () => {
    const fields = (body: unknown, nonInteger: string | null = null) => {
      try {
        correctionInput(body, nonInteger);
      } catch (e) {
        return ((e as CanonicalApiException).fields ?? [])
          .map((f) => `${f.field}:${f.code}`)
          .sort();
      }
      return [];
    };
    assert.deepEqual(fields(FIX), []);
    assert.deepEqual(fields({ ...FIX, reason: 'typo', note: 'x' }), [
      'note:UNKNOWN_FIELD',
      'reason:INVALID',
    ]);
    for (const revision of [0, 1.5, '1', null])
      assert.deepEqual(fields({ ...FIX, revision }), ['revision:INVALID']);
    assert.deepEqual(fields({ ...FIX, item: 'EMPTY' }), ['received_quantity:INCONSISTENT']);
    assert.deepEqual(fields(FIX, 'revision'), ['revision:NOT_INTEGER']);
    assert.ok(!JSON.stringify(fields({ ...FIX, reason: '0901234567' })).includes('0901234567'));
    assert.equal(
      rewriteConditionPath('/api/v1/returns/scans/%FF/condition/corrections'),
      '/api/v1/returns/scans/invalid/condition/corrections'
    );
  });
});
