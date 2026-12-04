import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import {
  isReconcileTarget,
  registerTrackingReconcileGuard,
  rewriteReconcilePath,
} from './reconcile-http';

const SHOP = '7d0f5c1e-2b4a-4c8e-9f3d-1a2b3c4d5e6f';

test('AC-TRK-02-12 an undecodable shop id becomes a fixed unknown id; other routes are untouched', () => {
  assert.equal(
    rewriteReconcilePath('/api/v1/admin/shops/%FF/tracking-reconciliation?x=1'),
    '/api/v1/admin/shops/invalid/tracking-reconciliation?x=1'
  );
  assert.equal(
    rewriteReconcilePath('http://h/API/V1/admin/shops/%E0%A4%A/Tracking-Reconciliation/'),
    'http://h/API/V1/admin/shops/invalid/Tracking-Reconciliation/'
  );
  const kept = `/api/v1/admin/shops/${SHOP}/tracking-reconciliation`;
  assert.equal(rewriteReconcilePath(kept), kept);
  assert.equal(
    rewriteReconcilePath('/api/v1/admin/shops/%FF/other'),
    '/api/v1/admin/shops/%FF/other'
  );
  assert.equal(isReconcileTarget(`${kept}/?a=b`), true);
  assert.equal(isReconcileTarget(`http://h${kept}`), true);
  assert.equal(isReconcileTarget(`/api/v1/admin/shops/${SHOP}`), false);
  assert.equal(isReconcileTarget(`/api/v1/admin/shops/a/b/tracking-reconciliation`), false);
});

test('AC-TRK-02-12 a body sent to the route is drained unread before routing', async () => {
  let middleware: ((req: any, res: unknown, next: () => void) => void) | undefined;
  registerTrackingReconcileGuard({ use: (fn: typeof middleware) => (middleware = fn) });
  assert.ok(middleware);
  const req = Object.assign(new EventEmitter(), {
    url: '/api/v1/admin/shops/%FF/tracking-reconciliation',
    readableEnded: false,
    body: undefined as unknown,
    resumed: false,
    resume() {
      this.resumed = true;
      queueMicrotask(() => this.emit('end'));
    },
    destroy() {},
  });
  const done = new Promise<void>((resolve) => middleware?.(req, {}, resolve));
  await done;
  assert.equal(req.resumed, true);
  assert.deepEqual(req.body, {});
  assert.equal(req.url, '/api/v1/admin/shops/invalid/tracking-reconciliation');

  let passed = false;
  const other = { url: '/api/v1/orders', body: undefined };
  middleware?.(other, {}, () => {
    passed = true;
  });
  assert.equal(passed, true);
  assert.equal(other.body, undefined);
});
