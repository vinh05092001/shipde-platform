import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NotFoundPanel, RecordGate } from '@/components/notifications/StatePanels';
import { checkStatementImport } from '@/features/carrier-statements/statement-reads-api';
import { checkShipment } from '@/features/tracking/tracking-api';

// UI QA 09/12: action pages load the record first and show a not-found state instead of the form.
const realFetch = globalThis.fetch;
function answer(status: number) {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { code: 'X' } }), { status })) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
});

const ID = '22222222-2222-4222-8222-222222222222';

test('a shipment 404 is missing; 403 and 5xx stay unknown so the form handles them', async () => {
  const signal = new AbortController().signal;
  answer(404);
  assert.equal(await checkShipment('t', ID, signal), 'missing');
  answer(403);
  assert.equal(await checkShipment('t', ID, signal), 'unknown');
  answer(503);
  assert.equal(await checkShipment('t', ID, signal), 'unknown');
});

test('a statement import 404 or malformed id (400) is missing; 403 is unknown', async () => {
  answer(404);
  assert.equal(await checkStatementImport('t', ID), 'missing');
  answer(400);
  assert.equal(await checkStatementImport('t', 'not-an-id'), 'missing');
  answer(403);
  assert.equal(await checkStatementImport('t', ID), 'unknown');
});

test('the gate shows loading, not the form, until the record is known', () => {
  const html = renderToStaticMarkup(
    <RecordGate
      checkKey="k"
      check={async () => 'missing'}
      notFound={<NotFoundPanel message="x" back={{ href: '/b', label: 'Back' }} />}
    >
      <form data-testid="action-form" />
    </RecordGate>
  );
  assert.doesNotMatch(html, /action-form/);
  assert.match(html, /role="status"/);
});

test('the not-found panel names the record and links back', () => {
  const html = renderToStaticMarkup(
    <NotFoundPanel
      message="Không tìm thấy vận đơn này trong cửa hàng của bạn."
      back={{ href: '/shipments', label: 'Về danh sách vận đơn' }}
    />
  );
  assert.match(html, /state-record-not-found/);
  assert.match(html, /href="\/shipments"/);
  assert.match(html, /Không tìm thấy hồ sơ \(404\)/);
});
