import * as React from 'react';

import { cn } from '@/lib/utils';

/** Short mark and full Vietnamese-facing name for each carrier code used in the console. */
const CARRIERS: Record<string, { mark: string; name: string }> = {
  GHN: { mark: 'GHN', name: 'GHN' },
  GHTK: { mark: 'GHTK', name: 'GHTK' },
  VIETTEL_POST: { mark: 'VTP', name: 'Viettel Post' },
  VTP: { mark: 'VTP', name: 'Viettel Post' },
  JT: { mark: 'J&T', name: 'J&T Express' },
  JT_EXPRESS: { mark: 'J&T', name: 'J&T Express' },
  'J&T': { mark: 'J&T', name: 'J&T Express' },
  SPX: { mark: 'SPX', name: 'SPX Express' },
  NINJAVAN: { mark: 'NJV', name: 'Ninja Van' },
  BEST: { mark: 'BEST', name: 'BEST Express' },
  VNPOST: { mark: 'VNP', name: 'VNPost' },
};

export function carrierInfo(code: string | null | undefined): { mark: string; name: string } {
  const key = (code ?? '').trim().toUpperCase();
  if (!key) return { mark: '?', name: 'Chưa rõ hãng' };
  return CARRIERS[key] ?? { mark: key.slice(0, 4), name: code as string };
}

/**
 * Carrier identity in one compact chip: a small dark mark with the carrier's short code, then
 * its name. `compact` shows the mark alone (name kept for screen readers and as the tooltip).
 */
function CarrierChip({
  code,
  name,
  compact = false,
  className,
  ...props
}: Omit<React.ComponentProps<'span'>, 'children'> & {
  code: string | null | undefined;
  /** Overrides the built-in display name. */
  name?: string;
  compact?: boolean;
}) {
  const info = carrierInfo(code);
  const label = name ?? info.name;
  return (
    <span
      data-slot="carrier-chip"
      data-carrier={code ?? undefined}
      className={cn('inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap', className)}
      title={compact ? label : undefined}
      {...props}
    >
      <span
        aria-hidden="true"
        className="inline-grid h-5 min-w-5 shrink-0 place-items-center rounded-sm bg-(--text-primary) px-1 font-mono text-xs leading-none font-bold tracking-tight text-(--bg-card)"
      >
        {info.mark}
      </span>
      <span className={compact ? 'sr-only' : 'truncate'}>{label}</span>
    </span>
  );
}

export { CarrierChip };
