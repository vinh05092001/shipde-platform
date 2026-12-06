import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { GET as getShipments, POST as postShipments } from '../app/api/shipments/route';
import { ShellPermissions, ShellTargets } from '../components/shell/AppShell';
import { getNavigation } from '../components/shell/navigation';
import {
  ORDER_INGESTION_HANDOFF_LABEL,
  OrderIngestionHandoffLink,
} from '../features/order-ingestion/OrderIngestionHandoffLink';
import { OrderIngestionWorkspace } from '../features/order-ingestion/OrderIngestionPage';
import { db } from '../server/db';

test('GET /api/shipments preserves supported shipment-list read and filtering', async () => {
  const allRes = await getShipments(new NextRequest('http://localhost/api/shipments'));
  assert.equal(allRes.status, 200);
  const allBody = (await allRes.json()) as { success: boolean; total: number; data: unknown[] };
  assert.equal(allBody.success, true);
  assert.equal(allBody.total, db.shipments.length);
  assert.equal(allBody.data.length, db.shipments.length);

  const ghnRes = await getShipments(new NextRequest('http://localhost/api/shipments?carrier=GHN'));
  assert.equal(ghnRes.status, 200);
  const ghnBody = (await ghnRes.json()) as {
    success: boolean;
    total: number;
    data: Array<{ carrier_code: string }>;
  };
  assert.equal(ghnBody.success, true);
  assert.ok(ghnBody.data.every((s) => s.carrier_code === 'GHN'));
});

test('POST /api/shipments is retired with 410 and never reads body or mutates stores', async () => {
  const ordersBefore = db.orders.length;
  const shipmentsBefore = db.shipments.length;

  let bodyRead = false;
  const fakeReq = {
    json: async () => {
      bodyRead = true;
      return { action: 'SYNC_PANCAKE' };
    },
  } as unknown as NextRequest;

  const res = await postShipments(fakeReq);
  assert.equal(res.status, 410);
  assert.equal(bodyRead, false, 'retired POST must not read request body');
  assert.equal(db.orders.length, ordersBefore, 'retired POST must not mutate db.orders');
  assert.equal(db.shipments.length, shipmentsBefore, 'retired POST must not mutate db.shipments');
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.ok(res.headers.get('x-correlation-id'));

  const body = (await res.json()) as {
    error: { code: string; retryable: boolean; next_action?: string };
    meta: { correlation_id: string };
  };
  assert.equal(body.error.code, 'ENDPOINT_RETIRED');
  assert.equal(body.error.retryable, false);
  assert.equal(body.meta.correlation_id, res.headers.get('x-correlation-id'));
});

test('OrderIngestionHandoffLink renders only when ShellTargets grants order:view_create', () => {
  for (const { grants, canNavigate } of [
    { grants: ['order:view_create'], canNavigate: true },
    { grants: ['order:view', 'order:view_create'], canNavigate: true },
    { grants: ['order:view'], canNavigate: false },
    { grants: ['iam:shop_config'], canNavigate: false },
    { grants: [], canNavigate: false },
  ]) {
    const html = renderToStaticMarkup(
      createElement(
        ShellTargets.Provider,
        { value: getNavigation(grants) },
        createElement(OrderIngestionHandoffLink)
      )
    );
    assert.equal(html.includes('href="/orders/ingestions"'), canNavigate);
    assert.equal(html.includes(ORDER_INGESTION_HANDOFF_LABEL), canNavigate);
    assert.doesNotMatch(html, /Đồng bộ POS|Pancake POS: Đã Kết Nối/);
  }
});

test('OrderIngestionWorkspace scopes submit tabs to order:view_create while view-only reads history', () => {
  const renderWithPermissions = (permissions: readonly string[] | null) => {
    const inner = createElement(OrderIngestionWorkspace, {
      token: 'test-token',
      onSignedOut: () => {},
    });
    return renderToStaticMarkup(
      permissions === null
        ? inner
        : createElement(ShellPermissions.Provider, { value: permissions }, inner)
    );
  };

  // Creator sees send, file, and history tabs
  const creatorHtml = renderWithPermissions(['order:view_create', 'order:view']);
  assert.ok(creatorHtml.includes('data-testid="ingest-tab-send"'));
  assert.ok(creatorHtml.includes('data-testid="ingest-tab-file"'));
  assert.ok(creatorHtml.includes('data-testid="ingest-tab-history"'));

  // View-only user sees history panel and no submit tabs/forms
  const viewerHtml = renderWithPermissions(['order:view']);
  assert.ok(viewerHtml.includes('data-testid="ingest-history-panel"'));
  assert.equal(viewerHtml.includes('data-testid="ingest-tab-send"'), false);
  assert.equal(viewerHtml.includes('data-testid="ingest-tab-file"'), false);
  assert.equal(viewerHtml.includes('data-testid="ingest-panel"'), false);

  // Standalone mount without ShellPermissions preserves existing default tabs
  const standaloneHtml = renderWithPermissions(null);
  assert.ok(standaloneHtml.includes('data-testid="ingest-tab-send"'));
  assert.ok(standaloneHtml.includes('data-testid="ingest-tab-history"'));
});
