'use client';

import React from 'react';
import { ArrowUpRight, CheckCircle2, ShieldCheck, Truck } from 'lucide-react';

interface AuthLayoutProps {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
}

const PREVIEW_ROWS = [
  {
    code: 'GHN88291042',
    carrier: 'GHN Express',
    detail: 'Đã giao thành công · Khớp COD',
    amount: '450.000 đ',
    tone: 'text-emerald-300',
  },
  {
    code: 'GHTK77129031',
    carrier: 'GHTK',
    detail: 'Hẹn giao lại ca chiều · Đã xác nhận',
    amount: '720.000 đ',
    tone: 'text-amber-300',
  },
  {
    code: 'VTP99401288',
    carrier: 'Viettel Post',
    detail: 'Đã đối soát sao kê ngân hàng',
    amount: '1.280.000 đ',
    tone: 'text-sky-300',
  },
];

export const AuthLayout: React.FC<AuthLayoutProps> = ({
  title,
  subtitle,
  children,
  footer,
  wide = false,
}) => {
  return (
    <div className="auth-brand-panel relative min-h-dvh text-white font-sans overflow-hidden lg:grid lg:grid-cols-12">
      <div className="auth-brand-grid pointer-events-none absolute inset-0" aria-hidden="true" />

      {/* Left Brand Showcase (Desktop) */}
      <aside
        aria-label="Giới thiệu nền tảng Ship Dễ"
        className="relative z-10 hidden lg:flex lg:col-span-6 p-10 xl:p-14 flex-col justify-between"
      >
        <div className="space-y-10">
          {/* Brand Mark */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-(--primary) text-white flex items-center justify-center font-extrabold text-lg shadow-sm ring-1 ring-white/20">
                S
              </div>
              <div>
                <span className="text-base font-bold tracking-tight text-white block">Ship Dễ</span>
                <span className="text-xs text-slate-300">
                  Vận hành giao hàng &amp; đối soát COD
                </span>
              </div>
            </div>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-white/10 text-orange-200 ring-1 ring-white/15">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <span>Đồng bộ đa hãng</span>
            </span>
          </div>

          {/* Editorial Headline */}
          <div className="space-y-4 max-w-lg">
            <h2 className="text-3xl xl:text-4xl font-bold tracking-tight text-white leading-tight">
              Kiểm soát từng vận đơn.
              <span className="block text-orange-300 mt-1">Minh bạch từng đồng COD.</span>
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              Một không gian làm việc thống nhất cho chủ shop, CSKH, thủ kho và kế toán — theo dõi
              hành trình, xử lý đơn lỗi sớm và đối chiếu từng dòng sao kê ngân hàng.
            </p>
          </div>

          {/* Realistic Live Product Snapshot */}
          <div
            aria-hidden="true"
            className="rounded-2xl bg-slate-900/75 ring-1 ring-white/15 shadow-2xl overflow-hidden max-w-lg"
          >
            <div className="px-5 py-3.5 border-b border-white/10 flex items-center justify-between bg-white/5">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                <Truck className="w-4 h-4 text-orange-300" />
                <span>Tổng quan đối soát hôm nay</span>
              </div>
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300">
                <span>Khớp 99,2%</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </span>
            </div>

            <div className="grid grid-cols-2 divide-x divide-white/10 border-b border-white/10">
              <div className="p-4">
                <p className="text-xs text-slate-400">COD đã đối soát về shop</p>
                <p className="text-xl font-bold text-white tabular-nums mt-1">142.850.000 đ</p>
              </div>
              <div className="p-4">
                <p className="text-xs text-slate-400">Tỷ lệ giao thành công</p>
                <p className="text-xl font-bold text-emerald-300 tabular-nums mt-1">96,4%</p>
              </div>
            </div>

            <div className="divide-y divide-white/10">
              {PREVIEW_ROWS.map((row) => (
                <div key={row.code} className="px-5 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-white">{row.code}</span>
                      <span className="text-xs text-slate-400">· {row.carrier}</span>
                    </div>
                    <p className={`text-xs mt-0.5 truncate ${row.tone}`}>{row.detail}</p>
                  </div>
                  <span className="font-mono text-xs font-semibold text-slate-200 tabular-nums shrink-0">
                    {row.amount}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Bottom Trust Strip */}
        <div className="relative z-10 pt-8 border-t border-white/10 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-300">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
            <span>Xác thực hai yếu tố</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-orange-300" aria-hidden="true" />
            <span>Phê duyệt tài chính 2 lớp</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-sky-300" aria-hidden="true" />
            <span>Tiền COD chuyển thẳng ngân hàng shop</span>
          </span>
        </div>
      </aside>

      {/* Right Form Pane */}
      <main className="relative z-10 lg:col-span-6 flex flex-col justify-center px-5 py-10 sm:px-10 lg:px-14">
        <div className={`mx-auto w-full ${wide ? 'max-w-lg' : 'max-w-md'}`}>
          {/* Mobile Brand Mark */}
          <div className="flex items-center gap-2.5 mb-6 lg:hidden">
            <div className="w-9 h-9 rounded-xl bg-(--primary) text-white flex items-center justify-center font-extrabold text-base shadow-sm ring-1 ring-white/20">
              S
            </div>
            <div>
              <span className="text-base font-bold text-white block">Ship Dễ</span>
              <span className="text-xs text-slate-300">Vận hành giao hàng &amp; đối soát COD</span>
            </div>
          </div>

          {/* Crisp Floating White Form Card on Unified Dark Editorial Canvas */}
          <div className="rounded-2xl bg-white text-slate-900 ring-1 ring-white/15 shadow-2xl overflow-hidden">
            <div className="p-7 sm:p-9 space-y-6">
              <div className="space-y-2 pb-4 border-b border-slate-100">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-orange-50 border border-orange-200/80 text-xs font-semibold text-(--primary)">
                  <span className="w-1.5 h-1.5 rounded-full bg-(--primary)" aria-hidden="true" />
                  <span>Cổng vận hành Ship Dễ</span>
                </div>
                <h1 className="text-2xl font-bold tracking-tight text-slate-900">{title}</h1>
                <p className="text-sm text-slate-600 leading-relaxed">{subtitle}</p>
              </div>

              {children}
            </div>

            {footer && (
              <div className="px-7 sm:px-9 py-4 bg-slate-50 border-t border-slate-100 text-center text-sm text-slate-600">
                {footer}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
