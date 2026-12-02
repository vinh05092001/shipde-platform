import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import type { Request, Response } from 'express';
import { CanonicalApiException } from '../auth/auth.service';
import type { RbacService } from '../rbac/rbac.service';
import { savedViewInput } from './saved-view-input';
import { registerSavedViewPathGuard } from './saved-view-path-guard';
import { savedViewList } from './saved-view.policies';
import { SavedViewsController } from './saved-views.controller';
import type { SavedViewsService } from './saved-views.service';

const VIEW_ID = '0b7c2a51-6f1e-4f43-9a55-3c2d1e0f9a10';
const valid = { name: 'Kho', query: { status: 'active' }, columns: ['name'] };

/** A controller whose RBAC resolves the user's CURRENT shop, as rbac.service.ts does today. */
function controller(current = 'shop-1') {
  const reads: string[] = [];
  const rbac = {
    resolveActorFromSession: async () => ({ userId: 'user-1', merchantId: current, role: 'OWNER' }),
  } as unknown as RbacService;
  const record = (name: string) => async () => {
    reads.push(name);
    return name === 'list' ? [] : {};
  };
  const views = {
    list: record('list'),
    apply: record('apply'),
    create: record('create'),
    remove: record('remove'),
  } as unknown as SavedViewsService;
  const res = { status: () => res, setHeader: () => res, end: () => res } as unknown as Response;
  return { ctl: new SavedViewsController(rbac, views), res, reads };
}

const routes = (c: ReturnType<typeof controller>, req: Request) => [
  () => c.ctl.list(req, c.res, 'warehouses'),
  () => c.ctl.apply(req, c.res, 'warehouses', VIEW_ID),
  () => c.ctl.create(req, c.res, 'warehouses', valid),
  () => c.ctl.remove(req, c.res, 'warehouses', VIEW_ID),
];

test('D12 a session without a shop, or bound to another shop, gets 403 before any view read', async () => {
  // A platform session issued with no shop stays valid after the user is assigned to shop-1.
  for (const merchantId of [null, undefined, '', 'shop-2']) {
    const c = controller();
    for (const call of routes(c, { userId: 'user-1', merchantId } as unknown as Request)) {
      const err = await call().then(
        () => assert.fail(`expected 403 for session shop ${String(merchantId)}`),
        (e: unknown) => e
      );
      assert.ok(err instanceof CanonicalApiException);
      assert.equal(err.getStatus(), 403);
      assert.equal(err.code, 'FORBIDDEN');
    }
    assert.deepEqual(c.reads, []);
  }
  const owner = controller();
  for (const call of routes(owner, {
    userId: 'user-1',
    merchantId: 'shop-1',
  } as unknown as Request))
    await call();
  assert.deepEqual(owner.reads, ['list', 'apply', 'create', 'remove']);
});

test('D12 a shopless session gets 403 before the list key or view id is resolved', async () => {
  // GET /api/v1/lists/%FF/views reaches the route as listKey "invalid": still 403, never 404.
  for (const merchantId of [null, 'shop-2']) {
    const c = controller();
    const req = { userId: 'user-1', merchantId } as unknown as Request;
    for (const call of [
      () => c.ctl.list(req, c.res, 'invalid'),
      () => c.ctl.apply(req, c.res, 'invalid', 'invalid'),
      () => c.ctl.create(req, c.res, 'invalid', { bogus: true }),
      () => c.ctl.remove(req, c.res, 'invalid', 'invalid'),
    ]) {
      const err = await call().then(
        () => assert.fail('expected 403'),
        (e: unknown) => e
      );
      assert.ok(err instanceof CanonicalApiException);
      assert.equal(err.getStatus(), 403);
      assert.equal(err.code, 'FORBIDDEN');
    }
    assert.deepEqual(c.reads, []);
  }
});

test('D11 a decomposed name of 80 NFC characters is accepted (wire bound 320 in the contract)', () => {
  const decomposed = 'ệ'.repeat(80); // 240 code points, NFC "ệ" x 80
  const name = savedViewInput({ ...valid, name: decomposed }, savedViewList('warehouses')).name;
  assert.equal([...name].length, 80);
  assert.equal(name, decomposed.normalize('NFC'));
});

// The real Express 5 router Nest uses, driven in memory (no port): it decodes path params itself.
const express = createRequire(require.resolve('@nestjs/platform-express'))('express') as (
  ...a: unknown[]
) => {
  use: (...a: unknown[]) => void;
  get: (...a: unknown[]) => void;
  handle: (req: unknown, res: unknown, done: (err?: unknown) => void) => void;
};

function route(url: string): Promise<{ params?: Record<string, string>; error?: unknown }> {
  const app = express();
  registerSavedViewPathGuard(app);
  return new Promise((resolve) => {
    const answer = (req: { params: Record<string, string> }) => resolve({ params: req.params });
    app.get('/api/v1/lists/:listKey/views', answer);
    app.get('/api/v1/lists/:listKey/views/:viewId', answer);
    const req = { method: 'GET', url, headers: {} };
    const res = { setHeader: () => undefined, getHeader: () => undefined };
    app.handle(req, res, (error?: unknown) => resolve({ error }));
  });
}

test('D12/D15 an undecodable list key or view id reaches the route as an unknown value', async () => {
  const cases: [string, Record<string, string>][] = [
    ['/api/v1/lists/warehouses/views/%FF', { listKey: 'warehouses', viewId: 'invalid' }],
    [
      '/API/v1/lists/warehouses/views/%E0%A4%A/?x=%FF',
      { listKey: 'warehouses', viewId: 'invalid' },
    ],
    ['/api/v1/lists/%FF/views', { listKey: 'invalid' }],
    ['/api/v1/lists/%C0%80/views/%FF', { listKey: 'invalid', viewId: 'invalid' }],
    [`/api/v1/lists/warehouses/views/${VIEW_ID}`, { listKey: 'warehouses', viewId: VIEW_ID }],
    ['/api/v1/lists/ware%68ouses/views', { listKey: 'warehouses' }],
  ];
  for (const [url, params] of cases) {
    const result = await route(url);
    assert.equal(result.error, undefined, url);
    assert.deepEqual({ ...result.params }, params, url);
  }
  // Only these routes are touched: another route still meets the router's own decoding.
  const other = await route('/api/v1/warehouses/%FF');
  assert.equal(other.params, undefined);
  // The guard maps the unknown values to the service's canonical 404 after the session checks.
  assert.equal(
    ((): unknown => {
      try {
        return savedViewList('invalid');
      } catch (e) {
        return (e as CanonicalApiException).code;
      }
    })(),
    'RESOURCE_NOT_FOUND'
  );
});
