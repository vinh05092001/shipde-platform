import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ClaimEvidenceCompleteness } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { ClaimEvidenceService } from '../claim-evidence/claim-evidence.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { parseSubmitBody, rewriteSubmitPath } from './claim-submission-http';
import {
  AUTO_SUBMIT_DISABLED,
  submissionDecision,
  submitInput,
  submitRequestHash,
} from './claim-submission-input';
import { ClaimSubmissionsService } from './claim-submissions.service';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
const capabilities = capabilityStore();

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const CLAIM = '33333333-3333-4333-8333-333333333333';
const OTHER_CLAIM = '44444444-4444-4444-8444-444444444444';
const WH_HN = '55555555-5555-4555-8555-555555555555';
const WH_HCM = '66666666-6666-4666-8666-666666666666';
const CORR = '77777777-7777-4777-8777-777777777777';
const KEY = 'submit-key-0000000001';
const NOW = new Date('2026-12-03T08:00:00.000Z');

type Claim = {
  id: string;
  status: string;
  deadline_at: Date;
  has_amount: boolean;
  branch_id: string | null;
  warehouse_id: string | null;
  shipment_branch_id: string | null;
  shipment_warehouse_id: string | null;
};
type Sub = Record<string, unknown> & { id: string; claim_id: string; idempotency_key: string };

type Completeness = ClaimEvidenceCompleteness;
const POLICY_ID = '88888888-8888-4888-8888-888888888888';
/** The FEAT-CLM-02 verdict an approved policy with all its evidence present gives (D14). */
const COMPLETE: Completeness = {
  verdict: 'COMPLETE',
  reason: null,
  policy_day: '2026-12-01',
  policy: { id: POLICY_ID, version: 3, effective_from: '2026-01-01', effective_to: null },
  required_count: 1,
  missing: [],
};

function world(
  opts: {
    claim?: Partial<Claim> | null;
    role?: string;
    scopes?: string[];
    clock?: Date;
    completeness?: Completeness | null;
  } = {}
) {
  const claim: Claim | null =
    opts.claim === null
      ? null
      : {
          id: CLAIM,
          status: 'DRAFT',
          deadline_at: new Date(NOW.getTime() + 86_400_000),
          has_amount: true,
          branch_id: null,
          warehouse_id: null,
          shipment_branch_id: null,
          shipment_warehouse_id: 'HN-01',
          ...opts.claim,
        };
  const subs: Sub[] = [];
  const audits: Record<string, unknown>[] = [];
  const claimQueries: unknown[][] = [];
  let race: 'none' | 'once' | 'always' = 'none';
  const tx = {
    productCapability: capabilities,
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      // PostgreSQL: now() is the transaction start (NOW); clock_timestamp() is the real time,
      // later than NOW when the request waited for the actor or claim lock.
      if (sql.includes('FROM claims')) {
        claimQueries.push(values);
        if (!claim || !values.includes(claim.id) || !values.includes(SHOP)) return [];
        const expired = sql.includes('now()') ? claim.deadline_at <= NOW : undefined;
        return [{ ...claim, expired }];
      }
      if (sql.includes('clock_timestamp()')) return [{ now: opts.clock ?? NOW }];
      return [{ now: NOW }];
    },
    user: {
      findFirst: async () => ({ store_scopes: [], warehouse_scopes: opts.scopes ?? ['HN-01'] }),
    },
    warehouse: {
      findMany: async () => [
        { id: WH_HN, code: 'HN-01' },
        { id: WH_HCM, code: 'HCM-01' },
      ],
    },
    branch: { findMany: async () => [] },
    claimSubmission: {
      findUnique: async ({ where }: { where: Record<string, any> }) =>
        subs.find((s) =>
          where.claim_id
            ? s.claim_id === where.claim_id
            : s.idempotency_key === where.merchant_id_idempotency_key.idempotency_key
        ) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        // A concurrent request with the same key committed first (once), or keeps colliding.
        if (race !== 'none') {
          if (race === 'once') subs.push({ ...data, id: 'sub-race' } as Sub);
          if (race === 'once') race = 'none';
          throw Object.assign(new Error('unique'), { code: 'P2002' });
        }
        const row = { id: `sub-${subs.length + 1}`, ...data } as Sub;
        subs.push(row);
        return row;
      },
    },
    claim: {
      updateMany: async ({ where }: { where: { status: string } }) => {
        if (!claim || claim.status !== where.status) return { count: 0 };
        claim.status = 'SUBMITTED';
        return { count: 1 };
      },
    },
    auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => audits.push(data) },
  };
  const db = { extended: { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, actor: { merchantId: string }) => ({
      actorSnapshot: { ...actor, role: opts.role ?? 'ACCOUNTANT', customRoleId: undefined },
      permSet: new Set(['claim:verify_submit']),
    }),
  };
  const checks: Array<{ merchant_id: string; id: string }> = [];
  const evidence = {
    assemble: async (_tx: unknown, merchant_id: string, _scopes: unknown, id: string) => {
      checks.push({ merchant_id, id });
      const completeness = opts.completeness === undefined ? COMPLETE : opts.completeness;
      return completeness && { view: { completeness }, evaluated_at: NOW.toISOString() };
    },
  };
  const service = new ClaimSubmissionsService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService,
    evidence as unknown as ClaimEvidenceService
  );
  const submit = (id = CLAIM, key = KEY, corr = CORR) =>
    service.submit({ userId: USER, merchantId: SHOP }, id, key, corr);
  return {
    submit,
    subs,
    audits,
    claim,
    claimQueries,
    checks,
    seed: (s: Sub) => subs.push(s),
    setRace: (r: 'once' | 'always') => (race = r),
  };
}

