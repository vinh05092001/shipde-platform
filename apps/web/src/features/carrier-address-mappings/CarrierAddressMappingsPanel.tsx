'use client';

import Link from 'next/link';
import { useContext, useState } from 'react';
import { ShellPermissions } from '@/components/shell/AppShell';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  CANONICAL_CARRIERS,
  type CarrierAddressResolution,
  type CarrierCode,
  resolveCarrierAddress,
  validateAddressResolveInput,
} from './carrier-address-mappings-api';

type LookupState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; data: CarrierAddressResolution; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null };

const LEVEL_LABELS: Record<'PROVINCE' | 'DISTRICT' | 'WARD', string> = {
  PROVINCE: 'Tỉnh / Thành phố',
  DISTRICT: 'Quận / Huyện',
  WARD: 'Phường / Xã',
};

const UNMAPPED_REASON_LABELS = {
  NO_EFFECTIVE_VERSION: 'Không có phiên bản ánh xạ đang áp dụng',
  CODE_NOT_MAPPED: 'Mã địa chỉ chưa được ánh xạ',
};

function CarrierAddressMappingsWorkspace({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [carrierCode, setCarrierCode] = useState<CarrierCode>('GHN');
  const [provinceCode, setProvinceCode] = useState('');
  const [districtCode, setDistrictCode] = useState('');
  const [wardCode, setWardCode] = useState('');
  const [at, setAt] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [state, setState] = useState<LookupState>({ kind: 'idle' });

  // Only links to screens the role can use: each target's API needs the listed permission.
  const permissions = useContext(ShellPermissions);
  const navLinks = [
    {
      href: '/settings/carriers',
      label: 'Tài khoản hãng vận chuyển',
      permission: 'iam:connect_observe_token',
    },
    {
      href: '/settings/carriers/capabilities',
      label: 'Năng lực hãng vận chuyển',
      permission: 'iam:connect_observe_token',
    },
    { href: '/orders/new', label: 'Tạo đơn hàng', permission: 'order:view_create' },
  ].filter((link) => permissions === null || permissions.includes(link.permission));

  async function executeLookup() {
    const trimmedProvince = provinceCode.trim();
    const trimmedDistrict = districtCode.trim();
    const trimmedWard = wardCode.trim();
    const trimmedAt = at.trim();
    const validationErr = validateAddressResolveInput({
      carrierCode,
      provinceCode: trimmedProvince,
      districtCode: trimmedDistrict || undefined,
      wardCode: trimmedWard || undefined,
      at: trimmedAt || undefined,
    });
    if (validationErr) {
      setFormError(validationErr);
      return;
    }
    setFormError(null);
    const session = beginLedgerSession(token);
    setState({ kind: 'loading' });
    const res = await resolveCarrierAddress(token, {
      carrierCode,
      provinceCode: trimmedProvince,
      districtCode: trimmedDistrict || undefined,
      wardCode: trimmedWard || undefined,
      at: trimmedAt || undefined,
    });
    if (!isCurrentSession(session)) return;
    if (!res.ok) {
      if (res.kind === 'unauthorized') {
        onSessionInvalid(session, res.correlationId);
        return;
      }
      if (res.kind === 'forbidden') {
        setState({ kind: 'forbidden', correlationId: res.correlationId });
        return;
      }
      setState({
        kind: 'error',
        message:
          res.kind === 'validation'
            ? 'Tham số mã địa chính chuẩn hoặc mốc thời gian không hợp lệ.'
            : res.kind === 'network'
              ? 'Không thể kết nối máy chủ để tra cứu ánh xạ địa chỉ hãng.'
              : 'Máy chủ tạm thời không thể tra cứu ánh xạ địa chỉ hãng.',
        correlationId: res.correlationId,
      });
      return;
    }
    setState({ kind: 'ready', data: res.data, correlationId: res.correlationId });
  }

  if (state.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Tài khoản chưa được cấp quyền xem/tạo đơn hàng (order:view_create) để tra cứu ánh xạ địa chỉ hãng."
        correlationId={state.correlationId}
        links={navLinks}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-(--text-secondary)">
          Chuyển đổi mã hành chính chuẩn GSO (hỗ trợ cả mô hình 2 cấp tỉnh–phường không cần quận)
          sang định danh riêng của hãng theo phiên bản hiệu lực. Hệ thống không tự suy đoán mã còn
          thiếu.
        </p>
        <div className="flex flex-wrap gap-2 text-xs">
          {navLinks.map((link) => (
            <Link key={link.href} href={link.href} className="btn-secondary text-xs py-1.5 px-3">
              {link.label}
            </Link>
          ))}
        </div>
      </div>

      {/* Lookup form */}
      <section
        aria-labelledby="adr02-form-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <h2 id="adr02-form-heading" className="text-base font-semibold text-slate-900">
          Tra cứu định danh địa chỉ hãng theo mã chuẩn GSO
        </h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeLookup();
          }}
          className="space-y-4"
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div>
              <label htmlFor="adr02-carrier" className="block text-xs font-medium text-slate-700">
                Hãng vận chuyển
              </label>
              <select
                id="adr02-carrier"
                value={carrierCode}
                onChange={(e) => setCarrierCode(e.target.value as CarrierCode)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              >
                {CANONICAL_CARRIERS.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="adr02-province" className="block text-xs font-medium text-slate-700">
                Mã tỉnh/thành (bắt buộc)
              </label>
              <input
                id="adr02-province"
                type="text"
                value={provinceCode}
                onChange={(e) => setProvinceCode(e.target.value)}
                placeholder="VD: 01 hoặc 79"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="adr02-district" className="block text-xs font-medium text-slate-700">
                Mã quận/huyện (tùy chọn)
              </label>
              <input
                id="adr02-district"
                type="text"
                value={districtCode}
                onChange={(e) => setDistrictCode(e.target.value)}
                placeholder="VD: 760"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="adr02-ward" className="block text-xs font-medium text-slate-700">
                Mã phường/xã (tùy chọn)
              </label>
              <input
                id="adr02-ward"
                type="text"
                value={wardCode}
                onChange={(e) => setWardCode(e.target.value)}
                placeholder="VD: 26734"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="adr02-at" className="block text-xs font-medium text-slate-700">
                Mốc thời gian (tùy chọn)
              </label>
              <input
                id="adr02-at"
                type="text"
                value={at}
                onChange={(e) => setAt(e.target.value)}
                placeholder="2026-12-06T02:00:00Z"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
              />
            </div>
          </div>

          {formError ? (
            <p role="alert" className="text-sm font-medium text-rose-700">
              {formError}
            </p>
          ) : null}

          <button type="submit" disabled={state.kind === 'loading'} className="btn-primary">
            {state.kind === 'loading' ? 'Đang tra cứu định danh...' : 'Tra cứu định danh hãng'}
          </button>
        </form>
      </section>

      {state.kind === 'error' ? (
        <ErrorPanel
          title="Không thể tra cứu ánh xạ địa chỉ hãng"
          error={{ message: state.message, correlationId: state.correlationId }}
          onRetry={() => void executeLookup()}
        />
      ) : null}

      {state.kind === 'ready' ? (
        <section
          aria-labelledby="adr02-result-heading"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="adr02-result-heading" className="text-base font-semibold text-slate-900">
              Kết quả chuyển đổi địa chỉ — {state.data.carrier_code}
            </h2>
            <span
              role="status"
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                state.data.status === 'MAPPED'
                  ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                  : 'bg-amber-50 text-amber-950 border border-amber-200'
              }`}
            >
              {state.data.status === 'MAPPED'
                ? 'Đã ánh xạ đầy đủ'
                : `Chưa ánh xạ: ${state.data.reason ? UNMAPPED_REASON_LABELS[state.data.reason] : 'Chưa xác định lý do'}${state.data.unmapped_level ? ` (${LEVEL_LABELS[state.data.unmapped_level]})` : ''}`}
            </span>
          </div>

          <dl className="grid gap-3 sm:grid-cols-4 text-xs">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <dt className="text-slate-500">Phiên bản ánh xạ</dt>
              <dd className="mt-1 font-mono font-semibold text-slate-900">
                {state.data.mapping_version ?? 'Chưa có phiên bản hiệu lực'}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <dt className="text-slate-500">Hiệu lực từ</dt>
              <dd className="mt-1 font-mono text-slate-900">{state.data.effective_from ?? '—'}</dd>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <dt className="text-slate-500">Hiệu lực đến (exclusive)</dt>
              <dd className="mt-1 font-mono text-slate-900">
                {state.data.effective_to ?? 'Không giới hạn'}
              </dd>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <dt className="text-slate-500">Nguồn kiểm chứng</dt>
              <dd className="mt-1 text-slate-900">{state.data.source ?? '—'}</dd>
            </div>
          </dl>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-3">Cấp hành chính</th>
                  <th className="py-2 pr-3">Mã chuẩn GSO</th>
                  <th className="py-2">Định danh của hãng</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-2.5 pr-3 text-xs font-medium text-slate-800">
                    Tỉnh / Thành phố (PROVINCE)
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-xs text-slate-900">
                    {state.data.province.canonical_code}
                  </td>
                  <td className="py-2.5 font-mono text-xs text-slate-900">
                    {state.data.province.carrier_identifier ?? 'Chưa ánh xạ'}
                  </td>
                </tr>
                {state.data.district ? (
                  <tr>
                    <td className="py-2.5 pr-3 text-xs font-medium text-slate-800">
                      Quận / Huyện (DISTRICT)
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-900">
                      {state.data.district.canonical_code}
                    </td>
                    <td className="py-2.5 font-mono text-xs text-slate-900">
                      {state.data.district.carrier_identifier ?? 'Chưa ánh xạ'}
                    </td>
                  </tr>
                ) : null}
                {state.data.ward ? (
                  <tr>
                    <td className="py-2.5 pr-3 text-xs font-medium text-slate-800">
                      Phường / Xã (WARD)
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-900">
                      {state.data.ward.canonical_code}
                    </td>
                    <td className="py-2.5 font-mono text-xs text-slate-900">
                      {state.data.ward.carrier_identifier ?? 'Chưa ánh xạ'}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <p className="font-mono text-xs text-slate-500">
            Thời điểm tra cứu: {state.data.resolved_at}
          </p>
          {state.correlationId ? <CorrelationId value={state.correlationId} /> : null}
        </section>
      ) : null}
    </div>
  );
}

export function CarrierAddressMappingsPanel() {
  return (
    <SessionScreen
      title="Tra cứu ánh xạ địa chỉ hành chính sang hãng vận chuyển"
      intro="Kiểm tra định danh tỉnh/quận/phường của từng hãng từ mã chuẩn GSO theo phiên bản có hiệu lực trước khi báo giá hoặc tạo vận đơn."
    >
      {(token, onSessionInvalid) => (
        <CarrierAddressMappingsWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
