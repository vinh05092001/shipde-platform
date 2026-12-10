import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReturnScanTab } from '../components/ReturnScanTab';
import { ShellTargets } from '../components/shell/AppShell';
import { getNavigation } from '../components/shell/navigation';
import { AuthProvider } from '../context/AuthContext';
import {
  decodeReturnScanReceipt,
  isReturnScanReceipt,
  normalizeWaybillInput,
} from '../features/return-scans/return-scan-api';

const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const REC_ID = '11111111-2222-4333-8444-555555555555';
const SHIP_ID = '22222222-3333-4444-8555-666666666666';
const ORDER_ID = '33333333-4444-4555-8666-777777777777';
const USER_ID = '44444444-5555-4666-8777-888888888888';

const receipt = (over: Record<string, unknown> = {}) => ({
  id: REC_ID,
  shipment_id: SHIP_ID,
  order_id: ORDER_ID,
  waybill: 'GHN001234',
  carrier_code: 'GHN',
  status: 'SCANNED',
  received_at: '2026-12-05T10:00:00.000Z',
  received_by: USER_ID,
  device_scanned_at: '2026-12-05T09:59:55.000Z',
  ...over,
});

const wrap = (data: unknown) => ({ data, meta: { correlation_id: CORR } });

// Valid receipts with and without device_scanned_at decode cleanly.
const ok = decodeReturnScanReceipt(wrap(receipt()));
assert.ok(ok);
assert.equal(ok.receipt.waybill, 'GHN001234');
assert.ok(decodeReturnScanReceipt(wrap(receipt({ device_scanned_at: null }))));

// Invalid status, bad timestamp, spaces in waybill and extra keys fail closed.
assert.equal(decodeReturnScanReceipt(wrap(receipt({ status: 'EXPECTED' }))), null);
assert.equal(decodeReturnScanReceipt(wrap(receipt({ received_at: '2026-02-30T10:00:00Z' }))), null);
assert.equal(decodeReturnScanReceipt(wrap(receipt({ waybill: 'GHN 001' }))), null);
assert.equal(decodeReturnScanReceipt({ ...wrap(receipt()), extra: 1 }), null);
assert.equal(isReturnScanReceipt({ ...receipt(), extra: true }), false);

// Waybill input normalizes trimmed ASCII to upper-case and rejects spaces / non-ASCII / empty.
assert.equal(normalizeWaybillInput('  ghn-001 '), 'GHN-001');
assert.equal(normalizeWaybillInput(''), null);
assert.equal(normalizeWaybillInput('GHN 001'), null);
assert.equal(normalizeWaybillInput('MÃVẬNĐƠN'), null);

for (const { grants, canScan } of [
  { grants: ['shipment:receive_return'], canScan: true },
  { grants: ['iam:shop_config'], canScan: false },
  { grants: [], canScan: false },
]) {
  const html = renderToStaticMarkup(
    createElement(
      AuthProvider,
      null,
      createElement(
        ShellTargets.Provider,
        { value: getNavigation(grants) },
        createElement(ReturnScanTab)
      )
    )
  );
  assert.equal(html.includes('href="/returns/scan"'), canScan);
  assert.match(html, /aria-pressed="true"[^>]*>[\s\S]*?Bằng chứng đã lưu/);
  assert.equal(html.includes('Quét hàng hoàn'), canScan);
  assert.doesNotMatch(html, /photo_proof\.jpg|Xác Nhận Nhập Kiện Vào Kho/);
}

console.log('return-scan decode and dashboard handoff tests passed');
