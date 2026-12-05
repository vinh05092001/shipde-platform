import type { CodDashboard } from '@shipde/contracts';

// FEAT-DASH-04 Slice B: the dashboard and the COD ledger pages, routed by path inside the real
// AuthProvider and AppShell, so a drill-down link can be mounted where it points.
export const DASHBOARD = '/api/v1/cod-ledger/dashboard';
export const DASHBOARD_APP = `import React from 'react';
  import { createRoot } from 'react-dom/client';
  import Dashboard from './src/app/reconciliation/cod-dashboard/page';
  import Ledger from './src/app/reconciliation/cod-ledger/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at = '/reconciliation/cod-dashboard') => {
    window.history.replaceState(null, '', at);
    const Page = at.startsWith('/reconciliation/cod-ledger') ? Ledger : Dashboard;
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><Page /></AppShell></AuthProvider>);
  };`;

export const STATEMENT_NEW = 'cccccccc-0000-4000-8000-000000000003';
export const STATEMENT_OLD = 'dddddddd-0000-4000-8000-000000000004';

export function noBankEvidence(count: number, expected: number): CodDashboard['bank'] {
  const statuses = [
    'NOT_IN_BATCH',
    'MULTIPLE_BATCHES',
    'RESTRICTED',
    'NO_TRANSFER_DUE',
    'AWAITING_BANK',
    'PARTIALLY_RECEIVED',
    'RECEIVED',
  ] as const;
  return {
    status: 'NO_EVIDENCE',
    received_cod_vnd: null,
    received_count: 0,
    statuses: statuses.map((bank_status) => ({
      bank_status,
      shipment_count: bank_status === 'NOT_IN_BATCH' ? count : 0,
      expected_cod_vnd: bank_status === 'NOT_IN_BATCH' ? expected : 0,
    })),
  };
}

/**
 * GHN: one MATCHED 250 000 and one SHORT 300 000 reported 200 000 (statement NEW); JT: one
 * awaiting 100 000 and one MULTIPLE_STATEMENTS 400 000 (statements NEW and OLD, never summed).
 */
export function dashboard(over: Partial<CodDashboard> = {}): CodDashboard {
  return {
    from: '2026-11-05',
    to: '2026-12-04',
    carrier_code: null,
    totals: {
      shipment_count: 4,
      expected_cod_vnd: 1050000,
      carrier_reported_cod_vnd: 450000,
      difference_vnd: -100000,
      awaiting_report_count: 1,
    },
    bank: noBankEvidence(4, 1050000),
    states: [
      { state: 'AWAITING_CARRIER_REPORT', shipment_count: 1, expected_cod_vnd: 100000 },
      { state: 'MATCHED', shipment_count: 1, expected_cod_vnd: 250000 },
      { state: 'SHORT', shipment_count: 1, expected_cod_vnd: 300000 },
      { state: 'OVER', shipment_count: 0, expected_cod_vnd: 0 },
      { state: 'MULTIPLE_STATEMENTS', shipment_count: 1, expected_cod_vnd: 400000 },
    ],
    carriers: [
      {
        carrier_code: 'GHN',
        shipment_count: 2,
        expected_cod_vnd: 550000,
        carrier_reported_cod_vnd: 450000,
        difference_vnd: -100000,
        awaiting_report_count: 0,
      },
      {
        carrier_code: 'JT',
        shipment_count: 2,
        expected_cod_vnd: 500000,
        carrier_reported_cod_vnd: 0,
        difference_vnd: 0,
        awaiting_report_count: 1,
      },
    ],
    batch_count: 2,
    batches: [
      {
        statement_id: STATEMENT_NEW,
        carrier_code: 'GHN',
        period_start: '2026-11-16',
        period_end: '2026-11-30',
        statement_status: 'RECONCILED',
        shipment_count: 2,
        carrier_reported_cod_vnd: 450000,
        bank_status: 'NO_EVIDENCE',
        bank_received_count: 0,
        bank_received_vnd: null,
      },
      {
        statement_id: STATEMENT_OLD,
        carrier_code: 'JT',
        period_start: '2026-11-01',
        period_end: '2026-11-15',
        statement_status: 'DRAFT',
        shipment_count: 1,
        carrier_reported_cod_vnd: 380000,
        bank_status: 'NO_EVIDENCE',
        bank_received_count: 0,
        bank_received_vnd: null,
      },
    ],
    ...over,
  };
}

export const answer = (data: CodDashboard, correlation = 'corr-dash') => ({
  json: { data, meta: { correlation_id: correlation } },
});
