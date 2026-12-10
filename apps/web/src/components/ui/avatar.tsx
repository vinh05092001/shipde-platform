import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const avatarVariants = cva(
  'inline-grid shrink-0 select-none place-items-center rounded-full border font-semibold uppercase leading-none',
  {
    variants: {
      size: {
        sm: 'size-6 text-xs',
        md: 'size-8 text-meta',
        lg: 'size-10 text-sm',
      },
      tone: {
        brand: 'border-(--surface-brand-border) bg-(--surface-brand) text-(--surface-brand-text)',
        neutral: 'border-(--border-card) bg-(--bg-subtle) text-(--text-secondary)',
        info: 'border-(--status-info-border) bg-(--status-info-bg) text-(--status-info-text)',
      },
    },
    defaultVariants: { size: 'md', tone: 'brand' },
  }
);

/** Up to two initials from a Vietnamese full name: "Nguyễn Văn An" -> "NA". */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const first = words[0].charAt(0);
  const last = words.length > 1 ? words[words.length - 1].charAt(0) : '';
  return (first + last).toLocaleUpperCase('vi-VN');
}

/**
 * Small initials avatar for people in tables, menus and assignee cells. The initials are
 * decorative; the person's name must be visible next to it or given as `label`.
 */
function Avatar({
  name,
  label,
  className,
  size,
  tone,
  ...props
}: Omit<React.ComponentProps<'span'>, 'children'> &
  VariantProps<typeof avatarVariants> & {
    name: string | null | undefined;
    /** Accessible name when the avatar stands alone (no visible name beside it). */
    label?: string;
  }) {
  return (
    <span
      data-slot="avatar"
      className={cn(avatarVariants({ size, tone }), className)}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      {...props}
    >
      {initialsOf(name)}
    </span>
  );
}

export { Avatar, avatarVariants };
