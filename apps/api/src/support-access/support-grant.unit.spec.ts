import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Controller, Get, Post, type ExecutionContext } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import { grantInput, readFlatJson } from './support-access.input';
import {
  enterSupportGrant,
  normalizeMethod,
  routeTemplateOf,
  SUPPORT_REQUEST_ACTION,
  SupportGrantGuard,
  type SupportRequest,
} from './support-grant.guard';
import { readRequestPage, requestPageQuery, toRequestEvent } from './support-request-audit';

const SHOP = '7f0c1d2e-3b4a-4c5d-8e6f-708192a3b4c5';
const GRANT = '0b8e6a52-6f3c-4d8e-9a1b-2c3d4e5f6a7b';
const OPERATOR = { userId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d', sessionId: 'sess-1' };
const CORRELATION = '123e4567-e89b-42d3-a456-426614174000';
const NOW = new Date('2026-12-09T10:00:00.000Z');
const ROUTE = '/api/v1/admin/shops/:merchantId/audit-logs';

type Fixture = { scope?: 'READ_ONLY' | 'READ_WRITE' | null; admin?: boolean; session?: boolean };

function fakeTx({ scope = 'READ_ONLY', admin = true, session = true }: Fixture = {}) {
  const steps: string[] = [];
  const params: unknown[][] = [];
  const created: Prisma.AuditLogUncheckedCreateInput[] = [];
  const tx = {
    deviceSession: {
      findFirst: async () => (steps.push('session'), session ? { id: 'sess-1' } : null),
    },
    user: {
      findUnique: async () => (
        steps.push('user'),
        admin
          ? { role: 'PLATFORM_ADMIN', status: 'active', merchant_id: null }
          : { role: 'OWNER', status: 'active', merchant_id: SHOP }
      ),
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      steps.push('grant');
      params.push(values);
      assert.match(strings.join('?'), /revoked_at IS NULL AND expires_at > \?::timestamptz/);
      assert.match(strings.join('?'), /FOR SHARE/);
      return scope ? [{ id: GRANT, purpose: 'SUPPORT_REQUEST', scope }] : [];
    },
    auditLog: {
      create: async ({ data }: { data: Prisma.AuditLogUncheckedCreateInput }) => {
        steps.push('audit');
        created.push(data);
        return data;
      },
    },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, steps, params, created };
}

const req = (method: string, over: Partial<SupportRequest> = {}): SupportRequest => ({
  actor: OPERATOR,
  merchantId: SHOP.toUpperCase(),
  method,
  routeTemplate: ROUTE,
  correlationId: CORRELATION,
  ...over,
});

async function code(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return `${err.getStatus()} ${err.code}`;
  }
  assert.fail('expected a refusal');
}

test('AC-SEC-02-09 a grant without a scope is READ_ONLY; READ_WRITE must be explicit', () => {
  const body = (text: string) => grantInput(readFlatJson(text));
  assert.equal(body('{"purpose":"ONBOARDING","duration_hours":2}').scope, 'READ_ONLY');
  assert.equal(
    body('{"purpose":"ONBOARDING","duration_hours":2,"scope":"READ_WRITE"}').scope,
    'READ_WRITE'
  );
  for (const bad of ['"WRITE"', 'null', '1', '"read_write"']) {
    assert.throws(
      () => body(`{"purpose":"ONBOARDING","duration_hours":2,"scope":${bad}}`),
      (err: unknown) => err instanceof CanonicalApiException && err.fields?.[0]?.field === 'scope',
      bad
    );
  }
});

test('AC-SEC-02-10 under READ_ONLY a write is refused and recorded; reads are admitted', async () => {
  const read = fakeTx();
  const admitted = await enterSupportGrant(read.tx, req('get'), NOW);
  assert.equal(admitted.outcome, 'ADMITTED');
  assert.deepEqual(read.steps, ['session', 'user', 'grant', 'audit']);
  assert.deepEqual(read.params[0], [SHOP, NOW.toISOString()], 'bound to the lower-cased path shop');

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'PROPFIND']) {
    const f = fakeTx();
    const { outcome } = await enterSupportGrant(f.tx, req(method), NOW);
    assert.equal(outcome, 'DENIED_READ_ONLY', method);
    assert.equal((f.created[0]?.new_value as { outcome: string }).outcome, 'DENIED_READ_ONLY');
  }

  const rw = fakeTx({ scope: 'READ_WRITE' });
  assert.equal((await enterSupportGrant(rw.tx, req('POST'), NOW)).outcome, 'ADMITTED');
});

test('AC-SEC-02-11 each request row names the grant, method, route template and actor only', async () => {
  const f = fakeTx();
  await enterSupportGrant(
    f.tx,
    req('GET', { routeTemplate: '/api/v1/admin/shops/0909123456/x?phone=0909123456' }),
    NOW
  );
  const g = fakeTx();
  await enterSupportGrant(g.tx, req('GET'), NOW);
  assert.deepEqual(g.created, [
    {
      merchant_id: SHOP,
      user_id: OPERATOR.userId,
      actor: OPERATOR.userId,
      action: SUPPORT_REQUEST_ACTION,
      entity_type: 'support_access_grant',
      entity_id: GRANT,
      new_value: {
        support_grant_id: GRANT,
        method: 'GET',
        route_template: ROUTE,
        scope: 'READ_ONLY',
        outcome: 'ADMITTED',
        correlation_id: CORRELATION,
      },
      reason: `correlation_id:${CORRELATION}`,
    },
  ]);
  // A URL in place of a template, or a correlation id that could be a phone number, is never stored.
  assert.equal((f.created[0]?.new_value as { route_template: string }).route_template, 'unknown');
  const h = fakeTx();
  await enterSupportGrant(h.tx, req('GET', { correlationId: '0909123456' }), NOW);
  assert.ok(!JSON.stringify([f.created, h.created]).includes('0909123456'));
  assert.equal(h.created[0]?.reason, null);
});

