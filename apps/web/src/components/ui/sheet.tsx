'use client';

import * as React from 'react';
import { Dialog as SheetPrimitive } from 'radix-ui';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';
import { DialogCloseButton, useReturnFocus } from '@/components/ui/dialog';

/*
 * Two layers:
 * - `Sheet` keeps its original props ({ open, onOpenChange, title, children, variant }) for the
 *   feature dialogs, the mobile navigation drawer and the command palette. It is now a Radix
 *   dialog: focus trap, Escape, outside click, scroll lock and focus return come from Radix
 *   instead of hand-written handlers. The default `sheet` variant slides up as a bottom sheet on a
 *   phone and is a centred dialog that fits its content from 640px.
 * - The shadcn parts (`SheetRoot`, `SheetContent side=…`, header, footer…) build new side panels.
 */

/** Entry motion per legacy variant; the geometry lives in shadcn-theme.css (.sheet-dialog). */
const legacySheetMotion = {
  sheet: 'max-sm:data-[state=open]:slide-in-from-bottom-8 sm:data-[state=open]:zoom-in-95',
  drawer: 'data-[state=open]:slide-in-from-left data-[state=closed]:slide-out-to-left',
  command: 'data-[state=open]:zoom-in-95',
} as const;

function Sheet({
  open,
  onOpenChange,
  title,
  children,
  variant = 'sheet',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: React.ReactNode;
  /** `sheet`: form dialog; `drawer`: left navigation panel; `command`: palette near the top. */
  variant?: 'sheet' | 'drawer' | 'command';
}) {
  const returnFocus = useReturnFocus({});
  return (
    <SheetPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <SheetPrimitive.Portal>
        <SheetOverlay />
        <SheetPrimitive.Content
          data-slot="sheet-content"
          data-variant={variant}
          aria-describedby={undefined}
          {...returnFocus}
          className={cn(
            'shell-modal outline-hidden',
            'sheet-dialog',
            'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
            legacySheetMotion[variant]
          )}
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border py-2 pr-2 pl-5">
            <SheetPrimitive.Title className="console-card-title leading-snug">
              {title}
            </SheetPrimitive.Title>
            <DialogCloseButton label={'Đóng ' + title} />
          </div>
          {/* A sectioning element keeps a <header> inside the sheet from becoming a page banner
              now that the dialog is portalled to the end of <body>. */}
          <section className="min-h-0 flex-1 overflow-y-auto">{children}</section>
        </SheetPrimitive.Content>
      </SheetPrimitive.Portal>
    </SheetPrimitive.Root>
  );
}

function SheetRoot(props: React.ComponentProps<typeof SheetPrimitive.Root>) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}

function SheetTrigger(props: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />;
}

function SheetClose(props: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />;
}

function SheetOverlay({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        'fixed inset-0 z-50 bg-overlay data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
        className
      )}
      {...props}
    />
  );
}

const sheetContentVariants = cva(
  'fixed z-50 flex flex-col bg-card text-card-foreground shadow-popover outline-hidden data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:duration-300 data-[state=closed]:duration-200',
  {
    variants: {
      side: {
        right:
          'inset-y-0 right-0 h-full w-3/4 border-l border-border data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right sm:max-w-sm',
        left: 'inset-y-0 left-0 h-full w-3/4 border-r border-border data-[state=open]:slide-in-from-left data-[state=closed]:slide-out-to-left sm:max-w-sm',
        top: 'inset-x-0 top-0 h-auto border-b border-border data-[state=open]:slide-in-from-top data-[state=closed]:slide-out-to-top',
        bottom:
          'inset-x-0 bottom-0 h-auto max-h-dvh rounded-t-2xl border-t border-border data-[state=open]:slide-in-from-bottom data-[state=closed]:slide-out-to-bottom',
      },
    },
    defaultVariants: { side: 'right' },
  }
);

function SheetContent({
  className,
  children,
  side,
  closeLabel = 'Đóng',
  onOpenAutoFocus,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> &
  VariantProps<typeof sheetContentVariants> & { closeLabel?: string }) {
  const returnFocus = useReturnFocus({ onOpenAutoFocus, onCloseAutoFocus });
  return (
    <SheetPrimitive.Portal>
      <SheetOverlay />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        className={cn(sheetContentVariants({ side }), className)}
        {...returnFocus}
        {...props}
      >
        {children}
        <DialogCloseButton label={closeLabel} className="absolute top-3 right-3" />
      </SheetPrimitive.Content>
    </SheetPrimitive.Portal>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-header"
      className={cn('flex flex-col gap-1 border-b border-border p-4 pr-14', className)}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn('mt-auto flex flex-col gap-2 border-t border-border p-4', className)}
      {...props}
    />
  );
}

function SheetTitle({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn('console-card-title text-foreground', className)}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn('text-meta text-muted-foreground', className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetOverlay,
  SheetRoot,
  SheetTitle,
  SheetTrigger,
};
