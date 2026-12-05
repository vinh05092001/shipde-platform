import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isAuditLogReadPath, registerAuditLogBodySkip } from './audit-log-body';
import { readAsOperator, SUPPORT_READ_ACTION } from './support-audit-log.service';

const SHOP = '7f0c1d2e-3b4a-4c5d-8e6f-708192a3b4c5';
const GRANT = '0b8e6a52-6f3c-4d8e-9a1b-2c3d4e5f6a7b';
const OPERATOR = { userId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d', sessionId: 'sess-1' };
const CORRELATION = '123e4567-e89b-42d3-a456-426614174000';
const NOW = new Date('2026-12-04T10:00:00.000Z');
const EXPIRES = new Date('2026-12-05T10:00:00.000Z');

type Fixture = {
  session?: boolean;
  user?: { role: string; status: string; merchant_id: string | null };
  consent?: boolean;
};

const stored = {
  id: 'c0ffee00-0000-4000-8000-000000000001',
  occurred_at: '2026-12-04T09:00:00.000000Z',
  action: 'BRANCH_DEACTIVATED',
  entity_type: 'branch',
  entity_id: 'free text 0909123456',
  user_id: 'system',
  old_value: { status: 'ACTIVE', name: '0909123456' },
  new_value: { status: 'INACTIVE' },
};

/** A transaction double that records each step in order: the operator reads, consent, page, audit. */
function fakeTx({
  session = true,
  user = { role: 'PLATFORM_ADMIN', status: 'active', merchant_id: null },
  consent = true,
}: Fixture = {}) {
  const steps: string[] = [];
  const sql: string[] = [];
  const params: unknown[][] = [];
  const created: Prisma.AuditLogUncheckedCreateInput[] = [];
  const tx = {
    deviceSession: {
      findFirst: async () => (steps.push('session'), session ? { id: 'sess-1' } : null),
    },
    user: { findUnique: async () => (steps.push('user'), user) },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?');
      sql.push(text);
      params.push(values);
      if (text.includes('support_access_grants')) {
        steps.push('consent');
        return consent ? [{ id: GRANT, purpose: 'SUPPORT_REQUEST', expires_at: EXPIRES }] : [];
      }
      steps.push('page');
      return [stored];
    },
    auditLog: {
      create: async ({ data }: { data: Prisma.AuditLogUncheckedCreateInput }) => {
        steps.push('audit');
        created.push(data);
        return data;
      },
    },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, steps, sql, params, created };
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return [err.getStatus(), err.code, err.fields?.[0]?.field].filter(Boolean).join(' ');
  }
  assert.fail('expected a refusal');
}

const read = (
  merchantId: unknown,
  raw: Record<string, unknown> = {},
  correlationId = CORRELATION
) => ({
  merchantId,
  raw,
  correlationId,
});

test('AC-ADM-03-17 an operator inside the shop consent gets the page, then one audit row', async () => {
  const f = fakeTx();
  const page = await readAsOperator(f.tx, OPERATOR, read(SHOP.toUpperCase(), { limit: '5' }), NOW);
  assert.deepEqual(page.items, [
    {
      id: stored.id,
      occurred_at: stored.occurred_at,
      action: 'BRANCH_DEACTIVATED',
      entity_type: 'branch',
      entity_id: null,
      actor_user_id: null,
      before: { status: 'ACTIVE' },
      after: { status: 'INACTIVE' },
      protected_changes: true,
    },
  ]);
  assert.equal(page.next_cursor, null);
  assert.deepEqual(f.steps, ['session', 'user', 'consent', 'page', 'audit']);
  // The consent row is locked for the read, live only, and both reads are bound to the path shop.
  assert.match(f.sql[0] ?? '', /revoked_at IS NULL AND expires_at > \?::timestamptz/);
  assert.match(f.sql[0] ?? '', /FOR SHARE/);
  assert.deepEqual(f.params[0], [SHOP, NOW.toISOString()]);
  assert.ok(JSON.stringify(f.params[1]).includes(SHOP));
  assert.deepEqual(f.created, [
    {
      merchant_id: SHOP,
      user_id: OPERATOR.userId,
      actor: OPERATOR.userId,
      action: SUPPORT_READ_ACTION,
      entity_type: 'support_access_grant',
      entity_id: GRANT,
      new_value: {
        purpose: 'SUPPORT_REQUEST',
        expires_at: EXPIRES.toISOString(),
        items: 1,
        correlation_id: CORRELATION,
      },
      reason: `correlation_id:${CORRELATION}`,
    },
  ]);

  // A client correlation ID that is not a UUID could carry a phone number: it is never stored.
  const g = fakeTx();
  await readAsOperator(g.tx, OPERATOR, read(SHOP, {}, '0909123456'), NOW);
  assert.equal(g.created[0]?.reason, null);
  assert.equal((g.created[0]?.new_value as { correlation_id: unknown }).correlation_id, null);
  assert.ok(!JSON.stringify(g.created).includes('0909123456'));
});

test('AC-ADM-03-18 refused or invalid operator reads read no page and write nothing', async () => {
  const shopOwner = { role: 'OWNER', status: 'active', merchant_id: SHOP };
  const cases: [string, Fixture, ReturnType<typeof read>, string, string[]][] = [
    ['no grant', { consent: false }, read(SHOP), '403 SUPPORT_ACCESS_REQUIRED', ['consent']],
    ['non-UUID shop', {}, read('../audit-logs'), '403 SUPPORT_ACCESS_REQUIRED', []],
    ['shop owner', { user: shopOwner }, read(SHOP), '403 FORBIDDEN', []],
    ['lapsed session', { session: false }, read(SHOP), '401 SESSION_INVALID', []],
    ['bad query', {}, read(SHOP, { limit: '0' }), '400 VALIDATION_ERROR limit', ['consent']],
    [
      'merchant hint',
      {},
      read(SHOP, { merchant_id: SHOP }),
      '400 VALIDATION_ERROR merchant_id',
      ['consent'],
    ],
  ];
  for (const [name, fixture, input, expected, reads] of cases) {
    const f = fakeTx(fixture);
    assert.equal(await refusal(readAsOperator(f.tx, OPERATOR, input, NOW)), expected, name);
    assert.deepEqual(
      f.steps.filter((s) => s !== 'session' && s !== 'user'),
      reads,
      name
    );
    assert.deepEqual(f.created, [], name);
  }
});

test('AC-ADM-03-20 a body sent with the operator read is drained unread', async () => {
  for (const path of [
    `/api/v1/admin/shops/${SHOP}/audit-logs`,
    `/API/V1/ADMIN/SHOPS/${SHOP}/AUDIT-LOGS/`,
    '/api/v1/audit-logs',
  ]) {
    assert.ok(isAuditLogReadPath(path), path);
  }
  for (const path of [
    `/api/v1/admin/shops/${SHOP}/tracking-reconciliation`,
    `/api/v1/admin/shops/${SHOP}/x/audit-logs`,
    '/api/v1/admin/shops//audit-logs',
  ]) {
    assert.ok(!isAuditLogReadPath(path), path);
  }

  let middleware: ((req: unknown, res: unknown, next: () => void) => void) | undefined;
  registerAuditLogBodySkip({ use: (fn: typeof middleware) => (middleware = fn) });
  const req = Object.assign(new PassThrough(), {
    path: `/api/v1/admin/shops/${SHOP}/audit-logs`,
    body: undefined as unknown,
  });
  const done = new Promise<void>((resolve) => middleware?.(req, {}, resolve));
  req.end('{"merchant_id": "0909123456", broken');
  await done;
  assert.deepEqual(req.body, {});
});
