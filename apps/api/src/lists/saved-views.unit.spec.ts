import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { applySavedView, savedViewInput } from './saved-view-input';
import { savedViewList } from './saved-view.policies';
import { SavedViewsExceptionFilter } from './saved-views.filter';
import { SavedViewsService } from './saved-views.service';

const warehouses = savedViewList('warehouses');
const valid = {
  name: 'Kho đang hoạt động',
  query: { status: 'active', sort: '-name', limit: '20' },
  columns: ['code', 'name', 'status'],
};
const actor = { userId: 'user-1', merchantId: 'shop-1', role: 'OWNER' as const };
const VIEW_ID = '0b7c2a51-6f1e-4f43-9a55-3c2d1e0f9a10';

function rejection(fn: () => unknown, status = 400) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return err;
  }
  assert.fail('expected a rejection');
}

test('AC-COM-02-07 a valid view keeps its name (NFC), sent query keys and column order', () => {
  const parsed = savedViewInput({ ...valid, name: 'Khò chính' }, warehouses);
  assert.equal(parsed.name, 'Khò chính'.normalize('NFC'));
  assert.deepEqual(parsed.query, { status: 'active', sort: '-name', limit: '20' });
  assert.deepEqual(parsed.columns, ['code', 'name', 'status']);
  // 80 code points of astral characters (160 UTF-16 units) is still a valid name.
  assert.equal(savedViewInput({ ...valid, name: '📦'.repeat(80) }, warehouses).name.length, 160);
});

test('AC-COM-02-07 an invalid view is rejected per field by the list policy without echoing it', () => {
  const cases: [Record<string, unknown>, string, string?][] = [
    [{ ...valid, merchant_id: 'SECRET-MARKER' }, 'body', 'UNKNOWN_FIELD'],
    [{ ...valid, name: 7 }, 'name'],
    [{ ...valid, name: '   ' }, 'name'],
    [{ ...valid, name: ' SECRET-MARKER' }, 'name'],
    [{ ...valid, name: 'a'.repeat(81) }, 'name'],
    [{ ...valid, name: 'bell\u0007' }, 'name'],
    [{ ...valid, query: ['status'] }, 'query'],
    [{ ...valid, query: { 'SECRET-MARKER': 'x' } }, 'query', 'UNKNOWN_FIELD'],
    [{ ...valid, query: { merchant_id: 'SECRET-MARKER' } }, 'query', 'UNKNOWN_FIELD'],
    [{ ...valid, query: { sort: 'SECRET-MARKER' } }, 'query.sort'],
    [{ ...valid, query: { limit: '1000' } }, 'query.limit'],
    [{ ...valid, query: { status: 1 } }, 'query.status'],
    [{ ...valid, columns: [] }, 'columns'],
    [{ ...valid, columns: ['name', 'name'] }, 'columns', 'DUPLICATE'],
    [{ ...valid, columns: ['SECRET-MARKER'] }, 'columns', 'UNKNOWN_COLUMN'],
    [{ ...valid, columns: [{ name: true }] }, 'columns', 'UNKNOWN_COLUMN'],
  ];
  for (const [body, field, code] of cases) {
    const err = rejection(() => savedViewInput(body, warehouses));
    assert.equal(err.code, 'VALIDATION_ERROR');
    const f = err.fields?.[0];
    assert.equal(f?.field, field, JSON.stringify(field));
    if (code) assert.equal(f?.code, code);
  }
  assert.equal(rejection(() => savedViewInput(null, warehouses)).fields?.[0]?.field, 'body');
});

test('an unknown list key is 404 RESOURCE_NOT_FOUND, also for prototype names', () => {
  for (const key of ['unregistered', '__proto__', 'constructor', 'hasOwnProperty', undefined]) {
    assert.equal(rejection(() => savedViewList(key), 404).code, 'RESOURCE_NOT_FOUND');
  }
});

/** A Prisma stand-in recording every call; only savedListView.findFirst answers. */
function fakeDb(row: Record<string, unknown> | null) {
  const calls: { model: string; method: string; args: unknown }[] = [];
  const db = new Proxy(
    {},
    {
      get: (_t, model: string) =>
        new Proxy(
          {},
          {
            get: (_m, method: string) => async (args: unknown) => {
              calls.push({ model, method, args });
              return row;
            },
          }
        ),
    }
  );
  const service = new SavedViewsService(db as PrismaService, {} as RbacService);
  return { service, calls };
}

const stored = (query: unknown, columns: unknown) => ({
  id: VIEW_ID,
  list_key: 'warehouses',
  name: 'Cũ',
  query,
  columns,
  created_at: new Date('2026-12-01T00:00:00Z'),
});

