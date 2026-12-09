'use client';

import React, { useRef, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, CheckCircle2, FilePlus2, Plus, Search, Trash2 } from 'lucide-react';
import { CorrelationId, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { CarrierAccountPicker } from '@/features/carriers/accounts/CarrierAccountPicker';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  createRateVersion,
  fetchStructuredRateVersion,
  RATE_ZONES,
  type RateVersionDraft,
  type RateZoneCode,
  type StructuredRateVersion,
  validateRateVersionDraft,
  VAT_ROUNDING_LABELS,
  VAT_ROUNDING_MODES,
  type VatRoundingMode,
  ZONE_LABELS,
  type ZoneDraft,
} from './rate-version-author-api';

const BUTTON = 'inline-flex h-10 items-center gap-2 rounded-md px-4';

function makeInitialZone(id: string, zone: RateZoneCode): ZoneDraft {
  return {
    id,
    zone,
    brackets: [
      { id: `${id}-b1`, up_to_g: '500', fee_vnd: '15000' },
      { id: `${id}-b2`, up_to_g: '1000', fee_vnd: '18000' },
    ],
    hasExtraStep: true,
    extraStepG: '500',
    extraFeeVnd: '2500',
  };
}

function makeInitialDraft(): RateVersionDraft {
  return {
    carrier_account_id: '',
    service_code: 'STANDARD',
    effective_from: '2026-12-06',
    effective_to: '',
    source_reference: '',
    volumetric_divisor: '5000',
    weight_rounding_step_g: '500',
    vat_rate_bps: '800',
    prices_include_vat: false,
    vat_rounding: 'HALF_UP',
    zones: [makeInitialZone('z1', 'INTRA_PROVINCE')],
  };
}

