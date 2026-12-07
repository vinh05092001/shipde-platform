'use client';

import React from 'react';
import Link from 'next/link';
import { ShellTargets } from '@/components/shell/AppShell';
import { TrackingCode, Money, StatusBadge, AutomationBadge } from './ui/OperationalComponents';
import {
  MASTER_SHIPMENTS,
  MASTER_EXCEPTIONS,
  MASTER_DISCREPANCIES,
  MASTER_CLAIMS,
  getUnifiedMetrics,
} from '@/services/unifiedDataStore';
import {
  Package,
  AlertTriangle,
  Clock,
  DollarSign,
  TrendingUp,
  ArrowRight,
  ShieldCheck,
  CheckCircle2,
  Sliders,
  RotateCcw,
  Truck,
} from 'lucide-react';

interface Props {
  role: string;
  onNavigate: (tab: string) => void;
}

export const ControlTowerTab: React.FC<Props> = ({ onNavigate }) => {
  const createOrderTarget = React.useContext(ShellTargets).find(
    (target) => target.id === 'source-order-new'
  );
  const metrics = getUnifiedMetrics();

  const urgentExceptions = MASTER_EXCEPTIONS.filter((e) => e.status === 'OPEN').slice(0, 3);
  const urgentDiscrepancies = MASTER_DISCREPANCIES.filter((d) => d.status === 'OPEN').slice(0, 3);

  return (
    <div className="w-full space-y-6">
      {/* Executive Operational Hero Banner */}
      <div className="rounded-xl bg-slate-900 text-white border border-slate-800 shadow-sm p-5 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-orange-300">
            <span className="w-2 h-2 rounded-full bg-orange-400" />
            <span>Điều hành thời gian thực</span>
          </div>
          <h1 className="text-lg font-bold text-white">Tổng quan vận hành &amp; đối soát COD</h1>
          <p className="text-xs text-slate-300">
            Theo dõi bưu kiện đang giao, xử lý đơn gặp sự cố và kiểm soát chênh lệch cước phí, tiền
            COD tự động.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 border border-white/15 text-xs font-semibold text-white">
            <Package className="w-3.5 h-3.5 text-sky-300" />
            <span>{metrics.activeShipments} đơn đang giao</span>
          </span>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 border border-amber-400/30 text-xs font-semibold text-amber-200">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-300" />
            <span>{metrics.openExceptionsCount} sự cố cần xử lý</span>
          </span>
          {createOrderTarget && (
            <Link
              href={createOrderTarget.href}
              className="btn-primary inline-flex h-9 min-h-0 items-center px-3 text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              {createOrderTarget.label}
            </Link>
          )}
        </div>
      </div>

      {/* 4 Unified Operational KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Metric 1: Active Shipments */}
        <div
          onClick={() => onNavigate('shipments')}
          className="modern-card overflow-hidden cursor-pointer flex flex-col justify-between group"
        >
          <div className="h-1.5 w-full bg-blue-500" />
          <div className="p-5 flex-1 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">Bưu kiện đang vận chuyển</span>
              <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 border border-blue-100 flex items-center justify-center shrink-0">
                <Package className="w-4 h-4" />
              </div>
            </div>
            <div className="my-3">
              <div className="text-3xl font-extrabold font-mono text-slate-900">
                {metrics.activeShipments}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Trên tổng số {metrics.totalShipments} bưu kiện trong hệ thống
              </div>
            </div>
            <div className="flex items-center gap-1 text-xs font-semibold text-blue-700 group-hover:underline pt-2.5 border-t border-slate-100">
              <span>Mở danh sách vận đơn</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </div>
          </div>
        </div>

        {/* Metric 2: Open Exceptions Needing Rescue */}
        <div
          onClick={() => onNavigate('exceptions')}
          className="modern-card overflow-hidden cursor-pointer flex flex-col justify-between group"
        >
          <div className="h-1.5 w-full bg-amber-500" />
          <div className="p-5 flex-1 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">Sự cố cần xử lý gấp</span>
              <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 border border-amber-100 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-4 h-4" />
              </div>
            </div>
            <div className="my-3">
              <div className="text-3xl font-extrabold font-mono text-amber-600">
                {metrics.openExceptionsCount}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Giao thất bại, trễ lấy hàng, đọng trung chuyển
              </div>
            </div>
            <div className="flex items-center gap-1 text-xs font-semibold text-amber-700 group-hover:underline pt-2.5 border-t border-slate-100">
              <span>Vào hộp việc CSKH</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </div>
          </div>
        </div>

        {/* Metric 3: Financial Discrepancies */}
        <div
          onClick={() => onNavigate('reconciliation')}
          className="modern-card overflow-hidden cursor-pointer flex flex-col justify-between group"
        >
          <div className="h-1.5 w-full bg-rose-500" />
          <div className="p-5 flex-1 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">
                Khoản lệch cước &amp; COD
              </span>
              <div className="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 border border-rose-100 flex items-center justify-center shrink-0">
                <DollarSign className="w-4 h-4" />
              </div>
            </div>
            <div className="my-3">
              <div className="text-3xl font-extrabold font-mono text-rose-600">
                <Money amount={metrics.totalDiscrepancyAmount} state="confirmed" />
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {metrics.openDiscrepanciesCount} khoản lệch đang chờ duyệt
              </div>
            </div>
            <div className="flex items-center gap-1 text-xs font-semibold text-rose-700 group-hover:underline pt-2.5 border-t border-slate-100">
              <span>Duyệt đối soát chênh lệch</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </div>
          </div>
        </div>

        {/* Metric 4: Rescued & Recovered Value */}
        <div
          onClick={() => onNavigate('three_ledgers')}
          className="modern-card overflow-hidden cursor-pointer flex flex-col justify-between group"
        >
          <div className="h-1.5 w-full bg-emerald-500" />
          <div className="p-5 flex-1 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-600">Bồi thường đã thu hồi</span>
              <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-100 flex items-center justify-center shrink-0">
                <TrendingUp className="w-4 h-4" />
              </div>
            </div>
            <div className="my-3">
              <div className="text-3xl font-extrabold font-mono text-emerald-700">
                <Money amount={1500000} state="confirmed" />
              </div>
              <div className="text-xs text-slate-500 mt-1">
                Tiền bồi thường thực nhận đã về tài khoản
              </div>
            </div>
            <div className="flex items-center gap-1 text-xs font-semibold text-emerald-700 group-hover:underline pt-2.5 border-t border-slate-100">
              <span>Xem báo cáo đối soát</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </div>
          </div>
        </div>
      </div>

      {/* Priority Work Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Panel 1: Urgent Exceptions Requiring Action */}
        <div className="modern-card overflow-hidden">
          <div className="flex justify-between items-center gap-3 px-6 py-4 bg-amber-50/75 border-b border-amber-200/70">
            <div>
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>Đơn gặp sự cố cần xử lý hôm nay</span>
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Các đơn giao chưa thành công sắp đến hạn hãng tự động chuyển hoàn.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('exceptions')}
              className="btn-secondary h-8 min-h-0 px-3 py-0 text-xs shrink-0"
            >
              Xem tất cả ({metrics.openExceptionsCount})
            </button>
          </div>

          <div className="divide-y divide-slate-100">
            {urgentExceptions.map((exc) => (
              <div
                key={exc.id}
                className="px-6 py-3.5 flex items-center justify-between gap-3 hover:bg-amber-50/40 transition-colors"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <TrackingCode
                      code={exc.tracking_code}
                      onClick={() => onNavigate('exceptions')}
                    />
                    <span className="font-bold text-xs text-slate-700">{exc.carrier_code}</span>
                    <span className="badge-warn text-xs">Còn {exc.hours_remaining}h</span>
                  </div>
                  <div className="text-xs text-slate-700 font-medium">
                    {exc.carrier_reason || 'Khách không nghe máy (Lần 1)'}
                  </div>
                  <div className="text-xs text-(--text-secondary)">
                    Người nhận: <strong>{exc.recipient_name}</strong> · COD:{' '}
                    <Money amount={exc.cod_amount} state="pending" className="inline text-xs" />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onNavigate('exceptions')}
                  className="btn-primary h-8 min-h-0 text-xs shrink-0 py-0 px-3"
                >
                  Xử lý ngay
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Panel 2: Urgent Discrepancies Requiring Approval */}
        <div className="modern-card overflow-hidden">
          <div className="flex justify-between items-center gap-3 px-6 py-4 bg-rose-50/75 border-b border-rose-200/70">
            <div>
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <DollarSign className="w-4 h-4 text-rose-600 shrink-0" />
                <span>Khoản lệch cước &amp; COD chờ duyệt</span>
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Tự động đối chiếu sai lệch cân nặng, cước hợp đồng và trừ cước trùng.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reconciliation')}
              className="btn-secondary h-8 min-h-0 px-3 py-0 text-xs shrink-0"
            >
              Đối soát kỳ này
            </button>
          </div>

          <div className="divide-y divide-slate-100">
            {urgentDiscrepancies.map((disc) => (
              <div
                key={disc.id}
                className="px-6 py-3.5 flex items-center justify-between gap-3 hover:bg-rose-50/40 transition-colors"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <TrackingCode
                      code={disc.tracking_code}
                      onClick={() => onNavigate('reconciliation')}
                    />
                    <StatusBadge status={disc.type} />
                  </div>
                  <div className="text-xs text-slate-700">{disc.reason}</div>
                  <div className="text-xs text-rose-700 font-bold font-mono">
                    Chênh lệch:{' '}
                    <Money amount={disc.discrepancy_amount} state="confirmed" className="inline" />
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onNavigate('reconciliation')}
                  className="btn-secondary h-8 min-h-0 text-xs shrink-0 py-0 px-3 font-semibold"
                >
                  Kiểm tra
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
