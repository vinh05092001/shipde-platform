import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { SettlementThresholdApprovalService } from './settlement-threshold-approval.service';
import { effectiveInput } from './settlement-threshold-input';
import { toThreshold } from './settlement-thresholds.service';

/** FEAT-SET-02 A2: approval by a different user (D10, D12, D14) and the effective version (D11). */
const merchantId = randomUUID();
const author = randomUUID();
const reviewer = randomUUID();
const accountId = randomUUID();
const APPROVE = 'reconciliation:approve_rate_policy';

type Opts = { taken?: boolean; granted?: boolean; unique?: boolean; perms?: string[] };

function harness(status: string, opts: Opts = {}) {
  const rec = {
    steps: [] as string[],
    isolation: [] as unknown[],
    audits: [] as any[],
    data: [] as any[],
  };
  const row = {
    id: randomUUID(),
    merchant_id: merchantId,
    carrier_account_id: accountId,
    version: 2,
    status,
    minimum_remittance_vnd: 500000n,
    source_reference: 'Hop dong GHN 0901234567',
    effective_from: new Date('2026-12-01T00:00:00Z'),
    created_by: author,
    created_at: new Date('2026-11-30T00:00:00Z'),
    approved_by: null as string | null,
    approved_at: null as Date | null,
  };
  const tx = {
    $queryRaw(strings: TemplateStringsArray) {
      const sql = strings.join('?');
      if (sql.includes('FROM carrier_accounts')) {
        rec.steps.push('account-lock');
        return Promise.resolve([{ id: accountId }]);
      }
      rec.steps.push('target-lock');
      return Promise.resolve([{ id: row.id, status: row.status, created_by: row.created_by }]);
    },
    deviceSession: {
      findFirst: () =>
        Promise.resolve({
          status: 'ACTIVE',
          is_revoked: false,
          expires_at: new Date(Date.now() + 3_600_000),
          last_active_at: new Date(),
        }),
    },
    user: {
      findFirst: () =>
        Promise.resolve({
          role: 'OWNER',
          status: 'active',
          custom_role_id: null,
          store_scopes: ['*'],
          warehouse_scopes: ['*'],
          carrier_account_scopes: [],
        }),
    },
    settlementThresholdVersion: {
      findFirst: ({ where }: { where: any }) => {
        if (where.status === 'APPROVED') {
          rec.steps.push('date-read');
          return Promise.resolve(opts.taken ? { id: randomUUID() } : null);
        }
        rec.steps.push('grant-read');
        return Promise.resolve(
          opts.granted === false
            ? null
            : { carrier_account_id: accountId, effective_from: row.effective_from }
        );
      },
      updateMany: ({ data }: { data: any }) => {
        rec.data.push(data);
        if (opts.unique) {
          return Promise.reject(
            new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
              code: 'P2002',
              clientVersion: Prisma.prismaVersion.client,
            })
          );
        }
        return Promise.resolve({ count: 1 });
      },
      findFirstOrThrow: () => Promise.resolve({ ...row, ...rec.data[0] }),
    },
    auditLog: {
      create: ({ data }: { data: any }) => {
        rec.audits.push(data);
        return Promise.resolve(data);
      },
    },
  };
  const db = {
    $transaction: (fn: (t: typeof tx) => Promise<unknown>, o: { isolationLevel?: unknown }) => {
      rec.isolation.push(o?.isolationLevel);
      return fn(tx);
    },
  };
  const rbac = {
    lockAndAuthorizeActor: (_tx: unknown, actor: ActorContext) => {
      rec.steps.push('actor-lock');
      return Promise.resolve({
        actorSnapshot: { ...actor, role: 'OWNER' },
        permSet: new Set(opts.perms ?? ['reconciliation:author_rate_policy', APPROVE]),
      });
    },
  };
  return { service: new SettlementThresholdApprovalService(db as never, rbac as never), rec, tx };
}

const as = (userId: string) => ({ userId, merchantId, sessionId: randomUUID() }) as ActorContext;

async function rejects(run: Promise<unknown>, status: number, code: string) {
  await assert.rejects(run, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.equal(err.code, code);
    return true;
  });
}

