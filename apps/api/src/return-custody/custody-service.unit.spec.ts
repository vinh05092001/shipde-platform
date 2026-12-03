import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { ReturnCustodyService } from './custody.service';

const M = '00000000-0000-4000-8000-00000000000a';
const RETURN_ID = '00000000-0000-4000-8000-0000000000f1';
const WH1 = '00000000-0000-4000-8000-0000000000b1';
const WH2 = '00000000-0000-4000-8000-0000000000b2';
const uid = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const W1 = uid(1); // warehouse staff on WH1
const W2 = uid(2); // warehouse staff on WH1 (receiver)
const W3 = uid(3); // warehouse staff on WH2 only
const ACC = uid(4); // accountant: audit:view on WH1
const WIDE = uid(5); // tenant-wide reader who may not write
const KEY = 'handover-key-0001';

type User = { role: string; perms: string[]; wh: string[]; status?: string };
const USERS: Record<string, User> = {
  [W1]: { role: 'WAREHOUSE', perms: ['shipment:receive_return'], wh: ['WH1'] },
  [W2]: { role: 'WAREHOUSE', perms: ['shipment:receive_return'], wh: [WH1] },
  [W3]: { role: 'WAREHOUSE', perms: ['shipment:receive_return'], wh: ['WH2'] },
  [ACC]: { role: 'ACCOUNTANT', perms: ['audit:view'], wh: ['WH1'] },
  [WIDE]: { role: 'WAREHOUSE', perms: ['shipment:receive_return', 'search:tenant_wide'], wh: [] },
};

function world(opts: { sessionIdleDays?: number } = {}) {
  const events: any[] = [];
  const isolation: unknown[] = [];
  const wheres: any[] = [];
  const pick = (where: any) =>
    (wheres.push(where), events)
      .filter((e) =>
        Object.entries(where).every(([k, v]: [string, any]) =>
          v && typeof v === 'object' && 'lte' in v ? e[k] <= v.lte : e[k] === v
        )
      )
      .sort((a, b) => b.seq - a.seq);
  const user = (id: string) => {
    const u = USERS[id];
    if (!u) return null;
    return {
      status: u.status ?? 'ACTIVE',
      merchant_id: M,
      role: u.role,
      custom_role_id: null,
      store_scopes: [],
      warehouse_scopes: u.wh,
    };
  };
  const tx: any = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 86_400_000),
        last_active_at: new Date(Date.now() - (opts.sessionIdleDays ?? 0) * 86_400_000),
      }),
    },
    user: {
      findUnique: async ({ where }: any) => user(where.id),
      findFirst: async ({ where }: any) => (where.merchant_id === M ? user(where.id) : null),
    },
    warehouse: {
      findMany: async () => [
        { id: WH1, code: 'WH1' },
        { id: WH2, code: 'WH2' },
      ],
    },
    branch: { findMany: async () => [] },
    $queryRaw: async (_s: TemplateStringsArray, id: string, merchant: string) =>
      id === RETURN_ID && merchant === M
        ? [{ id: RETURN_ID, branch_id: null, warehouse_id: 'WH1' }]
        : [],
    returnCustodyEvent: {
      findFirst: async ({ where }: any) => pick(where)[0] ?? null,
      findMany: async ({ where, skip, take }: any) => pick(where).slice(skip, skip + take),
      create: async ({ data }: any) => {
        events.push({ id: `ev-${events.length}`, ...data });
        return events[events.length - 1];
      },
    },
  };
  const db = {
    $transaction: async (fn: any, o: any) => {
      isolation.push(o?.isolationLevel);
      return fn(tx);
    },
  } as unknown as PrismaService;
  const perms = (a: ActorContext) => USERS[a.userId]?.perms ?? [];
  const rbac = {
    getActorPermissions: async (a: ActorContext) => perms(a),
    lockAndAuthorizeActor: async (_tx: unknown, a: ActorContext) => ({
      actorSnapshot: { ...a, role: USERS[a.userId].role, customRoleId: null },
      permSet: new Set(perms(a)),
    }),
  } as unknown as RbacService;
  return { svc: new ReturnCustodyService(db, rbac), events, isolation, wheres };
}

const actor = (userId: string): ActorContext => ({ userId, merchantId: M, sessionId: 'sess-1' });
const seqs = (d: { events: { seq: number }[] }) => d.events.map((e) => e.seq);

async function rejects(p: Promise<unknown>, status: number, code: string, field?: string) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof CanonicalApiException);
    const body = e.getResponse() as any;
    assert.equal(e.getStatus(), status);
    assert.equal(body.error.code, code);
    if (field) assert.equal(body.error.fields[0].field, field);
    return true;
  });
}

