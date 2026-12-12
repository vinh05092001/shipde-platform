import { registerLedgerHarness } from './cod-ledger-harness';

export const registerComparisonHarness = () =>
  registerLedgerHarness(`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import Page from './src/app/shipping-options/compare/page';
  import {AuthProvider} from './src/context/AuthContext';
  import {AppShell} from './src/components/shell/AppShell';
  window.mountLedger = at => {history.replaceState(null,'',at); createRoot(document.querySelector('#root')).render(<AuthProvider><AppShell defaultOpen><Page/></AppShell></AuthProvider>);};
`);
export const a = '11111111-1111-4111-8111-111111111111',
  b = '22222222-2222-4222-8222-222222222222';
export const route =
  '/shipping-options/compare?warehouse_id=wh&destProvince=01&destWard=00001&weightGram=800';
export const options = {
  at: route,
  list: '/api/v1/shipping-options/comparison',
  permissions: ['shipment:quote_carrier'],
};
export const at = '2026-12-11T01:00:00Z';
export const quote = {
  service_code: 'ECO',
  total_fee_vnd: 22000,
  expires_at: null,
  sla_days: { min_days: 1, max_days: 2 },
};
export const confirmed = { status: 'CONFIRMED', source: 'GHN báo giá', reason: null };
export const option = {
  carrier_account_id: a,
  carrier_code: 'GHN',
  ...quote,
  balanced_score: 75,
  badges: ['CHEAPEST', 'FASTEST', 'BALANCED'],
  historical_performance: null,
  handoff: {
    delivery: confirmed,
    dropoff: confirmed,
    pickup: { ...confirmed, status: 'UNVERIFIED', reason: 'Hãng chỉ xác nhận cả tuyến' },
  },
  reliability: {
    metric: 'DELIVERY_SUCCESS_RATE',
    scope: 'SHOP_CARRIER',
    window_days: 30,
    delivered: 48,
    settled: 50,
    rate: 0.96,
    level: 'INDICATIVE',
  },
  fetched_at: at,
  vat_included: true,
  fees: [{ code: 'COD_FEE', amount_vnd: 0 }],
};
export const available = {
  carrier_account_id: a,
  carrier_code: 'GHN',
  availability: 'AVAILABLE',
  reason_code: null,
  latency_ms: 200,
  options: [quote],
};
export const failed = {
  carrier_account_id: b,
  carrier_code: 'JT',
  availability: 'UNKNOWN_ERROR',
  reason_code: 'TIMEOUT',
  latency_ms: 6000,
  options: [],
};
export const base = {
  compared_at: at,
  truncated: false,
  history: { available: false, reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE' },
};
