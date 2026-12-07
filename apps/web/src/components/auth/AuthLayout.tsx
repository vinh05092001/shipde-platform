'use client';

import React from 'react';
import { PackageCheck, ShieldCheck, Wallet } from 'lucide-react';

interface AuthLayoutProps {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
}

const HIGHLIGHTS = [
  {
    icon: PackageCheck,
    title: 'Theo dõi tập trung đa hãng',
    description: 'Gom toàn bộ trạng thái vận đơn từ các hãng vận chuyển về một màn hình duy nhất.',
  },
  {
    icon: ShieldCheck,
    title: 'Chủ động xử lý đơn gặp sự cố',
    description: 'Cảnh báo sớm đơn chậm lấy, giao thất bại hoặc kẹt tuyến trước hạn chuyển hoàn.',
  },
  {
    icon: Wallet,
    title: 'Đối soát cước phí & COD minh bạch',
    description:
      'Tự động phát hiện lệch cân nặng, sai biểu giá và đối chiếu tiền COD về ngân hàng.',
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
    <div className="min-h-dvh bg-slate-50 text-slate-900 font-sans lg:grid lg:grid-cols-12">
      {/* Left Brand Showcase (Desktop) */}
      <aside
        aria-label="Giới thiệu nền tảng Ship Dễ"
        className="hidden lg:flex lg:col-span-5 bg-slate-900 text-white p-10 xl:p-12 flex-col justify-between border-r border-slate-800"
      >
        <div className="space-y-8">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-(--primary) text-white flex items-center justify-center font-black text-xl shadow-sm">
              S
            </div>
            <div>
              <span className="text-lg font-extrabold tracking-tight text-white block">
                Ship Dễ
              </span>
              <span className="text-xs font-medium text-orange-300">
                Điều hành vận tải &amp; đối soát COD
              </span>
            </div>
          </div>

          <div className="space-y-3">
            <h2 className="text-2xl xl:text-3xl font-extrabold tracking-tight text-white leading-snug">
              Kiểm soát từng vận đơn.
              <br />
              Minh bạch từng đồng COD.
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed max-w-md">
              Nền tảng vận hành sau bán dành cho chủ cửa hàng, đội CSKH, thủ kho và kế toán đối
              soát.
            </p>
          </div>

          <ul className="space-y-3 pt-2">
            {HIGHLIGHTS.map((item) => {
              const Icon = item.icon;
              return (
                <li
                  key={item.title}
                  className="rounded-xl bg-white/5 border border-white/10 p-4 flex items-start gap-3.5"
                >
                  <div className="w-9 h-9 rounded-lg bg-orange-500/20 border border-orange-400/30 text-orange-300 flex items-center justify-center shrink-0">
                    <Icon className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <div className="space-y-0.5">
                    <p className="text-sm font-semibold text-white">{item.title}</p>
                    <p className="text-xs text-slate-300 leading-relaxed">{item.description}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="pt-8 border-t border-white/10 text-xs text-slate-300 flex flex-wrap gap-x-4 gap-y-1">
          <span>Xác thực hai yếu tố</span>
          <span>·</span>
          <span>Phê duyệt tài chính 2 lớp</span>
          <span>·</span>
          <span>Tiền COD về thẳng tài khoản shop</span>
        </div>
      </aside>

      {/* Right Form Pane */}
      <main className="lg:col-span-7 flex flex-col justify-center px-4 py-10 sm:px-8 lg:px-12">
        <div className={`mx-auto w-full ${wide ? 'max-w-xl' : 'max-w-md'}`}>
          {/* Mobile Brand Mark */}
          <div className="flex items-center gap-2.5 mb-6 lg:hidden">
            <div className="w-10 h-10 rounded-xl bg-(--primary) text-white flex items-center justify-center font-black text-lg shadow-sm">
              S
            </div>
            <div>
              <span className="text-base font-extrabold text-slate-900 block">Ship Dễ</span>
              <span className="text-xs text-slate-600">Điều hành vận tải &amp; đối soát COD</span>
            </div>
          </div>

          {/* Heading */}
          <div className="space-y-1.5 mb-6">
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900">
              {title}
            </h1>
            <p className="text-sm text-slate-600">{subtitle}</p>
          </div>

          {/* Elevated Card with Brand Top Accent */}
          <div className="rounded-2xl bg-white border border-slate-200 shadow-md overflow-hidden">
            <div className="h-1.5 w-full bg-(--primary)" />
            <div className="p-6 sm:p-8 space-y-6">{children}</div>
          </div>

          {footer && <div className="mt-6 text-center text-sm text-slate-600">{footer}</div>}
        </div>
      </main>
    </div>
  );
};
