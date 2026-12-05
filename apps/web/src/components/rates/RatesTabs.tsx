import React from 'react';
import Link from 'next/link';

const TABS = [
  { key: 'claims', href: '/reconciliation/rates/claims', label: 'Chính sách khiếu nại' },
  { key: 'settlement', href: '/reconciliation/rates/settlement', label: 'Chính sách đối soát' },
  { key: 'versions', href: '/reconciliation/rates/versions', label: 'Biểu giá' },
  { key: 'simulator', href: '/reconciliation/rates/simulator', label: 'Mô phỏng cước' },
] as const;

/**
 * SCR-RATE-01 tab bar: only the tabs that are built (FEAT-CLP-01 B1, FEAT-SET-01 B1, FEAT-RATE-03 B1,
 * FEAT-RATE-05 B1).
 */
export function RatesTabs({ current }: { current: (typeof TABS)[number]['key'] }) {
  return (
    <nav
      aria-label="Biểu giá và chính sách"
      className="flex gap-2 border-b border-(--border-subtle)"
    >
      {TABS.map((tab) => (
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