test('AC-SET-02-08 a different user approves a draft under the account lock with a masked audit', async () => {
  const { service, rec } = harness('DRAFT');
  const uuid = randomUUID();
  const done = await service.approve(as(reviewer), randomUUID(), uuid.toUpperCase());
  assert.equal(done.status, 'APPROVED');
  assert.equal(done.approved_by, reviewer);
  assert.match(done.approved_at ?? '', /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(rec.isolation, ['ReadCommitted']);
  assert.deepEqual(rec.steps, [
    'actor-lock',
    'grant-read',
    'account-lock',
    'grant-read',
    'target-lock',
    'date-read',
  ]);
  assert.equal(rec.audits.length, 1);
  const [audit] = rec.audits;
  assert.equal(audit.action, 'settlement_threshold.approved');
  assert.equal(audit.new_value.to_status, 'APPROVED');
  assert.equal(audit.new_value.effective_from, '2026-12-01');
  assert.equal(audit.reason, `correlation_id:${uuid}`);
  assert.doesNotMatch(JSON.stringify(audit), /Hop dong|0901234567/);
  const phone = harness('DRAFT');
  await phone.service.approve(as(reviewer), randomUUID(), '0912345678');
  assert.equal(phone.rec.audits[0].new_value.correlation_id, null);
  assert.equal(phone.rec.audits[0].reason, null);
});

test('AC-SET-02-08 an approved version cannot be approved again', async () => {
  const { service, rec } = harness('APPROVED');
  await rejects(service.approve(as(reviewer), randomUUID(), 'c'), 409, 'INVALID_STATE_TRANSITION');
  assert.equal(rec.data.length, 0);
  assert.equal(rec.audits.length, 0);
});

test('AC-SET-02-09 the author cannot approve its own draft; no approve grant is 403', async () => {
  const self = harness('DRAFT');
  await rejects(self.service.approve(as(author), randomUUID(), 'c'), 403, 'SELF_REVIEW_FORBIDDEN');
  assert.equal(self.rec.data.length, 0);
  assert.equal(self.rec.audits.length, 0);
  const noGrant = harness('DRAFT', { perms: ['reconciliation:author_rate_policy'] });
  await rejects(noGrant.service.approve(as(reviewer), randomUUID(), 'c'), 403, 'FORBIDDEN');
  assert.deepEqual(noGrant.rec.steps, ['actor-lock'], 'nothing is read without the grant');
});

test('AC-SET-02-10 one approved version per account and start date', async () => {
  const taken = harness('DRAFT', { taken: true });
  await rejects(
    taken.service.approve(as(reviewer), randomUUID(), 'c'),
    409,
    'EFFECTIVE_DATE_TAKEN'
  );
  assert.equal(taken.rec.data.length, 0);
  // The partial unique index answers a race the read could not see with the same 409.
  const raced = harness('DRAFT', { unique: true });
  await rejects(
    raced.service.approve(as(reviewer), randomUUID(), 'c'),
    409,
    'EFFECTIVE_DATE_TAKEN'
  );
  assert.equal(raced.rec.audits.length, 0);
});

test('AC-SET-02-11 the effective version is the approved one with the latest start on or before the date', async () => {
  const { tx } = harness('APPROVED');
  const calls: any[] = [];
  const read = {
    ...tx.settlementThresholdVersion,
    findFirst: (args: any) => (calls.push(args), Promise.resolve(null)),
  };
  const scope = { merchantId, userId: reviewer, accounts: { merchant_id: merchantId } };
  const q = effectiveInput({ carrier_account_id: accountId.toUpperCase(), on: '2026-12-15' });
  const none = await SettlementThresholdApprovalService.effectiveIn(
    { settlementThresholdVersion: read } as never,
    scope,
    q
  );
  assert.equal(none, null);
  assert.deepEqual(calls[0].where, {
    merchant_id: merchantId,
    carrier_account: scope.accounts,
    carrier_account_id: accountId,
    status: 'APPROVED',
    effective_from: { lte: new Date('2026-12-15T00:00:00Z') },
  });
  assert.deepEqual(calls[0].orderBy, { effective_from: 'desc' });
  const bad: [Record<string, unknown>, string][] = [
    [{ carrier_account_id: accountId }, 'on'],
    [{ carrier_account_id: accountId, on: '2026-02-30' }, 'on'],
    [{ carrier_account_id: 'x', on: '2026-12-15' }, 'carrier_account_id'],
    [{ carrier_account_id: accountId, on: '2026-12-15', status: 'DRAFT' }, 'status'],
  ];
  for (const [query, field] of bad) {
    assert.throws(
      () => effectiveInput(query),
      (err: unknown) =>
        err instanceof CanonicalApiException &&
        err.getStatus() === 400 &&
        err.fields?.[0]?.field === field
    );
  }
});

test('AC-SET-02-12 a malformed, unknown or foreign id is 404 before any lock', async () => {
  const malformed = harness('DRAFT');
  await rejects(malformed.service.approve(as(reviewer), 'not-a-uuid', 'c'), 404, 'NOT_FOUND');
  assert.deepEqual(malformed.rec.steps, ['actor-lock']);
  const foreign = harness('DRAFT', { granted: false });
  await rejects(foreign.service.approve(as(reviewer), randomUUID(), 'c'), 404, 'NOT_FOUND');
  assert.deepEqual(foreign.rec.steps, ['actor-lock', 'grant-read']);
});

test('AC-SET-02-08 a stored status outside the contract fails closed', () => {
  const row = { status: 'ACTIVE', minimum_remittance_vnd: 1n } as never;
  assert.throws(
    () => toThreshold(row),
    (err: unknown) => err instanceof CanonicalApiException && err.getStatus() === 500
  );
});
