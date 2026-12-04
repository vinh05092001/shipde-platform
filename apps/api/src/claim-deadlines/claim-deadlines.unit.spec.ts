import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { registerClaimDeadlineBodyGuard } from './claim-deadline-body-guard';
import { deadlineQuery } from './claim-deadline-input';
import { ClaimDeadlinesService, DEADLINE_PERMISSION } from './claim-deadlines.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const POLICY = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const NOW = new Date('2026-12-03T03:00:00Z');
const actor: ActorContext = { userId: USER, merchantId: SHOP, sessionId: 'sid', role: 'OWNER' };
const query = {
  carrier_code: 'GHN',
  claim_category: 'LOST',
  trigger_event: 'DELIVERED',
  trigger_occurred_at: '2026-12-01T10:00:00Z',
};

/** The canonical 400 field of a rejected query; the submitted values never appear in the error. */
function rejected(q: Record<string, unknown>) {
  try {
    deadlineQuery(q, NOW);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.equal(err.code, 'VALIDATION_ERROR');
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return `${err.fields?.[0]?.field}:${err.fields?.[0]?.code}`;
  }
  return 'accepted';
}

test('AC-CLM-01-04 the query is closed, typed and normalised', () => {
  const ok = deadlineQuery({ ...query, carrier_code: 'VTP' }, NOW);
  assert.equal(ok.carrier_code, 'VIETTEL_POST');
  assert.equal(ok.trigger_occurred_at.toISOString(), '2026-12-01T10:00:00.000Z');
  assert.equal(rejected({ ...query, merchant_id: 'SECRET-MARKER' }), 'merchant_id:UNKNOWN_FIELD');
  assert.equal(rejected({ ...query, '': 'x' }), ':UNKNOWN_FIELD');
  // The alias map is a plain object: an inherited key is not a carrier.
  assert.equal(rejected({ ...query, carrier_code: 'constructor' }), 'carrier_code:INVALID_VALUE');
  assert.equal(rejected({ ...query, carrier_code: ['GHN', 'GHN'] }), 'carrier_code:INVALID_VALUE');
  assert.equal(
    rejected({ ...query, claim_category: 'SECRET-MARKER' }),
    'claim_category:INVALID_VALUE'
  );
  assert.equal(rejected({ ...query, trigger_event: 'CREATED' }), 'trigger_event:INVALID_VALUE');
  const { trigger_occurred_at: _omit, ...missing } = query;
  assert.equal(rejected(missing), 'trigger_occurred_at:INVALID_VALUE');
  const at = (v: unknown) => rejected({ ...query, trigger_occurred_at: v });
  assert.equal(at('2026-02-30T10:00:00Z'), 'trigger_occurred_at:INVALID_VALUE');
  assert.equal(at({ gt: 'x' }), 'trigger_occurred_at:INVALID_VALUE');
  // An event cannot have happened after the request; five minutes of carrier clock skew are allowed.
  assert.equal(at('2026-12-03T03:05:00Z'), 'accepted');
  assert.equal(at('2026-12-03T03:05:00.001Z'), 'trigger_occurred_at:IN_FUTURE');
});

type Row = {
  id: string;
  version: number;
  trigger_event: string;
  deadline_days: number;
  evidence_requirements: string[];
  effective_from: Date;
  effective_to: Date | null;
};

const approved: Row = {
  id: POLICY,
  version: 3,
  trigger_event: 'DELIVERED',
  deadline_days: 30,
  evidence_requirements: ['PACKING_PHOTO', 'INVOICE'],
  effective_from: new Date('2026-12-01T00:00:00Z'),
  effective_to: null,
};

