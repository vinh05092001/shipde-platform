import React from 'react';

/** A single responsive table DOM preserves row identities and actions at every width. */
export function BatchCell({
  label,
  numeric,
  children,
}: {
  label: string;
  numeric?: boolean;
  children: React.ReactNode;
}) {
  return (
    <td
      role="cell"
      className={`min-w-0 px-3 py-2 max-md:grid max-md:grid-cols-2 max-md:items-start max-md:gap-2 ${numeric ? 'text-right tabular-nums' : ''}`}
    >
      <span
        aria-hidden="true"
        className="clamp-2 text-left text-xs text-(--text-secondary) md:hidden"
      >
        {label}
      </span>
      <div className="min-w-0 max-md:text-right">{children}</div>
    </td>
  );
}

export const bodyClass = 'block space-y-3 md:table-row-group md:space-y-0';
export const rowClass =
  'block rounded-lg border border-(--border-subtle) md:table-row md:rounded-none md:border-0 md:border-t';
export const tableClass = 'block w-full text-sm md:table md:table-fixed';
export const headClass = 'max-md:sr-only';
export const headerClass = 'px-3 py-2 text-left font-medium text-(--text-secondary)';
export const moneyHeaderClass = `${headerClass} text-right!`;

/** Match the previous Vietnamese money format without legacy slate/rose classes. */
export function BatchMoney({ amount, showSign = false }: { amount: number; showSign?: boolean }) {
  const signed = amount < 0 ? '- ' : showSign && amount > 0 ? '+ ' : '';
  const value = signed + Math.abs(amount).toLocaleString('vi-VN') + ' đ';
  return (
    <span
      title={value}
      className={`block truncate text-right font-medium tabular-nums ${amount < 0 ? 'text-(--status-risk-text)' : 'text-(--text-primary)'}`}
    >
      {value}
    </span>
  );
}
