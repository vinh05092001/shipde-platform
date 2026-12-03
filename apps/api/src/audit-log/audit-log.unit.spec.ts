import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException, type ArgumentsHost } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { RbacService } from '../rbac/rbac.service';
import { authorizeAuditReader } from './audit-log-actor';
import { AuditLogErrorFilter } from './audit-log-error.filter';
import { decodeCursor, encodeCursor, parseAuditLogQuery } from './audit-log-query';
import { projectAuditRow } from './audit-log.service';

const shop = '7f0c1d2e-3b4a-4c5d-8e6f-708192a3b4c5';
const userId = 'a438e524-06cf-41f5-9564-9c04ffbf4cc2';
const sessionId = '004bb98f-f07d-4868-9693-2e214f47d620';

function code(fn: () => unknown) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return [err.getStatus(), err.code, err.fields?.[0]?.field].join(' ');
  }
  assert.fail('expected a validation error');
}

test('AC-ADM-03-05 projects only UUID references and never stored free text', () => {
  const marker = '0909123456 PRIVATE';
  const row = {
    id: sessionId,
    occurred_at: '2026-12-02T10:15:00.000001Z',
    action: 'BRANCH_UPDATED',
    entity_type: 'branch',
    entity_id: shop.toUpperCase(),
    user_id: userId,
    reason: marker,
    old_value: { phone: marker },
    new_value: null,
    ip_address: marker,
    actor: marker,
  };
  assert.deepEqual(projectAuditRow(row), {
    id: sessionId,
    occurred_at: row.occurred_at,
    action: 'BRANCH_UPDATED',
    entity_type: 'branch',
    entity_id: shop,
    actor_user_id: userId,
    before: null,
    after: null,
    protected_changes: true,
  });
  const free = projectAuditRow({ ...row, entity_id: marker, user_id: 'system' });
  assert.equal(free.entity_id, null);
  assert.equal(free.actor_user_id, null);
  assert.doesNotMatch(JSON.stringify(free), /PRIVATE|0909/);
});

test('AC-ADM-03-06 rejects malformed input and continuations bound to another listing', () => {
  assert.deepEqual(parseAuditLogQuery({}), {
    limit: 25,
    entityType: null,
    action: null,
    from: null,
    to: null,
    cursor: null,
  });
  for (const [raw, expected] of [
    [{ limit: '0' }, 'limit'],
    [{ limit: '101' }, 'limit'],
    [{ limit: '1e2' }, 'limit'],
    [{ limit: ['5', '6'] }, 'limit'],
    [{ entity_type: 'branch;drop' }, 'entity_type'],
    [{ entity_type: ['branch'] }, 'entity_type'],
    [{ action: 'carrier..connect' }, 'action'],
    [{ entity_type: 'auth//login' }, 'entity_type'],
    [{ cursor: '' }, 'cursor'],
    [{ merchant_id: shop }, 'merchant_id'],
  ] as const) {
    assert.equal(
      code(() => parseAuditLogQuery(raw)),
      `400 VALIDATION_ERROR ${expected}`
    );
  }
  // Filters accept every shape merged writers store (dotted actions, slash resource paths).
  for (const raw of [
    { action: 'carrier.connect.accepted', entity_type: 'carrier_account' },
    { action: 'AUTH_LOGIN_FAILED', entity_type: 'auth/login' },
  ])
    assert.deepEqual(parseAuditLogQuery(raw), {
      limit: 25,
      entityType: raw.entity_type,
      action: raw.action,
      from: null,
      to: null,
      cursor: null,
    });
  const query = parseAuditLogQuery({ limit: '2', entity_type: 'branch' });
  const last = { time: '2026-12-02T10:15:00.000001Z', id: sessionId };
  const cursor = encodeCursor(shop, query, last);
  assert.deepEqual(decodeCursor(shop.toUpperCase(), { ...query, cursor }), last);
  const other = '11111111-2222-4333-8444-555555555555';
  const impossible = encodeCursor(shop, query, { ...last, time: '2026-02-30T10:15:00.000001Z' });
  for (const [owner, filters, value] of [
    [other, query, cursor],
    [shop, { ...query, entityType: 'Role' }, cursor],
    [shop, { ...query, action: 'BRANCH_UPDATED' }, cursor],
    [shop, query, `${cursor}x`],
    [shop, query, impossible],
  ] as const) {
    const c = code(() => decodeCursor(owner, { ...filters, cursor: value }));
    assert.equal(c, '400 VALIDATION_ERROR cursor');
  }
});

function fakeTx(session: Record<string, unknown> | null, user: Record<string, unknown> | null) {
  return {
    deviceSession: { findFirst: async () => session },
    user: { findUnique: async () => user },
  } as unknown as Prisma.TransactionClient;
}

const rbac = (grants: string[]) =>
  ({ getActorPermissions: async () => grants }) as unknown as RbacService;

