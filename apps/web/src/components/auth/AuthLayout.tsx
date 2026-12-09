'use client';

import React from 'react';
import { MotionConfig, motion } from 'framer-motion';
import { ClipboardCheck, PackageSearch, Truck } from 'lucide-react';
import { AuthBrandScene } from './AuthBrandScene';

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
        className="auth-brand-panel hidden flex-col gap-8 p-10 text-white lg:col-span-6 lg:flex xl:p-14"
      >
        <Brand />
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center">
          <p className="relative z-10 text-4xl leading-tight font-bold tracking-tight xl:text-6xl">
            Giao hàng trọn tuyến.
            <span className="auth-brand-accent block">Theo dõi từng chặng.</span>
          </p>
          <AuthBrandScene />
          <ul className="relative z-10 flex flex-wrap gap-x-5 gap-y-2 pt-5 text-sm text-slate-100">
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

      <main className="auth-stage relative isolate flex flex-col justify-center overflow-hidden px-4 py-5 sm:px-10 sm:py-10 lg:col-span-6 lg:px-14">
        <span aria-hidden="true" className="auth-blob auth-blob-a" />
        <span aria-hidden="true" className="auth-blob auth-blob-b" />
        <div className={`auth-card-wrap relative mx-auto w-full ${wide ? 'max-w-lg' : 'max-w-md'}`}>
          <div className="mb-5 px-1 text-slate-900 lg:hidden">
            <Brand />
          </div>
          <div className="auth-card relative overflow-hidden rounded-2xl border border-(--border-subtle) bg-white text-slate-900">
            <MotionConfig reducedMotion="user">
              {/* Move the step without fading actionable text below its contrast threshold. */}
              <motion.div
                key={title}
                initial={{ y: 6 }}
                animate={{ y: 0 }}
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
