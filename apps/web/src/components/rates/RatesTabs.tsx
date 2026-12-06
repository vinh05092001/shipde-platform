import React from 'react';
import Link from 'next/link';

export const RATES_TABS = [
  { key: 'documents', href: '/reconciliation/rates/documents', label: 'Hợp đồng & phụ lục' },
  { key: 'versions', href: '/reconciliation/rates/versions', label: 'Biểu giá' },
  { key: 'effective', href: '/reconciliation/rates/effective', label: 'Biểu giá hiệu lực' },
  { key: 'simulator', href: '/reconciliation/rates/simulator', label: 'Mô phỏng cước' },
  { key: 'settlement', href: '/reconciliation/rates/settlement', label: 'Chính sách đối soát' },
  { key: 'claims', href: '/reconciliation/rates/claims', label: 'Chính sách khiếu nại' },
  {
    key: 'effective-claims',
    href: '/reconciliation/rates/claims/effective',
    label: 'Khiếu nại hiệu lực',
  },
] as const;

export type RatesTabKey = (typeof RATES_TABS)[number]['key'];

/**
 * SCR-RATE-01 tab bar linking all built rate contract, version, simulation, settlement, and claim
 * policy tabs.
 */
export function RatesTabs({ current }: { current: RatesTabKey }) {
  return (
    <nav
      aria-label="Biểu giá và chính sách"
      className="flex flex-wrap gap-2 border-b border-(--border-subtle)"
    >
      {RATES_TABS.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={tab.key === current ? 'page' : undefined}
          className={`px-3 py-2 text-sm font-semibold ${
            tab.key === current ? 'border-b-2 border-(--primary)' : 'text-(--text-secondary)'
          }`}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