test('AC-RET-05-01 reading the custody appends a sealed ACCESS event and shows it', async () => {
  const { svc, events, isolation } = world();
  const { data, query } = await svc.history(actor(ACC), RETURN_ID.toUpperCase(), {});
  assert.deepEqual(query, { page: 1, page_size: 50, as_of_seq: 1 });
  assert.equal(isolation[0], 'ReadCommitted');
  assert.equal(events.length, 1);
  assert.equal(data.return_id, RETURN_ID);
  assert.equal(data.current_holder_user_id, null);
  assert.equal(data.page_chain_intact, true);
  assert.equal(data.events.length, 1);
  assert.equal(data.events[0].event_type, 'ACCESS');
  assert.equal(data.events[0].actor_user_id, ACC);
  assert.equal(data.events[0].seq, 1);
  assert.equal(data.events[0].prev_hash, null);
});

test('AC-RET-05-02 a handover passes custody and links to the chain head', async () => {
  const { svc, events } = world();
  const first = await svc.handover(actor(W1), RETURN_ID, { to_user_id: W2 }, KEY);
  assert.equal(first.replayed, false);
  assert.equal(first.event.event_type, 'HANDOVER');
  assert.equal(first.event.from_user_id, null);
  assert.equal(first.event.to_user_id, W2);
  assert.equal(first.event.actor_user_id, W1);
  const back = await svc.handover(actor(W2), RETURN_ID, { to_user_id: W1 }, `${KEY}-b`);
  assert.equal(back.event.from_user_id, W2);
  assert.equal(back.event.seq, 2);
  assert.equal(back.event.prev_hash, first.event.event_hash);
  const { data } = await svc.history(actor(W1), RETURN_ID, { page_size: '2' });
  assert.equal(data.current_holder_user_id, W1);
  assert.deepEqual(seqs(data), [3, 2]);
  // The page's oldest event is checked against the event just older than the page.
  assert.equal(data.page_chain_intact, true);
  assert.equal(events.length, 3);
});

test('AC-RET-05-01 paging under as_of_seq is stable although every read appends', async () => {
  const { svc } = world();
  await svc.handover(actor(W1), RETURN_ID, { to_user_id: W2 }, KEY);
  const first = await svc.history(actor(ACC), RETURN_ID, { page_size: '1' });
  // Page 1 without an anchor shows the caller's own read and names the anchor it used.
  assert.deepEqual(seqs(first.data), [2]);
  assert.equal(first.query.as_of_seq, 2);
  const second = await svc.history(actor(ACC), RETURN_ID, {
    page: '2',
    page_size: '1',
    as_of_seq: '2',
  });
  // Before the fix this read appended seq 3 and page 2 repeated seq 2; the handover was unreachable.
  assert.deepEqual(
    second.data.events.map((e) => e.event_type),
    ['HANDOVER']
  );
  assert.equal(second.data.events[0].seq, 1);
  assert.equal(second.data.page_chain_intact, true);
  assert.equal(second.query.as_of_seq, 2);
  // An anchor above the chain head is capped at this read's own event.
  const capped = await svc.history(actor(ACC), RETURN_ID, { as_of_seq: '999' });
  assert.equal(capped.query.as_of_seq, 4);
  assert.deepEqual(seqs(capped.data), [4, 3, 2, 1]);
});

test('AC-RET-05-03 an Idempotency-Key replays its handover or conflicts', async () => {
  const { svc, events } = world();
  const first = await svc.handover(actor(W1), RETURN_ID, { to_user_id: W2 }, KEY);
  const again = await svc.handover(actor(W1), RETURN_ID, { to_user_id: W2 }, KEY);
  assert.equal(again.replayed, true);
  assert.deepEqual(again.event, first.event);
  assert.equal(events.length, 1);
  await rejects(
    svc.handover(actor(W1), RETURN_ID, { to_user_id: W3 }, KEY),
    409,
    'IDEMPOTENCY_CONFLICT'
  );
  await rejects(
    svc.handover(actor(W1), RETURN_ID, { to_user_id: W2 }, `${KEY}-x`),
    409,
    'CUSTODY_SAME_HOLDER'
  );
});

