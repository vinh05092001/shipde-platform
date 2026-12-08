'use client';

import React from 'react';
import { MotionConfig, motion } from 'framer-motion';
import { ClipboardCheck, PackageSearch, Truck } from 'lucide-react';

interface AuthLayoutProps {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
}

const WORKFLOW = [
  { label: 'Theo dõi vận đơn', icon: Truck },
  { label: 'Xử lý đơn gặp sự cố', icon: PackageSearch },
  { label: 'Đối soát tiền thu hộ', icon: ClipboardCheck },
];

function Brand() {
  return (
    <div className="flex items-center gap-3">
      <span
        className="grid size-10 place-items-center rounded-xl bg-(--primary) text-lg font-bold text-white"
        aria-hidden="true"
      >
        S
      </span>
      <span className="text-lg font-bold tracking-tight">Ship Dễ</span>
    </div>
  );
}

export const AuthLayout: React.FC<AuthLayoutProps> = ({
  title,
  subtitle,
  children,
  footer,
  wide = false,
}) => {
  return (
    <div className="auth-form-pane min-h-dvh font-sans lg:grid lg:grid-cols-12">
      <aside
        aria-label="Giới thiệu Ship Dễ"
        className="auth-brand-panel relative isolate hidden flex-col justify-between gap-12 overflow-hidden p-10 text-white lg:col-span-5 lg:flex xl:p-14"
      >
        <div className="auth-brand-grid pointer-events-none absolute inset-0" aria-hidden="true" />
        <div className="relative">
          <Brand />
        </div>
        <div className="relative max-w-lg space-y-6">
          <p className="max-w-xs text-4xl leading-tight font-bold tracking-tight xl:text-5xl">
            Một nơi để vận hành giao hàng.
          </p>
          <ul className="grid gap-2 border-t border-white/20 pt-5 text-sm text-slate-100">
            {WORKFLOW.map(({ label, icon: Icon }) => (
              <li key={label} className="flex min-h-10 items-center gap-3">
                <span className="grid size-9 place-items-center rounded-lg bg-white/10">
                  <Icon className="size-5 text-orange-200" aria-hidden="true" />
                </span>
                {label}
              </li>
            ))}
          </ul>
        </div>
      </aside>

      <main className="flex flex-col justify-center px-4 py-5 sm:px-10 sm:py-10 lg:col-span-7 lg:px-14">
        <div className={`mx-auto w-full ${wide ? 'max-w-lg' : 'max-w-md'}`}>
          <div className="mb-5 px-1 text-slate-900 lg:hidden">
            <Brand />
          </div>
          <div className="overflow-hidden rounded-2xl border border-(--border-subtle) bg-white text-slate-900 shadow-sm">
            <MotionConfig reducedMotion="user">
              {/* Each step fades in over 200 ms (ease-out); reduced motion keeps only the fade. */}
              <motion.div
                key={title}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.2, ease: 'easeOut' }}
                className="space-y-5 p-5 sm:space-y-6 sm:p-9"
              >
                <div className="space-y-2">
                  <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
                    {title}
                  </h1>
                  {subtitle && <p className="text-sm leading-relaxed text-slate-600">{subtitle}</p>}
                </div>
                {children}
              </motion.div>
            </MotionConfig>
            {footer && (
              <div className="border-t border-slate-200 bg-slate-50 px-5 py-3 text-center text-sm text-slate-600 sm:px-9">
                {footer}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
