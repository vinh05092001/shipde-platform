import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { PERMISSIONS_KEY } from '../rbac/rbac.guard';
import { ClaimPoliciesController } from './claim-policies.controller';
import { ClaimPoliciesService, VIEW_PERMISSION } from './claim-policies.service';
import { resolveEffectiveClaimPolicy } from './claim-policy-effective';
import { effectiveInput } from './claim-policy-input';

const shop = randomUUID();
const key = { carrier_code: 'GHN' as const, claim_category: 'LOST' as const, on: '2026-06-30' };

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    merchant_id: shop,
    carrier_code: 'GHN',
    claim_category: 'LOST',
    version: 2,
    status: 'APPROVED',
    trigger_event: 'DELIVERED',
    deadline_days: 30,
    evidence_requirements: ['PACKING_PHOTO', 'INVOICE'],
    source_reference: 'Hop dong GHN 2026',
    effective_from: new Date('2026-01-01T00:00:00Z'),
    effective_to: new Date('2026-06-30T00:00:00Z') as Date | null,
    created_by: randomUUID(),
    created_at: new Date('2026-01-01T00:00:00Z'),
    submitted_by: null,
    submitted_at: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    ...overrides,
  };
}

/** A reader that records the query and answers with the given rows. */
function reader(rows: ReturnType<typeof row>[]) {
  const calls: Record<string, any>[] = [];
  return {
    calls,
    client: {
      claimPolicyVersion: {
        findMany: async (args: Record<string, any>) => {
          calls.push(args);
          return rows;
        },
      },
    } as any,
  };
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return err;
  }
  assert.fail('expected a canonical error');
}

test('AC-CLP-01-16 resolves the approved version covering the local day with a scoped query', async () => {
  const approved = row();
  const r = reader([approved]);
  assert.equal(await resolveEffectiveClaimPolicy(r.client, shop, key), approved);
  const where = r.calls[0].where;
  assert.equal(where.merchant_id, shop);
  assert.equal(where.status, 'APPROVED');
  assert.equal(where.carrier_code, 'GHN');
  assert.equal(where.claim_category, 'LOST');
  assert.equal(where.effective_from.lte.toISOString(), '2026-06-30T00:00:00.000Z');
  assert.deepEqual(where.OR[0], { effective_to: null });
  assert.equal(where.OR[1].effective_to.gte.toISOString(), '2026-06-30T00:00:00.000Z');
  assert.equal(r.calls[0].take, 2);
  // First day, last day and an open end are inside the inclusive range.
  for (const on of ['2026-01-01', '2026-06-30']) {
    assert.equal(
      await resolveEffectiveClaimPolicy(reader([approved]).client, shop, { ...key, on }),
      approved
    );
  }
  const open = row({ effective_to: null });
  assert.equal(
    await resolveEffectiveClaimPolicy(reader([open]).client, shop, { ...key, on: '2099-01-01' }),
    open
  );
});

test('AC-CLP-01-16 drafts, versions under review, rejected, foreign and uncovered rows never count', async () => {
  for (const extra of [
    { status: 'DRAFT' },
    { status: 'PENDING_REVIEW' },
    { status: 'REJECTED' },
    { merchant_id: randomUUID() },
    { effective_from: new Date('2026-07-01T00:00:00Z'), effective_to: null },
    { effective_to: new Date('2026-06-29T00:00:00Z') },
  ]) {
    const err = await failure(resolveEffectiveClaimPolicy(reader([row(extra)]).client, shop, key));
    assert.equal(err.getStatus(), 422, JSON.stringify(extra));
    assert.equal(err.code, 'RULE_NOT_APPROVED');
  }
});

test('AC-CLP-01-17 none is 422 and two covering approved versions are 409, both non-retryable', async () => {
  const none = await failure(resolveEffectiveClaimPolicy(reader([]).client, shop, key));
  assert.equal(none.getStatus(), 422);
  assert.equal(none.retryable, false);
  const two = await failure(
    resolveEffectiveClaimPolicy(reader([row(), row({ version: 1 })]).client, shop, key)
  );
  assert.equal(two.getStatus(), 409);
  assert.equal(two.code, 'CONFLICT');
  assert.equal(two.retryable, false);
});

function fieldOf(query: Record<string, unknown>) {
  try {
    effectiveInput(query);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.equal(err.code, 'VALIDATION_ERROR');
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return err.fields?.[0]?.field;
  }
  return undefined;
}

test('AC-CLP-01-17 the query is strict and names the field without echoing values', () => {
  const ok = { carrier_code: 'GHN', claim_category: 'LOST', on: '2026-06-30' };
  const cases: [Record<string, unknown>, string][] = [
    [{ ...ok, merchant_id: 'SECRET-MARKER' }, 'merchant_id'],
    [{ ...ok, '': 'x' }, ''],
    [{ ...ok, carrier_code: undefined }, 'carrier_code'],
    [{ ...ok, carrier_code: 'SECRET-MARKER' }, 'carrier_code'],
    [{ ...ok, carrier_code: ['GHN', 'GHTK'] }, 'carrier_code'],
    [{ ...ok, claim_category: 'OTHER' }, 'claim_category'],
    [{ ...ok, on: '2026-02-30' }, 'on'],
    [{ ...ok, on: 'SECRET-MARKER' }, 'on'],
    [{ ...ok, on: ['2026-06-30', '2026-07-01'] }, 'on'],
  ];
  for (const [query, field] of cases) assert.equal(fieldOf(query), field, field);
  assert.deepEqual(effectiveInput(ok), ok);
  // `on` omitted: today in Asia/Ho_Chi_Minh (UTC+07:00), not the UTC day.
  const { on } = effectiveInput(
    { carrier_code: 'GHN', claim_category: 'LOST' },
    new Date('2026-12-03T17:00:00Z')
  );
  assert.equal(on, '2026-12-04');
});

test('AC-CLP-01-18 the effective route is declared before :id, needs the view grant and echoes the day', async () => {
  const names = Object.getOwnPropertyNames(ClaimPoliciesController.prototype);
  assert.ok(names.indexOf('effective') < names.indexOf('get'));
  const proto = ClaimPoliciesController.prototype as any;
  assert.equal(Reflect.getMetadata('path', proto.effective), 'effective');
  assert.deepEqual(Reflect.getMetadata(PERMISSIONS_KEY, proto.effective), [VIEW_PERMISSION]);
  const asked: unknown[] = [];
  const service = {
    effective: async (merchantId: string, q: unknown) => {
      asked.push(merchantId, q);
      return { id: 'p1' };
    },
  } as unknown as ClaimPoliciesService;
  const controller = new ClaimPoliciesController(service, {} as any);
  const actor = { merchantId: shop, userId: randomUUID() };
  const res = await controller.effective({ actorContext: actor, correlationId: 'c-1' } as any, {
    carrier_code: 'GHN',
    claim_category: 'LOST',
    on: '2026-06-30',
  });
  assert.deepEqual(res, {
    data: { id: 'p1' },
    meta: { correlation_id: 'c-1', effective_on: '2026-06-30' },
  });
  assert.equal(asked[0], shop);
  // A platform session without a shop is refused before any read.
  const denied = await failure(
    controller.effective({ actorContext: { userId: randomUUID() } } as any, { ...key })
  );
  assert.equal(denied.getStatus(), 403);
  assert.equal(asked.length, 2);
});
