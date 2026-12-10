import React from 'react';
import { CircleCheck, Inbox, Lock, SearchX, TriangleAlert, type LucideIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

/**
 * What the empty area means (DESIGN audit S9):
 * - `first-use`: nothing created yet; brand icon and one primary next step.
 * - `filtered`: the filters hide every row; offer "Xóa lọc".
 * - `all-clear`: work queue done; green check, no call to action needed.
 * - `error`: loading failed; say what happened, that data is unchanged, and offer a retry.
 * - `forbidden`: the role cannot see this; lock icon and who to ask.
 */
export type EmptyStateKind = 'first-use' | 'filtered' | 'all-clear' | 'error' | 'forbidden';

const KIND_DEFAULTS: Record<EmptyStateKind, { icon: LucideIcon; title: string }> = {
  'first-use': { icon: Inbox, title: 'Chưa có dữ liệu' },
  filtered: { icon: SearchX, title: 'Không có kết quả với bộ lọc này' },
  'all-clear': { icon: CircleCheck, title: 'Không có việc cần xử lý' },
  error: { icon: TriangleAlert, title: 'Chưa tải được dữ liệu' },
  forbidden: { icon: Lock, title: 'Bạn chưa có quyền xem mục này' },
};

export interface EmptyStateProps {
  /** Icon in the tinted circle; defaults to the kind's icon. */
  icon?: LucideIcon;
  /** A ready-made icon element, for callers that already hold one (takes precedence over `icon`). */
  iconNode?: React.ReactNode;
  /** Defaults to the kind's Vietnamese title. */
  title?: string;
  description?: React.ReactNode;
  /** The next step (button or link); `children` remains supported for richer content. */
  action?: React.ReactNode;
  children?: React.ReactNode;
  /** `plain` drops the card chrome for use inside a SectionCard (no card inside a card). */
  variant?: 'card' | 'plain';
  kind?: EmptyStateKind;
  /** Technical detail (lookup code) behind a "Chi tiết kỹ thuật" disclosure; for errors only. */
  details?: React.ReactNode;
  className?: string;
  testId?: string;
}

/** Empty list or quiet page: tinted icon, what is (not) here and the next action. */
export function EmptyState({
  icon,
  iconNode,
  title,
  description,
  action,
  children,
  variant = 'card',
  kind = 'first-use',
  details,
  className,
  testId,
}: EmptyStateProps) {
  const Icon = icon ?? KIND_DEFAULTS[kind].icon;
  return (
    <section
      className={cn(variant === 'card' ? 'modern-card console-empty' : 'console-empty', className)}
      data-kind={kind === 'first-use' ? undefined : kind}
      data-testid={testId}
    >
      <span aria-hidden="true" className="empty-state-icon">
        {iconNode ?? <Icon size={24} />}
      </span>
      <div role={kind === 'error' ? 'alert' : 'status'}>
        <h2 className="console-card-title">{title ?? KIND_DEFAULTS[kind].title}</h2>
        {description && <p className="mt-1 text-(--text-secondary)">{description}</p>}
      </div>
      {action}
      {children}
      {details && (
        <details className="empty-state-details">
          <summary>Chi tiết kỹ thuật</summary>
          <div className="mt-1 font-mono text-meta text-(--text-muted)">{details}</div>
        </details>
      )}
    </section>
  );
}