function StructuredRulesReadView({
  version,
  correlationId,
}: {
  version: StructuredRateVersion;
  correlationId: string | null;
}) {
  return (
    <section
      data-testid="rate-version-read-result"
      aria-label="Chi tiết quy tắc biểu giá đã lưu"
      className="modern-card space-y-4 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
            <code className="font-mono">{version.service_code}</code> · Phiên bản {version.version}{' '}
            ({version.status})
          </h2>
          <p className="text-xs text-(--text-secondary)">
            Mã phiên bản: <code className="font-mono">{version.id}</code>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`/reconciliation/rates/versions?id=${encodeURIComponent(version.id)}`}
            className={`btn-secondary ${BUTTON}`}
          >
            Mở tab phê duyệt
          </Link>
          <Link
            href={`/reconciliation/rates/simulator?id=${encodeURIComponent(version.id)}`}
            className={`btn-secondary ${BUTTON}`}
          >
            Mở giả lập tính cước
          </Link>
        </div>
      </div>

      <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs text-(--text-secondary)">Tài khoản hãng</dt>
          <dd className="font-mono text-xs break-all">{version.carrier_account_id}</dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-secondary)">Hiệu lực</dt>
          <dd className="tabular-nums">
            {version.effective_from} → {version.effective_to ?? 'Không thời hạn'}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-secondary)">Làm tròn khối lượng / Quy đổi</dt>
          <dd className="tabular-nums">
            {version.weight_rounding_step_g} g ·{' '}
            {version.volumetric_divisor
              ? `chia ${version.volumetric_divisor}`
              : 'chỉ tính cân thực'}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-secondary)">Thuế VAT</dt>
          <dd className="tabular-nums">
            {(version.vat_rate_bps / 100).toFixed(2)}% (
            {version.prices_include_vat ? 'đã gồm VAT' : 'chưa gồm VAT'}, {version.vat_rounding})
          </dd>
        </div>
        <div className="sm:col-span-2 lg:col-span-4">
          <dt className="text-xs text-(--text-secondary)">Nguồn hợp đồng / điều khoản</dt>
          <dd className="break-words">{version.source_reference}</dd>
        </div>
      </dl>

      <div className="space-y-4">
        {version.zones.map((zone) => {
          let previous = 0;
          return (
            <div
              key={zone.zone}
              data-testid={`rate-zone-summary-${zone.zone}`}
              className="space-y-2 rounded-md border border-(--border-subtle) p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">{ZONE_LABELS[zone.zone]}</h3>
                <span className="text-xs text-(--text-secondary)">
                  {zone.extra_step
                    ? `Nấc vượt: +${formatVnd(zone.extra_step.fee_vnd)} mỗi ${zone.extra_step.step_g} g`
                    : 'Không có nấc vượt (vượt mức cuối sẽ báo thiếu dữ liệu theo BR-RATE-02)'}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">
                    Bảng nấc cước theo khối lượng cho vùng {ZONE_LABELS[zone.zone]}
                  </caption>
                  <thead className="text-xs text-(--text-secondary)">
                    <tr>
                      <th scope="col" className="px-3 py-1.5 font-medium">
                        Nấc
                      </th>
                      <th scope="col" className="px-3 py-1.5 font-medium">
                        Khoảng khối lượng (g)
                      </th>
                      <th scope="col" className="px-3 py-1.5 font-medium">
                        Cước gốc (VND)
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {zone.brackets.map((bracket, index) => {
                      const fromG = previous;
                      previous = bracket.up_to_g;
                      return (
                        <tr key={bracket.up_to_g} className="border-t border-(--border-subtle)">
                          <td className="px-3 py-1.5 tabular-nums">{index + 1}</td>
                          <td className="px-3 py-1.5 tabular-nums">
                            Trên {fromG} g đến {bracket.up_to_g} g
                          </td>
                          <td className="px-3 py-1.5 font-medium tabular-nums">
                            {formatVnd(bracket.fee_vnd)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>

      <CorrelationId value={correlationId} />
    </section>
  );
}

function RateVersionAuthorContent({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [draft, setDraft] = useState<RateVersionDraft>(makeInitialDraft);
  const [nextSeq, setNextSeq] = useState(2);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [invalidFields, setInvalidFields] = useState<ReadonlySet<string>>(() => new Set());
  const [lookupInvalid, setLookupInvalid] = useState(false);
  const lookupRef = useRef<HTMLInputElement>(null);
  const markIf = (fieldId: string) =>
    invalidFields.has(fieldId)
      ? { 'aria-invalid': true as const, 'aria-describedby': 'rate-validation-errors' }
      : {};
  const clearMark = (fieldId: string) => {
    if (!invalidFields.has(fieldId)) return;
    setInvalidFields((prev) => {
      const next = new Set(prev);
      next.delete(fieldId);
      return next;
    });
  };
  const [submitting, setSubmitting] = useState(false);
  const [lookupId, setLookupId] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [forbiddenCorr, setForbiddenCorr] = useState<string | null | undefined>(undefined);
  const [errorBanner, setErrorBanner] = useState<{
    message: string;
    correlationId: string | null;
  } | null>(null);
  const [result, setResult] = useState<{
    version: StructuredRateVersion;
    correlationId: string | null;
  } | null>(null);

  const usedZones = new Set(draft.zones.map((z) => z.zone));
  const nextAvailableZone = RATE_ZONES.find((z) => !usedZones.has(z)) ?? null;

  const updateZone = (zoneId: string, updater: (z: ZoneDraft) => ZoneDraft) => {
    setDraft((prev) => ({
      ...prev,
      zones: prev.zones.map((z) => (z.id === zoneId ? updater(z) : z)),
    }));
  };

  const addZone = () => {
    if (!nextAvailableZone) return;
    const seq = nextSeq;
    setNextSeq((n) => n + 1);
    setDraft((prev) => ({
      ...prev,
      zones: [...prev.zones, makeInitialZone(`z${seq}`, nextAvailableZone)],
    }));
  };

  const removeZone = (zoneId: string) => {
    setDraft((prev) => ({
      ...prev,
      zones: prev.zones.length > 1 ? prev.zones.filter((z) => z.id !== zoneId) : prev.zones,
    }));
  };

  const addBracket = (zoneId: string) => {
    const seq = nextSeq;
    setNextSeq((n) => n + 1);
    updateZone(zoneId, (z) => ({
      ...z,
      brackets: [...z.brackets, { id: `${zoneId}-b${seq}`, up_to_g: '', fee_vnd: '' }],
    }));
  };

  const removeBracket = (zoneId: string, bracketId: string) => {
    updateZone(zoneId, (z) => ({
      ...z,
      brackets: z.brackets.length > 1 ? z.brackets.filter((b) => b.id !== bracketId) : z.brackets,
    }));
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setLookupInvalid(false);
    const check = validateRateVersionDraft(draft);
    if (!check.ok) {
      setValidationErrors(check.errors);
      setInvalidFields(new Set(check.fields));
      setErrorBanner(null);
      const first = Array.from(event.currentTarget.elements).find((el) =>
        check.fields.includes(el.id)
      );
      if (first instanceof HTMLElement) first.focus();
      return;
    }

    setValidationErrors([]);
    setInvalidFields(new Set());
    setErrorBanner(null);
    setSubmitting(true);
    const session = beginLedgerSession(token);

    createRateVersion(token, check.payload)
      .then((res) => {
        if (!isCurrentSession(session)) return;
        setSubmitting(false);
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden') {
          setForbiddenCorr(res.correlationId);
          return;
        }
        if (res.kind === 'ok') {
          setResult({ version: res.version, correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'not_found') {
          setErrorBanner({
            message:
              'Không tìm thấy tài khoản hãng vận chuyển trong phạm vi cửa hàng hoặc quyền truy cập của bạn.',
            correlationId: res.correlationId,
          });
          return;
        }
        if (res.kind === 'conflict') {
          setErrorBanner({
            message: 'Phiên bản biểu giá vừa được cập nhật đồng thời. Vui lòng thử lưu lại.',
            correlationId: res.correlationId,
          });
          return;
        }
        if (res.kind === 'payload_too_large') {
          setErrorBanner({
            message:
              'Dữ liệu biểu giá vượt quá giới hạn 32 KiB. Hãy rút gọn số nấc hoặc nguồn tham chiếu.',
            correlationId: res.correlationId,
          });
          return;
        }
        if (res.kind === 'validation') {
          const suffix = res.fields.length ? ` (${res.fields.join(', ')})` : '';
          setErrorBanner({
            message: `Máy chủ từ chối dữ liệu biểu giá chưa hợp lệ${suffix}. Không có bản nháp nào được tạo.`,
            correlationId: res.correlationId,
          });
          return;
        }
        setErrorBanner({
          message: 'Máy chủ chưa trả lời hợp lệ khi tạo phiên bản biểu giá. Vui lòng thử lại.',
          correlationId: res.correlationId,
        });
      })
      .catch(() => {
        if (!isCurrentSession(session)) return;
        setSubmitting(false);
        setErrorBanner({
          message: 'Không kết nối được tới máy chủ. Vui lòng thử lại.',
          correlationId: null,
        });
      });
  };

  const handleLookup = (event: React.FormEvent) => {
    event.preventDefault();
    if (lookingUp) return;
    setErrorBanner(null);
    setLookupInvalid(false);
    setLookingUp(true);
    const session = beginLedgerSession(token);

    fetchStructuredRateVersion(token, lookupId)
      .then((res) => {
        if (!isCurrentSession(session)) return;
        setLookingUp(false);
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden') {
          setForbiddenCorr(res.correlationId);
          return;
        }
        if (res.kind === 'ok') {
          setResult({ version: res.version, correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'not_found') {
          setErrorBanner({
            message:
              'Không tìm thấy phiên bản biểu giá trong phạm vi cửa hàng và tài khoản hãng được cấp.',
            correlationId: res.correlationId,
          });
          return;
        }
        if (res.kind === 'validation') {
          setLookupInvalid(true);
          lookupRef.current?.focus();
        }
        setErrorBanner({
          message: 'Mã phiên bản không hợp lệ hoặc máy chủ chưa trả lời được.',
          correlationId: res.correlationId,
        });
      })
      .catch(() => {
        if (!isCurrentSession(session)) return;
        setLookingUp(false);
        setErrorBanner({
          message: 'Không kết nối được tới máy chủ khi tra cứu biểu giá.',
          correlationId: null,
        });
      });
  };

  if (forbiddenCorr !== undefined) {
    return (
      <ForbiddenPanel
        message="Vai trò của bạn cần quyền reconciliation:author_rate_policy hoặc reconciliation:view_contract_rates trong phiên làm việc của cửa hàng."
        correlationId={forbiddenCorr}
        links={[{ href: '/reconciliation/rates/versions', label: 'Về quản lý phiên bản biểu giá' }]}
      />
    );
  }

  return (
    <div className="space-y-6">
      <section aria-label="Tra cứu bảng nấc cước theo mã phiên bản" className="modern-card p-5">
        <form onSubmit={handleLookup} className="flex flex-wrap items-end gap-3">
          <div className="min-w-64 flex-1 space-y-1">
            <label htmlFor="rate-lookup-id" className="block text-xs font-medium">
              Xem nhanh bảng nấc cước của phiên bản đã tạo (UUID)
            </label>
            <input
              ref={lookupRef}
              id="rate-lookup-id"
              type="text"
              value={lookupId}
              aria-invalid={lookupInvalid || undefined}
              aria-describedby={lookupInvalid ? 'rate-author-error' : undefined}
              onChange={(e) => {
                setLookupId(e.target.value);
                setLookupInvalid(false);
              }}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 font-mono text-sm"
            />
          </div>
          <button
            type="submit"
            data-testid="rate-lookup-submit"
            className={`btn-secondary ${BUTTON}`}
            disabled={lookingUp}
          >
            <Search aria-hidden="true" className="h-4 w-4" />
            {lookingUp ? 'Đang tải…' : 'Xem quy tắc'}
          </button>
        </form>
      </section>

      {errorBanner && (
        <section
          id="rate-author-error"
          role="alert"
          data-testid="rate-author-error"
          className="modern-card space-y-2 border-(--status-risk-text) p-4 text-sm"
        >
          <p className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 text-(--status-risk-text)" />
            {errorBanner.message}
          </p>
          <CorrelationId value={errorBanner.correlationId} />
        </section>
      )}

      {result && (
        <StructuredRulesReadView version={result.version} correlationId={result.correlationId} />
      )}

      <section aria-label="Soạn phiên bản biểu giá nháp mới" className="modern-card space-y-5 p-5">
        <header className="space-y-1">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <FilePlus2 aria-hidden="true" className="h-5 w-5" />
            Tạo phiên bản biểu giá hợp đồng nháp (DRAFT)
          </h2>
          <p className="text-sm text-(--text-secondary)">
            Bản nháp chỉ dùng để rà soát và gửi duyệt; mọi giá trị tiền tệ và khối lượng đều là số
            nguyên (VND, gram).
          </p>
        </header>

        <form
          onSubmit={handleSubmit}
          onChange={(e) => {
            if (e.target instanceof HTMLElement) clearMark(e.target.id);
          }}
          aria-label="Biểu mẫu tạo biểu giá nháp"
          className="space-y-5"
        >
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1">
              <label htmlFor="rate-carrier-account" className="block text-xs font-medium">
                Tài khoản hãng
              </label>
              <CarrierAccountPicker
                token={token}
                invalid={invalidFields.has('rate-carrier-account')}
                describedBy={
                  invalidFields.has('rate-carrier-account') ? 'rate-validation-errors' : undefined
                }
                id="rate-carrier-account"
                value={draft.carrier_account_id}
                onChange={(value) => setDraft((prev) => ({ ...prev, carrier_account_id: value }))}
                placeholder="11111111-1111-4111-8111-111111111111"
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="rate-service-code" className="block text-xs font-medium">
                Mã dịch vụ
              </label>
              <input
                {...markIf('rate-service-code')}
                id="rate-service-code"
                type="text"
                value={draft.service_code}
                onChange={(e) => setDraft((prev) => ({ ...prev, service_code: e.target.value }))}
                placeholder="STANDARD"
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 font-mono text-sm"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="rate-effective-from" className="block text-xs font-medium">
                Hiệu lực từ ngày (YYYY-MM-DD)
              </label>
              <input
                {...markIf('rate-effective-from')}
                id="rate-effective-from"
                type="text"
                value={draft.effective_from}
                onChange={(e) => setDraft((prev) => ({ ...prev, effective_from: e.target.value }))}
                placeholder="2026-12-06"
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="rate-effective-to" className="block text-xs font-medium">
                Hiệu lực đến ngày (tùy chọn)
              </label>
              <input
                {...markIf('rate-effective-to')}
                id="rate-effective-to"
                type="text"
                value={draft.effective_to}
                onChange={(e) => setDraft((prev) => ({ ...prev, effective_to: e.target.value }))}
                placeholder="Để trống nếu không thời hạn"
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="rate-weight-step" className="block text-xs font-medium">
                Bước làm tròn khối lượng (g)
              </label>
              <input
                {...markIf('rate-weight-step')}
                id="rate-weight-step"
                type="text"
                inputMode="numeric"
                value={draft.weight_rounding_step_g}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, weight_rounding_step_g: e.target.value }))
                }
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="rate-volumetric-divisor" className="block text-xs font-medium">
                Hệ số quy đổi thể tích (cm³/kg, tùy chọn)
              </label>
              <input
                {...markIf('rate-volumetric-divisor')}
                id="rate-volumetric-divisor"
                type="text"
                inputMode="numeric"
                value={draft.volumetric_divisor}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, volumetric_divisor: e.target.value }))
                }
                placeholder="5000 hoặc bỏ trống"
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="rate-vat-bps" className="block text-xs font-medium">
                Thuế suất VAT (bps, 800 = 8%)
              </label>
              <input
                {...markIf('rate-vat-bps')}
                id="rate-vat-bps"
                type="text"
                inputMode="numeric"
                value={draft.vat_rate_bps}
                onChange={(e) => setDraft((prev) => ({ ...prev, vat_rate_bps: e.target.value }))}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="rate-vat-rounding" className="block text-xs font-medium">
                Quy tắc làm tròn VAT
              </label>
              <select
                id="rate-vat-rounding"
                value={draft.vat_rounding}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    vat_rounding: e.target.value as VatRoundingMode,
                  }))
                }
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              >
                {VAT_ROUNDING_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {VAT_ROUNDING_LABELS[mode]}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-end pb-2">
              <label className="inline-flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={draft.prices_include_vat}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, prices_include_vat: e.target.checked }))
                  }
                />
                Giá cước đã bao gồm VAT
              </label>
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="rate-source-ref" className="block text-xs font-medium">
              Nguồn hợp đồng / phụ lục (bắt buộc)
            </label>
            <input
              {...markIf('rate-source-ref')}
              id="rate-source-ref"
              type="text"
              value={draft.source_reference}
              onChange={(e) => setDraft((prev) => ({ ...prev, source_reference: e.target.value }))}
              placeholder="Ví dụ: Phụ lục 01 HĐ GHN-2026 trang 3"
              className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
            />
          </div>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">Bảng vùng cước và nấc khối lượng</h3>
              <button
                type="button"
                data-testid="rate-add-zone"
                className={`btn-secondary ${BUTTON}`}
                disabled={!nextAvailableZone || submitting}
                onClick={addZone}
              >
                <Plus aria-hidden="true" className="h-4 w-4" />
                Thêm vùng cước
              </button>
            </div>

            {draft.zones.map((zone, zoneIndex) => (
              <fieldset
                key={zone.id}
                data-testid={`rate-zone-editor-${zoneIndex}`}
                className="space-y-3 rounded-md border border-(--border-subtle) p-4"
              >
                <legend className="px-1 text-sm font-semibold">
                  Vùng {zoneIndex + 1}: {ZONE_LABELS[zone.zone]}
                </legend>
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div className="min-w-56 space-y-1">
                    <label htmlFor={`zone-select-${zone.id}`} className="block text-xs font-medium">
                      Chọn vùng tuyến
                    </label>
                    <select
                      {...markIf(`zone-select-${zone.id}`)}
                      id={`zone-select-${zone.id}`}
                      value={zone.zone}
                      onChange={(e) =>
                        updateZone(zone.id, (z) => ({
                          ...z,
                          zone: e.target.value as RateZoneCode,
                        }))
                      }
                      className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
                    >
                      {RATE_ZONES.map((code) => (
                        <option key={code} value={code}>
                          {ZONE_LABELS[code]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      data-testid={`rate-add-bracket-${zoneIndex}`}
                      className={`btn-secondary ${BUTTON}`}
                      disabled={submitting || zone.brackets.length >= 50}
                      onClick={() => addBracket(zone.id)}
                    >
                      <Plus aria-hidden="true" className="h-4 w-4" />
                      Thêm nấc cân
                    </button>
                    {draft.zones.length > 1 && (
                      <button
                        type="button"
                        className={`btn-secondary ${BUTTON}`}
                        disabled={submitting}
                        onClick={() => removeZone(zone.id)}
                      >
                        <Trash2 aria-hidden="true" className="h-4 w-4" />
                        Xóa vùng
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-2">
                  {zone.brackets.map((bracket, bracketIndex) => (
                    <div key={bracket.id} className="grid items-end gap-2 sm:grid-cols-3">
                      <div className="space-y-1">
                        <label
                          htmlFor={`bracket-weight-${bracket.id}`}
                          className="block text-xs font-medium"
                        >
                          Nấc {bracketIndex + 1} — Đến tối đa (g)
                        </label>
                        <input
                          {...markIf(`bracket-weight-${bracket.id}`)}
                          id={`bracket-weight-${bracket.id}`}
                          type="text"
                          inputMode="numeric"
                          value={bracket.up_to_g}
                          onChange={(e) =>
                            updateZone(zone.id, (z) => ({
                              ...z,
                              brackets: z.brackets.map((b) =>
                                b.id === bracket.id ? { ...b, up_to_g: e.target.value } : b
                              ),
                            }))
                          }
                          className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor={`bracket-fee-${bracket.id}`}
                          className="block text-xs font-medium"
                        >
                          Nấc {bracketIndex + 1} — Tiền cước (VND)
                        </label>
                        <input
                          {...markIf(`bracket-fee-${bracket.id}`)}
                          id={`bracket-fee-${bracket.id}`}
                          type="text"
                          inputMode="numeric"
                          value={bracket.fee_vnd}
                          onChange={(e) =>
                            updateZone(zone.id, (z) => ({
                              ...z,
                              brackets: z.brackets.map((b) =>
                                b.id === bracket.id ? { ...b, fee_vnd: e.target.value } : b
                              ),
                            }))
                          }
                          className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
                        />
                      </div>
                      <button
                        type="button"
                        className={`btn-secondary ${BUTTON}`}
                        disabled={submitting || zone.brackets.length <= 1}
                        onClick={() => removeBracket(zone.id, bracket.id)}
                      >
                        <Trash2 aria-hidden="true" className="h-4 w-4" />
                        Xóa nấc
                      </button>
                    </div>
                  ))}
                </div>

                <div className="space-y-2 border-t border-(--border-subtle) pt-3">
                  <label className="inline-flex items-center gap-2 text-sm font-medium">
                    <input
                      type="checkbox"
                      checked={zone.hasExtraStep}
                      onChange={(e) =>
                        updateZone(zone.id, (z) => ({ ...z, hasExtraStep: e.target.checked }))
                      }
                    />
                    Có nấc phụ phí vượt cân trên mức cuối
                  </label>
                  {zone.hasExtraStep && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label
                          htmlFor={`extra-step-g-${zone.id}`}
                          className="block text-xs font-medium"
                        >
                          Mỗi bước vượt (g)
                        </label>
                        <input
                          {...markIf(`extra-step-g-${zone.id}`)}
                          id={`extra-step-g-${zone.id}`}
                          type="text"
                          inputMode="numeric"
                          value={zone.extraStepG}
                          onChange={(e) =>
                            updateZone(zone.id, (z) => ({ ...z, extraStepG: e.target.value }))
                          }
                          className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor={`extra-fee-vnd-${zone.id}`}
                          className="block text-xs font-medium"
                        >
                          Phụ phí mỗi bước (VND)
                        </label>
                        <input
                          {...markIf(`extra-fee-vnd-${zone.id}`)}
                          id={`extra-fee-vnd-${zone.id}`}
                          type="text"
                          inputMode="numeric"
                          value={zone.extraFeeVnd}
                          onChange={(e) =>
                            updateZone(zone.id, (z) => ({ ...z, extraFeeVnd: e.target.value }))
                          }
                          className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </fieldset>
            ))}
          </div>

          {validationErrors.length > 0 && (
            <div
              id="rate-validation-errors"
              role="alert"
              data-testid="rate-validation-errors"
              className="space-y-1 rounded-md border border-(--status-risk-text) p-3 text-sm text-(--status-risk-text)"
            >
              <p className="font-semibold">Vui lòng kiểm tra lại dữ liệu biểu giá:</p>
              <ul className="list-disc space-y-0.5 pl-5">
                {validationErrors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              data-testid="rate-submit-draft"
              className={`btn-primary ${BUTTON}`}
              disabled={submitting}
            >
              {submitting ? 'Đang lưu phiên bản nháp…' : 'Lưu phiên bản nháp'}
            </button>
            <Link href="/reconciliation/rates/versions" className={`btn-secondary ${BUTTON}`}>
              Về quản lý phiên bản biểu giá
            </Link>
          </div>
        </form>
      </section>
    </div>
  );
}

export function RateVersionAuthorPanel() {
  return (
    <SessionScreen
      title="Soạn biểu giá hợp đồng có cấu trúc"
      intro="Khai báo bảng cước gốc theo tài khoản hãng, dịch vụ, vùng tuyến, nấc khối lượng, quy đổi thể tích và quy tắc VAT."
    >
      {(token, onSessionInvalid) => (
        <RateVersionAuthorContent key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