test('AC-COM-02-09 a stored view with a field no longer in the policy fails apply canonically', async () => {
  const { service, calls } = fakeDb(
    stored({ sort: '-legacy_field', status: 'archived', region: 'north' }, ['name', 'legacy'])
  );
  const err = await service.apply(actor, warehouses, VIEW_ID).then(
    () => assert.fail('expected a rejection'),
    (e: unknown) => e
  );
  assert.ok(err instanceof CanonicalApiException);
  assert.equal(err.getStatus(), 400);
  assert.equal(err.code, 'VALIDATION_ERROR');
  const fields = (err.fields ?? []).map((f) => `${f.field}:${f.code}`).sort();
  assert.deepEqual(fields, [
    'columns:UNKNOWN_COLUMN',
    'query.sort:INVALID',
    'query.status:INVALID',
    'query:UNKNOWN_FIELD',
  ]);
  assert.doesNotMatch(JSON.stringify(err.getResponse()), /legacy|archived|north|region/);
  // Only the owner-scoped view read ran: no list query ever saw the stale field.
  assert.deepEqual(
    calls.map((c) => `${c.model}.${c.method}`),
    ['savedListView.findFirst']
  );
  assert.deepEqual(calls[0].args, {
    where: { merchant_id: 'shop-1', user_id: 'user-1', list_key: 'warehouses', id: VIEW_ID },
  });
});

test('AC-COM-02-08 apply returns the canonical query string; others get 404 with no write', async () => {
  const ok = fakeDb(stored({ status: 'active', sort: '-name', limit: '20' }, ['name', 'code']));
  const view = await ok.service.apply(actor, warehouses, VIEW_ID.toUpperCase());
  assert.equal(view.query_string, 'limit=20&sort=-name&status=active');
  assert.deepEqual(view.columns, ['name', 'code']);
  assert.deepEqual((ok.calls[0].args as { where: { id: string } }).where.id, VIEW_ID);

  const missing = fakeDb(null);
  const err = await missing.service.apply(actor, warehouses, VIEW_ID).catch((e: unknown) => e);
  assert.equal((err as CanonicalApiException).code, 'RESOURCE_NOT_FOUND');
  const bad = fakeDb(null);
  const malformed = await bad.service.apply(actor, warehouses, 'x').catch((e: unknown) => e);
  assert.deepEqual(
    (malformed as CanonicalApiException).getResponse(),
    (err as CanonicalApiException).getResponse()
  );
  assert.equal(bad.calls.length, 0);
  const admin = fakeDb(null);
  const denied = await admin.service
    .list({ ...actor, role: 'PLATFORM_ADMIN' }, warehouses)
    .catch((e: unknown) => e);
  assert.equal((denied as CanonicalApiException).getStatus(), 403);
  assert.equal(admin.calls.length, 0);
});

function run(exception: unknown) {
  const sent: { status?: number; body?: { error: Record<string, unknown>; meta: unknown } } = {};
  const res = {
    setHeader: () => res,
    status(code: number) {
      sent.status = code;
      return res;
    },
    end(text: string) {
      sent.body = JSON.parse(text);
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-unit-1' }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  new SavedViewsExceptionFilter().catch(exception, host);
  return sent;
}

test('D19 errors keep the canonical envelope; a revoked session says LOGIN; crashes say 503', () => {
  const revoked = run(new CanonicalApiException(401, 'SESSION_INVALID', 'x'));
  assert.equal(revoked.status, 401);
  assert.equal(revoked.body?.error.next_action, 'LOGIN');
  assert.deepEqual(revoked.body?.meta, { correlation_id: 'corr-unit-1' });
  const original = console.error;
  console.error = () => undefined;
  try {
    const crash = run(new Error('relation "saved_list_views" SECRET-MARKER'));
    assert.equal(crash.status, 503);
    assert.equal(crash.body?.error.code, 'SERVICE_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(crash.body), /SECRET-MARKER|saved_list_views/);
  } finally {
    console.error = original;
  }
});

test('new saved view domains reuse their own list query and display columns', () => {
  const branches = savedViewList('branches');
  const users = savedViewList('users');
  const branchView = savedViewInput(
    { ...valid, query: { status: 'INACTIVE', sort: 'code' }, columns: ['code', 'name'] },
    branches
  );
  assert.deepEqual(branchView.query, { status: 'INACTIVE', sort: 'code' });
  const userView = savedViewInput(
    {
      ...valid,
      query: { status: 'ACTIVE', role: 'ACCOUNTANT', search: 'Hà Nội' },
      columns: ['full_name', 'role'],
    },
    users
  );
  assert.match(applySavedView(userView, users).query_string, /search=H%C3%A0\+N%E1%BB%99i$/);
  assert.equal(
    rejection(() => savedViewInput({ ...userView, columns: ['password_hash'] }, users)).fields?.[0]
      ?.field,
    'columns'
  );
  assert.equal(rejection(() => savedViewInput(userView, branches)).fields?.[0]?.field, 'query');
});