function harness(rows: Row[], opts: { perms?: string[]; session?: boolean } = {}) {
  const calls: unknown[] = [];
  const tx = {
    deviceSession: {
      findFirst: async () =>
        opts.session === false
          ? null
          : {
              status: 'ACTIVE',
              expires_at: new Date(Date.now() + 3.6e6),
              last_active_at: new Date(),
            },
    },
    user: { findUnique: async () => ({ status: 'active', merchant_id: SHOP }) },
    claimPolicyVersion: {
      findMany: async (args: unknown) => {
        calls.push(args);
        return rows;
      },
    },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = { getActorPermissions: async () => opts.perms ?? [DEADLINE_PERMISSION] };
  const service = new ClaimDeadlinesService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { service, calls, q: deadlineQuery(query, NOW) };
}

async function refusal(run: Promise<unknown>) {
  const err = await run.then(
    () => assert.fail('expected a refusal'),
    (e: unknown) => e
  );
  assert.ok(err instanceof CanonicalApiException);
  return { status: err.getStatus(), code: err.code, err };
}

test('AC-CLM-01-01 the approved policy covering the local trigger day gives the deadline', async () => {
  const { service, calls, q } = harness([approved]);
  assert.deepEqual(await service.calculate(actor, q), {
    carrier_code: 'GHN',
    claim_category: 'LOST',
    trigger_event: 'DELIVERED',
    trigger_occurred_at: '2026-12-01T10:00:00.000Z',
    time_zone: 'Asia/Ho_Chi_Minh',
    trigger_local_date: '2026-12-01',
    deadline_days: 30,
    deadline_local_date: '2026-12-31',
    deadline_at: '2026-12-31T16:59:59.999Z',
    evidence_requirements: ['PACKING_PHOTO', 'INVOICE'],
    policy: {
      id: POLICY,
      version: 3,
      effective_from: '2026-12-01',
      effective_to: null,
    },
  });
  // Only this shop's APPROVED versions whose inclusive range holds the local trigger day.
  const day = new Date('2026-12-01T00:00:00Z');
  assert.deepEqual((calls[0] as { where: unknown }).where, {
    merchant_id: SHOP,
    carrier_code: 'GHN',
    claim_category: 'LOST',
    status: 'APPROVED',
    effective_from: { lte: day },
    OR: [{ effective_to: null }, { effective_to: { gte: day } }],
  });
});

test('AC-CLM-01-02 no approved policy for the day is RULE_NOT_APPROVED; drafts never count', async () => {
  const none = await refusal(harness([]).service.calculate(actor, harness([]).q));
  assert.deepEqual([none.status, none.code], [422, 'RULE_NOT_APPROVED']);
  // A row outside its own range (the database filter is re-checked) is not used either.
  const stale = { ...approved, effective_to: new Date('2026-11-30T00:00:00Z') };
  const h = harness([stale]);
  const outside = await refusal(h.service.calculate(actor, h.q));
  assert.deepEqual([outside.status, outside.code], [422, 'RULE_NOT_APPROVED']);
});

test('AC-CLM-01-03 a policy counted from another event refuses the trigger', async () => {
  const h = harness([{ ...approved, trigger_event: 'PICKED_UP' }]);
  const { status, code, err } = await refusal(h.service.calculate(actor, h.q));
  assert.deepEqual([status, code], [400, 'VALIDATION_ERROR']);
  assert.equal(err.fields?.[0]?.field, 'trigger_event');
  assert.equal(err.fields?.[0]?.code, 'TRIGGER_EVENT_MISMATCH');
  assert.match(err.fields?.[0]?.message ?? '', /PICKED_UP/);
});

test('AC-CLM-01-03 two approved versions on one day are refused, never guessed', async () => {
  const h = harness([approved, { ...approved, id: USER, version: 2 }]);
  const { status, code, err } = await refusal(h.service.calculate(actor, h.q));
  assert.deepEqual([status, code, err.retryable], [409, 'CONFLICT', false]);
});

test('AC-CLM-01-05 the grant and session are re-read inside the snapshot', async () => {
  const noGrant = harness([approved], { perms: ['order:view'] });
  const forbidden = await refusal(noGrant.service.calculate(actor, noGrant.q));
  assert.deepEqual([forbidden.status, forbidden.code], [403, 'FORBIDDEN']);
  assert.equal(noGrant.calls.length, 0);
  const ended = harness([approved], { session: false });
  const gone = await refusal(ended.service.calculate(actor, ended.q));
  assert.deepEqual(
    [gone.status, gone.code, gone.err.next_action],
    [401, 'SESSION_INVALID', 'LOGIN']
  );
});

test('AC-CLM-01-04 the GET guard answers any request body with the canonical 400', () => {
  let guard: (req: unknown, res: unknown, next: () => void) => void = () => undefined;
  registerClaimDeadlineBodyGuard({ use: (fn: typeof guard) => (guard = fn) });
  const run = (path: string, headers: Record<string, string>, method = 'GET') => {
    const out = { status: 0, body: '', next: false };
    const res = {
      writeHead: (s: number) => (out.status = s),
      end: (b: string) => (out.body = b),
    };
    guard({ method, url: path, headers, resume: () => undefined }, res, () => (out.next = true));
    return out;
  };
  const blocked = run('/api/v1/Claims/deadline/?x=1', { 'content-length': '7' });
  assert.equal(blocked.status, 400);
  assert.equal(JSON.parse(blocked.body).error.fields[0].code, 'NOT_ALLOWED');
  assert.equal(run('/api/v1/claims/deadline', { 'transfer-encoding': 'chunked' }).status, 400);
  assert.equal(run('/api/v1/claims/deadline', { 'content-length': '00' }).next, true);
  assert.equal(run('/api/v1/claims/deadline', {}).next, true);
  assert.equal(run('/api/v1/claims/other', { 'content-length': '7' }).next, true);
  assert.equal(run('/api/v1/claims/deadline', { 'content-length': '7' }, 'POST').next, true);
});