test('AC-SEC-02-12 no grant, a non-UUID shop or a non-operator writes nothing', async () => {
  const cases: [string, Fixture, SupportRequest, string][] = [
    ['no grant', { scope: null }, req('GET'), '403 SUPPORT_ACCESS_REQUIRED'],
    ['bad shop', {}, req('GET', { merchantId: '../x' }), '403 SUPPORT_ACCESS_REQUIRED'],
    ['shop owner', { admin: false }, req('GET'), '403 FORBIDDEN'],
    ['lapsed session', { session: false }, req('POST'), '401 SESSION_INVALID'],
  ];
  for (const [name, fixture, input, expected] of cases) {
    const f = fakeTx(fixture);
    assert.equal(await code(enterSupportGrant(f.tx, input, NOW)), expected, name);
    assert.deepEqual(f.created, [], name);
  }
});

@Controller('api/v1/admin/shops')
class Probe {
  @Get(':merchantId/audit-logs')
  read() {}
  @Post(':merchantId/notes/')
  write() {}
}

function context(handler: keyof Probe, method: string, merchantId = SHOP) {
  const request: Record<string, unknown> = {
    method,
    params: { merchantId },
    userId: OPERATOR.userId,
    sessionId: OPERATOR.sessionId,
    correlationId: CORRELATION,
  };
  return {
    request,
    ctx: {
      switchToHttp: () => ({ getRequest: () => request }),
      getClass: () => Probe,
      getHandler: () => Probe.prototype[handler],
    } as unknown as ExecutionContext,
  };
}

test('AC-SEC-02-10 the guard commits the refusal row, then answers 403 SUPPORT_READ_ONLY', async () => {
  let f = fakeTx();
  const db = {
    $transaction: async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => work(f.tx),
  } as unknown as PrismaService;
  const guard = new SupportGrantGuard(db);
  const write = context('write', 'POST');
  assert.equal(await code(guard.canActivate(write.ctx)), '403 SUPPORT_READ_ONLY');
  assert.equal(
    (f.created[0]?.new_value as { route_template: string }).route_template,
    '/api/v1/admin/shops/:merchantId/notes'
  );
  f = fakeTx();
  const read = context('read', 'GET');
  assert.equal(await guard.canActivate(read.ctx), true);
  assert.equal((read.request.supportGrant as { id: string }).id, GRANT);
  assert.equal((f.created[0]?.new_value as { route_template: string }).route_template, ROUTE);
});

test('AC-SEC-02-11 route templates and methods are closed values', () => {
  assert.equal(routeTemplateOf(['api/v1/x', 'y'], '/:id/'), '/api/v1/x/:id');
  assert.equal(routeTemplateOf('api', 'a b'), 'unknown');
  assert.equal(routeTemplateOf(undefined, undefined), '/');
  assert.equal(normalizeMethod('delete'), 'DELETE');
  assert.equal(normalizeMethod('M-SEARCH'), 'OTHER');
});

test('AC-SEC-02-13 the owner page is the session shop, newest first, rebuilt from closed values', async () => {
  assert.equal(requestPageQuery({}), 1);
  assert.equal(requestPageQuery({ page: '3' }), 3);
  for (const bad of [{ page: '0' }, { page: '501' }, { page: ['1', '2'] }, { merchant_id: SHOP }]) {
    assert.throws(() => requestPageQuery(bad), CanonicalApiException, JSON.stringify(bad));
  }
  const at = new Date('2026-12-09T09:00:00.000Z');
  const rows = Array.from({ length: 21 }, (_, i) => ({
    id: `c0ffee00-0000-4000-8000-${String(i).padStart(12, '0')}`,
    actor: OPERATOR.userId,
    entity_id: GRANT,
    new_value: {
      support_grant_id: GRANT,
      method: 'GET',
      route_template: ROUTE,
      scope: 'READ_ONLY',
      outcome: 'ADMITTED',
      correlation_id: CORRELATION,
    },
    created_at: at,
  }));
  let query: unknown;
  const page = await readRequestPage(
    {
      auditLog: {
        findMany: async (q: unknown) => ((query = q), rows),
      },
    } as never,
    SHOP,
    2
  );
  assert.deepEqual(query, {
    where: { merchant_id: SHOP, action: SUPPORT_REQUEST_ACTION },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    skip: 20,
    take: 21,
    select: { id: true, actor: true, entity_id: true, new_value: true, created_at: true },
  });
  assert.equal(page.items.length, 20);
  assert.equal(page.has_more, true);
  assert.deepEqual(page.items[0], {
    id: rows[0].id,
    support_grant_id: GRANT,
    method: 'GET',
    route_template: ROUTE,
    scope: 'READ_ONLY',
    outcome: 'ADMITTED',
    actor_id: OPERATOR.userId,
    occurred_at: at.toISOString(),
  });
  const odd = toRequestEvent({
    id: rows[0].id,
    actor: 'Nguyễn Văn A 0909123456',
    entity_id: 'x',
    new_value: { method: 'TRACE', route_template: '/x?phone=0909123456', body: { a: 1 } },
    created_at: at,
  });
  assert.deepEqual(
    [odd.support_grant_id, odd.method, odd.route_template, odd.actor_id, odd.outcome],
    [null, null, null, null, null]
  );
  assert.ok(!JSON.stringify(odd).includes('0909123456'));
});