test('AC-ADM-03-07 re-reads session validity, grants and shop-wide scope inside the read', async () => {
  const now = Date.now();
  const live = { status: 'ACTIVE', expires_at: new Date(now + 3600e3), last_active_at: new Date() };
  const owner = { status: 'active', merchant_id: shop, role: 'OWNER', store_scopes: [] };
  const actor = { userId, merchantId: shop, sessionId };
  const outcome = async (
    session: Record<string, unknown> | null,
    user: Record<string, unknown> | null,
    grants = ['audit:view']
  ) => {
    try {
      return await authorizeAuditReader(fakeTx(session, user), rbac(grants), actor);
    } catch (err) {
      assert.ok(err instanceof CanonicalApiException);
      const body = err.getResponse() as { error: { next_action?: string } };
      return `${err.getStatus()} ${err.code} ${body.error.next_action ?? '-'}`;
    }
  };
  assert.equal(await outcome(live, owner), shop);
  const idle = new Date(now - 31 * 24 * 3600e3);
  assert.equal(
    await outcome({ ...live, last_active_at: idle }, owner),
    '401 SESSION_INVALID LOGIN'
  );
  assert.equal(await outcome({ ...live, status: 'REVOKED' }, owner), '401 SESSION_INVALID LOGIN');
  assert.equal(await outcome(null, owner), '401 SESSION_INVALID LOGIN');
  const finance = { ...owner, role: 'ACCOUNTANT', store_scopes: ['BRANCH-1'] };
  assert.equal(await outcome(live, finance), '403 FORBIDDEN -');
  assert.equal(await outcome(live, { ...finance, store_scopes: ['*'] }), shop);
  assert.equal(await outcome(live, owner, ['iam:shop_view']), '403 FORBIDDEN -');
  assert.equal(await outcome(live, { ...owner, merchant_id: userId }), '403 FORBIDDEN -');
  assert.equal(await outcome(live, { ...owner, status: 'suspended' }), '403 FORBIDDEN -');
  assert.equal(await outcome(live, { ...owner, role: 'PLATFORM_ADMIN' }), '403 FORBIDDEN -');
});

function respond(exception: unknown, correlationId?: string) {
  const sent: { status?: number; headers: Record<string, string>; body?: string } = {
    headers: {},
  };
  const res = {
    status(s: number) {
      sent.status = s;
      return res;
    },
    setHeader(k: string, v: string) {
      sent.headers[k.toLowerCase()] = v;
      return res;
    },
    end(b: string) {
      sent.body = b;
    },
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => ({ correlationId }), getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new AuditLogErrorFilter().catch(exception, host);
  return { ...sent, json: JSON.parse(sent.body ?? '{}') };
}

test('AC-ADM-03-08 answers every failure with the canonical envelope and a safe log line', (t) => {
  const lines: string[] = [];
  t.mock.method(console, 'error', (line: string) => lines.push(line));
  const lapsed = new CanonicalApiException(401, 'SESSION_INVALID', 'Phiên hết hạn');
  const r401 = respond(lapsed, 'req-1');
  assert.equal(r401.status, 401);
  assert.equal(r401.json.error.next_action, 'LOGIN');
  assert.equal(r401.json.meta.correlation_id, 'req-1');
  assert.equal(r401.headers['cache-control'], 'private, no-store');
  const unauth = respond(new CanonicalApiException(401, 'UNAUTHENTICATED', 'Đăng nhập'), 'req-2');
  assert.equal('next_action' in unauth.json.error, false);
  const odd = respond(new HttpException({ error: { code: 1 } }, 502), 'req-3');
  assert.deepEqual([odd.status, odd.json.error.code], [503, 'SERVICE_UNAVAILABLE']);
  const phone = '0909123456';
  const crash = respond(new TypeError(`connect failed for ${phone}`), phone);
  assert.deepEqual([crash.status, crash.json.error.code], [500, 'INTERNAL_ERROR']);
  assert.equal(crash.json.meta.correlation_id, phone);
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines[0], /0909123456|connect failed/);
  assert.match(lines[0], /withheld:[\da-f-]{36}/);
  assert.match(lines[0], /TypeError/);
});

test('AC-ADM-03-12 binds date bounds as UTC epoch numbers, never as the request text', async () => {
  const { readPage } = await import('./audit-log.service');
  const query = parseAuditLogQuery({
    from: '2026-12-01T00:00:00+16:00',
    to: '2027-12-31T23:59:59.999999Z',
  });
  let sql: Prisma.Sql | undefined;
  const tx = {
    $queryRaw: async (strings: readonly string[], ...values: unknown[]) => {
      sql = Prisma.sql(strings, ...values);
      return [];
    },
  } as unknown as Prisma.TransactionClient;
  await readPage(tx, '7f0c1d2e-3b4a-4c5d-8e6f-708192a3b4c5', query);
  const values = sql?.values ?? [];
  assert.ok(!values.some((value) => typeof value === 'string' && value.includes('T')));
  // 2026-11-30T08:00:00Z and 2027-12-31T23:59:59.999999Z as whole seconds plus microseconds.
  assert.deepEqual(
    values.filter((value) => typeof value === 'bigint'),
    [1796025600n, 0n, 1830297599n, 999999n]
  );
  assert.match(sql?.sql ?? '', /to_timestamp\(/);
});