test('AC-RET-05-04 permission is checked before the path id, body or key', async () => {
  const { svc, events } = world();
  await rejects(svc.history(actor(uid(9)), 'not-a-uuid', { bogus: '1' }), 403, 'FORBIDDEN');
  await rejects(svc.handover(actor(ACC), '%', null, undefined), 403, 'FORBIDDEN');
  // A malformed or forbidden body is decided only after authorization (D6).
  await rejects(svc.history(actor(uid(9)), RETURN_ID, {}, 'NOT_ALLOWED'), 403, 'FORBIDDEN');
  await rejects(
    svc.handover(actor(ACC), RETURN_ID, undefined, KEY, 'INVALID_JSON'),
    403,
    'FORBIDDEN'
  );
  await rejects(
    svc.handover(actor(W1), RETURN_ID, undefined, KEY, 'INVALID_JSON'),
    400,
    'VALIDATION_ERROR',
    'body'
  );
  await rejects(
    svc.history(actor(W1), RETURN_ID, {}, 'NOT_ALLOWED'),
    400,
    'VALIDATION_ERROR',
    'body'
  );
  await rejects(
    svc.handover(actor(W1), RETURN_ID, undefined, KEY, 'TOO_LONG'),
    413,
    'PAYLOAD_TOO_LARGE',
    'body'
  );
  await rejects(svc.history(actor(W1), 'not-a-uuid', {}), 404, 'RESOURCE_NOT_FOUND');
  await rejects(
    svc.history(actor(W1), RETURN_ID, { bogus: '1' }),
    400,
    'VALIDATION_ERROR',
    'query'
  );
  assert.equal(events.length, 0);
});

test('AC-RET-05-05 scope: unknown or out-of-scope is 404, read-only scope cannot hand over', async () => {
  const { svc, events } = world();
  const other = RETURN_ID.replace('f1', 'f2');
  await rejects(svc.history(actor(W1), other, {}), 404, 'RESOURCE_NOT_FOUND');
  await rejects(svc.history(actor(W3), RETURN_ID, {}), 404, 'RESOURCE_NOT_FOUND');
  await rejects(
    svc.handover(actor(W3), RETURN_ID, { to_user_id: W2 }, KEY),
    404,
    'RESOURCE_NOT_FOUND'
  );
  await rejects(
    svc.handover(actor(WIDE), RETURN_ID, { to_user_id: W2 }, KEY),
    403,
    'SCOPE_FORBIDDEN'
  );
  assert.equal(events.length, 0);
});

test('AC-RET-05-06 custody passes only to an eligible staff member', async () => {
  const { svc, events } = world();
  const refused = (to: string) =>
    rejects(
      svc.handover(actor(W1), RETURN_ID, { to_user_id: to }, KEY),
      400,
      'VALIDATION_ERROR',
      'to_user_id'
    );
  for (const to of [W3, ACC, uid(42)]) await refused(to);
  USERS[W2].status = 'LOCKED';
  try {
    await refused(W2);
  } finally {
    delete USERS[W2].status;
  }
  assert.equal(events.length, 0);
});

test('AC-RET-05-07 a session past the inactivity limit is 401 SESSION_INVALID with LOGIN', async () => {
  const { svc } = world({ sessionIdleDays: 31 });
  for (const p of [
    svc.handover(actor(W1), RETURN_ID, { to_user_id: W2 }, KEY),
    svc.history(actor(W1), RETURN_ID, {}),
  ]) {
    await assert.rejects(p, (e: any) => {
      assert.equal(e.getStatus(), 401);
      assert.equal(e.getResponse().error.next_action, 'LOGIN');
      return true;
    });
  }
});

test('AC-RET-05-08 a rewritten stored event breaks the page chain check', async () => {
  const { svc, events } = world();
  await svc.handover(actor(W1), RETURN_ID, { to_user_id: W2 }, KEY);
  events[0].to_user_id = W3;
  const { data } = await svc.history(actor(W1), RETURN_ID, {});
  assert.equal(data.page_chain_intact, false);
});

test('AC-RET-05-05 every custody event query is scoped to the session shop', async () => {
  const { svc, events, wheres } = world();
  const other = { merchant_id: uid(99), return_record_id: RETURN_ID, event_hash: 'f'.repeat(64) };
  events.push({ id: 'foreign', ...other, seq: 9, event_type: 'ACCESS' });
  await svc.handover(actor(W1), RETURN_ID, { to_user_id: W2 }, KEY);
  const { data } = await svc.history(actor(W1), RETURN_ID, {});
  // A foreign shop's event on the same return id never becomes this chain's head.
  assert.deepEqual(seqs(data), [2, 1]);
  assert.equal(data.events[1].prev_hash, null);
  assert.ok(wheres.length > 0 && wheres.every((w) => w.merchant_id === M));
});
