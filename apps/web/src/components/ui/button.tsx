import * as React from 'react';
import { Slot } from 'radix-ui';
import { cva, type VariantProps } from 'class-variance-authority';
import type { LucideIcon } from 'lucide-react';

import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * shadcn Button on the Ship Dễ button classes: each variant is one of the `.btn-*` classes in
 * globals.css / shadcn-theme.css, so `<Button>` and legacy `className="btn-primary"` markup
 * look and behave the same (one primary per view, outline red for risky actions, filled red only
 * inside a confirm dialog).
 */
const buttonVariants = cva(
  "justify-center whitespace-nowrap select-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'btn-primary',
        secondary: 'btn-secondary',
        outline: 'btn-secondary',
        destructive: 'btn-danger',
        'destructive-solid': 'btn-danger-solid',
        ghost: 'btn-ghost',
        link: 'btn-link',
      },
      size: {
        default: '',
        sm: 'min-h-8 gap-1.5 rounded-lg px-3 py-1 pointer-coarse:min-h-11',
        lg: 'min-h-11 px-6',
        icon: 'size-10 min-h-10 rounded-lg p-0 pointer-coarse:size-11',
        'icon-sm': 'size-8 min-h-8 rounded-lg p-0 pointer-coarse:size-11',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  }
);

type ButtonProps = React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    /** Render the child element (a Link, an anchor) with the button styling. */
    asChild?: boolean;
  };

function Button({ className, variant, size, asChild = false, type, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : 'button';
  return (
    <Comp
      data-slot="button"
      data-variant={variant ?? 'default'}
      className={cn(buttonVariants({ variant, size }), className)}
      // A bare <button> inside a form would submit it; default to type="button".
      type={asChild ? type : (type ?? 'button')}
      {...props}
    />
  );
}

type IconButtonProps = Omit<ButtonProps, 'children' | 'aria-label'> & {
  /** Lucide icon shown in the button. */
  icon: LucideIcon;
  /** Required: the accessible name, also shown as the tooltip. */
  'aria-label': string;
  /** Tooltip text when it should differ from the accessible name. */
  tooltip?: React.ReactNode;
  tooltipSide?: 'top' | 'right' | 'bottom' | 'left';
};

/**
 * Icon-only action (row actions, toolbars): square ghost button whose name is required and whose
 * tooltip repeats it for sighted mouse and keyboard users. Prefer it over a text button where the
 * icon is unambiguous (sửa, xóa, sao chép, tải xuống).
 */
function IconButton({
  icon: Icon,
  tooltip,
  tooltipSide = 'top',
  variant = 'ghost',
  size = 'icon',
  ...props
}: IconButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant={variant} size={size} {...props}>
          <Icon aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide}>{tooltip ?? props['aria-label']}</TooltipContent>
    </Tooltip>
  );
}

export { Button, IconButton, buttonVariants, type ButtonProps, type IconButtonProps };