async function rejects(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.equal(err.code, code);
    return true;
  });
}

describe('FEAT-CLM-03 A1 confirmed claim submission', () => {
  it('AC-CLM-03-01 submits a DRAFT claim once, MANUAL_REQUIRED, with one audit row', async () => {
    const w = world();
    const out = await w.submit();
    assert.equal(out.replayed, false);
    assert.deepEqual(out.data, {
      submission_id: 'sub-1',
      claim_id: CLAIM,
      claim_status: 'SUBMITTED',
      mode: 'CONFIRMED',
      carrier_status: 'MANUAL_REQUIRED',
      submitted_by: USER,
      submitted_at: NOW.toISOString(),
    });
    assert.equal(w.claim?.status, 'SUBMITTED');
    assert.equal(w.subs[0].request_hash, submitRequestHash(CLAIM));
    assert.equal(w.audits.length, 1);
    assert.equal(w.audits[0].action, 'CLAIM_SUBMITTED');
    assert.ok(!JSON.stringify(w.audits[0]).includes(KEY), 'the key never enters the audit row');
    assert.ok(
      w.claimQueries.every((v) => v.includes(SHOP)),
      'claim read pinned to the shop'
    );
  });

  it('AC-CLM-03-02 the same key replays without a second write; another claim conflicts', async () => {
    const w = world();
    const first = await w.submit();
    const again = await w.submit();
    assert.equal(again.replayed, true);
    assert.deepEqual(again.data, first.data);
    assert.equal(w.subs.length, 1);
    assert.equal(w.audits.length, 1);
    const other = world({ claim: { id: OTHER_CLAIM } });
    other.seed({ id: 's', claim_id: CLAIM, idempotency_key: KEY, request_hash: 'x' });
    await rejects(other.submit(OTHER_CLAIM), 409, 'IDEMPOTENCY_CONFLICT');
  });

  it('AC-CLM-03-03 never a second submission, a non-DRAFT, expired or amountless claim', async () => {
    const sent = world();
    await sent.submit();
    sent.claim!.status = 'DRAFT';
    await rejects(sent.submit(CLAIM, 'another-key-00000001'), 409, 'CLAIM_ALREADY_SUBMITTED');
    await rejects(
      world({ claim: { status: 'IN_REVIEW' } }).submit(),
      409,
      'INVALID_STATE_TRANSITION'
    );
    const past = new Date(NOW.getTime() - 3_600_000);
    await rejects(world({ claim: { deadline_at: past } }).submit(), 409, 'CLAIM_DEADLINE_PASSED');
    await rejects(world({ claim: { has_amount: false } }).submit(), 409, 'CLAIM_INCOMPLETE');
  });

  it('AC-CLM-03-03 the deadline is checked at the time the locks are held, not at BEGIN', async () => {
    // The transaction began at NOW, waited 2 s for the actor lock; the deadline fell in between.
    const after = new Date(NOW.getTime() + 2_000);
    const lapsed = world({ claim: { deadline_at: new Date(NOW.getTime() + 1_000) }, clock: after });
    await rejects(lapsed.submit(), 409, 'CLAIM_DEADLINE_PASSED');
    assert.equal(lapsed.subs.length + lapsed.audits.length, 0);
    assert.equal(lapsed.claim?.status, 'DRAFT');
    const open = world({ claim: { deadline_at: new Date(NOW.getTime() + 3_000) }, clock: after });
    assert.equal((await open.submit()).data.submitted_at, after.toISOString());
  });

  it('AC-CLM-03-04 out-of-scope, foreign, unknown and malformed ids give the same 404', async () => {
    const hcm = world({ claim: { shipment_warehouse_id: 'HCM-01' } });
    await rejects(hcm.submit(), 404, 'RESOURCE_NOT_FOUND');
    const named = world({ claim: { warehouse_id: 'HCM-01' } });
    await rejects(named.submit(), 404, 'RESOURCE_NOT_FOUND');
    await rejects(world({ claim: null }).submit(), 404, 'RESOURCE_NOT_FOUND');
    await rejects(world().submit('not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
    const noDims = world({ claim: { shipment_warehouse_id: null } });
    await rejects(noDims.submit(), 404, 'RESOURCE_NOT_FOUND');
    for (const w of [hcm, named, noDims]) assert.equal(w.subs.length + w.audits.length, 0);
    const owner = world({ role: 'OWNER', claim: { shipment_warehouse_id: null } });
    assert.equal((await owner.submit()).data.carrier_status, 'MANUAL_REQUIRED');
  });

  it('AC-CLM-03-02 a concurrent unique violation reruns once and then replays', async () => {
    const r = world();
    r.setRace('once');
    const out = await r.submit();
    assert.equal(out.replayed, true);
    assert.equal(out.data.submission_id, 'sub-race');
    assert.equal(r.subs.length, 1);
    const w = world();
    w.setRace('always');
    await rejects(w.submit(), 409, 'CONFLICT');
  });

  it('AC-CLM-03-05 the body is exactly {confirm:true} with a valid Idempotency-Key', () => {
    assert.deepEqual(submitInput({ confirm: true }, KEY), { key: KEY });
    const codes = (body: unknown, key: unknown) => {
      try {
        submitInput(body, key);
        return [];
      } catch (e) {
        const res = (e as CanonicalApiException).getResponse() as any;
        return res.error.fields.map((f: { field: string; code: string }) => `${f.field}:${f.code}`);
      }
    };
    assert.deepEqual(codes({}, undefined), ['Idempotency-Key:REQUIRED', 'confirm:REQUIRED']);
    assert.deepEqual(codes({ confirm: 'true' }, 'short'), [
      'Idempotency-Key:INVALID_VALUE',
      'confirm:INVALID_VALUE',
    ]);
    assert.deepEqual(codes({ confirm: true, mode: 'AUTO' }, KEY), ['mode:UNKNOWN_FIELD']);
    assert.deepEqual(codes([true], KEY), ['body:INVALID_VALUE']);
    // D2: printable ASCII is 0x20–0x7E, so an inner space is valid; control and non-ASCII are not.
    assert.deepEqual(codes({ confirm: true }, 'claim submit 1234'), []);
    assert.deepEqual(codes({ confirm: true }, `${'~'.repeat(127)} `), []);
    assert.deepEqual(codes({ confirm: true }, 'claim\tsubmit-1234'), [
      'Idempotency-Key:INVALID_VALUE',
    ]);
    assert.deepEqual(codes({ confirm: true }, 'claim\x7fsubmit-1234'), [
      'Idempotency-Key:INVALID_VALUE',
    ]);
    assert.deepEqual(codes({ confirm: true }, 'claim-submit-12é4'), [
      'Idempotency-Key:INVALID_VALUE',
    ]);
    assert.deepEqual(codes({ confirm: true }, 'x'.repeat(129)), ['Idempotency-Key:INVALID_VALUE']);
  });

  it('AC-CLM-03-06 strict body reading and the undecodable-id path guard', () => {
    const json = 'application/json';
    assert.deepEqual(parseSubmitBody(undefined, Buffer.alloc(0)), {});
    assert.throws(() => parseSubmitBody('text/plain', Buffer.alloc(0)));
    assert.throws(() => parseSubmitBody(json, Buffer.from('{"confirm":false,"confirm":true}')));
    assert.throws(() => parseSubmitBody('text/plain', Buffer.from('{"confirm":true}')));
    assert.deepEqual(parseSubmitBody(json, Buffer.from('{"confirm":true}')), { confirm: true });
    assert.equal(rewriteSubmitPath('/api/v1/claims/%FF/submit'), '/api/v1/claims/invalid/submit');
    assert.equal(
      rewriteSubmitPath(`/api/v1/claims/${CLAIM}/submit`),
      `/api/v1/claims/${CLAIM}/submit`
    );
  });

  it('AC-CLM-03-07 automatic submission is off by default and only within an opt-in policy', () => {
    const facts = {
      claimType: 'LOST',
      requestedAmount: 500_000,
      evidenceComplete: true,
      policyVerified: true,
      deadlineAt: new Date(NOW.getTime() + 86_400_000),
      now: NOW,
    };
    const policy = { enabled: true, claimTypes: ['LOST'], maxAmount: 1_000_000 };
    assert.equal(submissionDecision(facts), 'READY_FOR_CONFIRMATION');
    assert.equal(submissionDecision(facts, AUTO_SUBMIT_DISABLED), 'READY_FOR_CONFIRMATION');
    assert.equal(submissionDecision(facts, policy), 'AUTO_SUBMIT_ELIGIBLE');
    const over = { ...facts, requestedAmount: 1_000_001 };
    assert.equal(submissionDecision(over, policy), 'READY_FOR_CONFIRMATION');
    const fee = { ...facts, claimType: 'FEE' };
    assert.equal(submissionDecision(fee, policy), 'READY_FOR_CONFIRMATION');
    const expired = { ...facts, deadlineAt: NOW };
    assert.equal(submissionDecision(expired, policy), 'EXPIRED_DO_NOT_PROMISE_RECOVERY');
    assert.equal(
      submissionDecision({ ...facts, evidenceComplete: false }, policy),
      'NEEDS_EVIDENCE'
    );
    assert.equal(submissionDecision({ ...facts, policyVerified: false }, policy), 'MANUAL_REVIEW');
  });
});

describe('FEAT-CLM-03 A2 policy and evidence gates', () => {
  const unknown = (reason: Completeness['reason']): Completeness => ({
    ...COMPLETE,
    verdict: 'UNKNOWN',
    reason,
    policy: null,
    required_count: 0,
  });
  const fieldsOf = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (err) {
      assert.ok(err instanceof CanonicalApiException);
      return [err.getStatus(), err.code, ...(err.fields ?? []).map((f) => `${f.field}:${f.code}`)];
    }
    return assert.fail('expected a refusal');
  };

  it('AC-CLM-03-16 no single approved policy refuses the submission; nothing is written', async () => {
    for (const reason of [
      'NO_APPROVED_POLICY',
      'POLICY_CONFLICT',
      'UNSUPPORTED_CLAIM_TYPE',
    ] as const) {
      const w = world({ completeness: unknown(reason) });
      assert.deepEqual(await fieldsOf(w.submit()), [
        409,
        'CLAIM_POLICY_NOT_APPROVED',
        `policy:${reason}`,
      ]);
      assert.equal(w.claim?.status, 'DRAFT');
      assert.deepEqual([w.subs.length, w.audits.length], [0, 0]);
      assert.deepEqual(w.checks, [{ merchant_id: SHOP, id: CLAIM }]);
    }
  });

  it('AC-CLM-03-17 missing required evidence refuses with each missing code; complete submits and names the policy', async () => {
    const incomplete: Completeness = {
      ...COMPLETE,
      verdict: 'INCOMPLETE',
      required_count: 3,
      missing: ['DELIVERY_PROOF', 'CARRIER_STATEMENT'],
    };
    const w = world({ completeness: incomplete });
    assert.deepEqual(await fieldsOf(w.submit()), [
      409,
      'CLAIM_EVIDENCE_INCOMPLETE',
      'evidence:DELIVERY_PROOF',
      'evidence:CARRIER_STATEMENT',
    ]);
    assert.deepEqual([w.claim?.status, w.subs.length, w.audits.length], ['DRAFT', 0, 0]);
    const ok = world();
    await ok.submit();
    const audit = ok.audits[0] as { new_value: Record<string, unknown> };
    assert.equal(audit.new_value.policy_id, POLICY_ID);
    assert.equal(audit.new_value.policy_version, 3);
  });

  it('AC-CLM-03-17 A1 refusals come first and a replay is never re-gated', async () => {
    const expired = world({
      claim: { deadline_at: new Date(NOW.getTime() - 1) },
      completeness: unknown('NO_APPROVED_POLICY'),
    });
    await rejects(expired.submit(), 409, 'CLAIM_DEADLINE_PASSED');
    assert.deepEqual(expired.checks, []);
    const w = world();
    await w.submit();
    const replay = await w.submit();
    assert.equal(replay.replayed, true);
    assert.equal(w.checks.length, 1);
    // A claim the checklist cannot see in the submitter's grants is the canonical 404.
    await rejects(world({ completeness: null }).submit(), 404, 'RESOURCE_NOT_FOUND');
  });
});

describe('FEAT-ADM-06 CLAIMS capability', () => {
  it('a shop without CLAIMS cannot submit; nothing is written', async () => {
    capabilities.disable('CLAIMS');
    try {
      const w = world();
      await rejects(w.submit(), 403, 'CAPABILITY_DISABLED');
      assert.deepEqual([w.subs.length, w.audits.length, w.checks.length], [0, 0, 0]);
    } finally {
      capabilities.reset();
    }
  });
});
