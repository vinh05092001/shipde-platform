'use client';

import React, { useRef, useState } from 'react';
import Link from 'next/link';
import { Copy, FilePlus2, Plus, Search, Trash2 } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import {
  CarrierAccountField,
  useCarrierAccountOptions,
} from '@/features/carriers/accounts/CarrierAccountPicker';
import type { CarrierAccountOption } from '@/features/carriers/accounts/options-api';
import { CARRIER_LABEL } from '@/features/claim-policies/labels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  createRateVersion,
  fetchStructuredRateVersion,
  RATE_ZONES,
  type RateVersionDraft,
  type RateVersionStatus,
  type RateZoneCode,
  type StructuredRateVersion,
  validateRateVersionDraft,
  VAT_ROUNDING_LABELS,
  VAT_ROUNDING_MODES,
  type VatRoundingMode,
  ZONE_LABELS,
  type ZoneDraft,
} from './rate-version-author-api';

const BUTTON = 'inline-flex min-h-10 items-center gap-2 rounded-md px-4';
const INPUT = 'modern-input min-h-10 w-full min-w-0 rounded-md px-3 py-2 text-sm';
const STATUS: Record<RateVersionStatus, { label: string; tone: StatusTone }> = {
  DRAFT: { label: 'Bản nháp', tone: 'neutral' },
  PENDING_REVIEW: { label: 'Chờ duyệt', tone: 'warn' },
  APPROVED: { label: 'Đã duyệt', tone: 'ok' },
  REJECTED: { label: 'Không được duyệt', tone: 'risk' },
};

function accountChoices(options: CarrierAccountOption[]) {
  const labels = options.map((o) => `${CARRIER_LABEL[o.carrier_code]} · ${o.alias}`);
  const seen = new Map<string, number>();
  return options.map((option, index) => {
    const label = labels[index];
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    return {
      id: option.id,
      label:
        labels.indexOf(label) === labels.lastIndexOf(label) ? label : `${label} (tài khoản ${n})`,
    };
  });
}

/** Only translate recognized validation paths; never echo field names supplied by the server. */
function validationFieldLabel(path: string): string | null {
  const labels = new Map([
    ['carrier_account_id', 'Tài khoản hãng'],
    ['service_code', 'Mã dịch vụ'],
    ['effective_from', 'Ngày bắt đầu hiệu lực'],
    ['effective_to', 'Ngày kết thúc hiệu lực'],
    ['source_reference', 'Nguồn hợp đồng'],
    ['weight_rounding_step_g', 'Bước làm tròn khối lượng'],
    ['volumetric_divisor', 'Hệ số quy đổi thể tích'],
    ['vat_rate_bps', 'Thuế suất VAT'],
    ['prices_include_vat', 'Giá cước đã bao gồm VAT'],
    ['vat_rounding', 'Quy tắc làm tròn VAT'],
  ]);
  if (labels.has(path)) return labels.get(path) ?? null;
  if (/^zones(?:\[\d+\]\.zone)?$/.test(path)) return 'Vùng cước';
  if (/^zones\[\d+\]\.brackets(?:\[\d+\](?:\.(?:up_to_g|fee_vnd))?)?$/.test(path))
    return 'Nấc khối lượng và tiền cước';
  if (/^zones\[\d+\]\.extra_step(?:\.(?:step_g|fee_vnd))?$/.test(path))
    return 'Nấc phụ phí vượt cân';
  return null;
}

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
  accountName,
}: {
  version: StructuredRateVersion;
  correlationId: string | null;
  accountName?: string;
}) {
  const [copy, setCopy] = useState<'idle' | 'done' | 'failed'>('idle');
  const brackets = version.zones.reduce((sum, zone) => sum + zone.brackets.length, 0);
  const vat = `${(version.vat_rate_bps / 100).toLocaleString('vi-VN')}%`;
  const effective = `${version.effective_from} → ${version.effective_to ?? 'Không thời hạn'}`;
  const copyReference = async () => {
    try {
      await navigator.clipboard.writeText(version.id);
      setCopy('done');
    } catch {
      setCopy('failed');
    }
  };

  return (
    <div className="space-y-3">
      <div className="grid min-w-0 gap-3 sm:grid-cols-3">
        <StatCard
          label="Vùng cước"
          value={version.zones.length}
          tone={version.zones.length ? 'brand' : 'neutral'}
        />
        <StatCard label="Nấc khối lượng" value={brackets} tone={brackets ? 'info' : 'neutral'} />
        <StatCard
          label="Thuế suất VAT"
          value={vat}
          tone={version.vat_rate_bps ? 'info' : 'neutral'}
          hint={version.prices_include_vat ? 'Giá đã gồm VAT' : 'Giá chưa gồm VAT'}
        />
      </div>
      <SectionCard title="Chi tiết quy tắc biểu giá đã lưu" testId="rate-version-read-result">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">Phiên bản {version.version}</span>
            <StatusBadge {...STATUS[version.status]} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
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
            <button
              type="button"
              className={`btn-secondary ${BUTTON}`}
              onClick={() => void copyReference()}
            >
              <Copy aria-hidden="true" size={16} />
              Sao chép mã phiên bản
            </button>
            {copy !== 'idle' && (
              <span role="status" className="text-sm text-(--text-secondary)">
                {copy === 'done'
                  ? 'Đã sao chép mã phiên bản.'
                  : 'Chưa sao chép được. Bạn có thể mở tab phê duyệt để tìm phiên bản.'}
              </span>
            )}
          </div>
          <dl className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-xs text-(--text-secondary)">Tài khoản hãng</dt>
              <dd className="clamp-2 break-words" title={accountName}>
                {accountName ?? 'Chưa có tên tài khoản'}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-(--text-secondary)">Dịch vụ</dt>
              <dd>
                {version.service_code === 'STANDARD' ? (
                  'Tiêu chuẩn'
                ) : (
                  <code
                    className="block truncate text-xs text-(--text-muted)"
                    title={version.service_code}
                  >
                    {version.service_code}
                  </code>
                )}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-(--text-secondary)">Hiệu lực</dt>
              <dd className="clamp-2 tabular-nums" title={effective}>
                {effective}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-(--text-secondary)">Làm tròn khối lượng / Quy đổi</dt>
              <dd className="tabular-nums">
                {version.weight_rounding_step_g} g ·{' '}
                {version.volumetric_divisor
                  ? `chia ${version.volumetric_divisor}`
                  : 'chỉ tính cân thực'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-(--text-secondary)">Quy tắc làm tròn VAT</dt>
              <dd>{VAT_ROUNDING_LABELS[version.vat_rounding]}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-(--text-secondary)">Nguồn hợp đồng / điều khoản</dt>
              <dd className="clamp-2 wrap-anywhere" title={version.source_reference}>
                {version.source_reference}
              </dd>
            </div>
          </dl>

          {version.zones.map((zone) => (
            <div
              key={zone.zone}
              data-testid={`rate-zone-summary-${zone.zone}`}
              className="space-y-2 border-t border-(--border-subtle) pt-3"
            >
              <h3 className="font-semibold">{ZONE_LABELS[zone.zone]}</h3>
              <p className="text-xs text-(--text-secondary)">
                {zone.extra_step
                  ? `Nấc vượt: +${formatVnd(zone.extra_step.fee_vnd)} mỗi ${zone.extra_step.step_g} g`
                  : 'Không có nấc vượt. Hệ thống báo thiếu dữ liệu nếu khối lượng vượt mức cuối.'}
              </p>
              <table
                role="table"
                className="block w-full text-left text-sm md:table md:table-fixed"
              >
                <caption className="sr-only">
                  Bảng nấc cước theo khối lượng cho vùng {ZONE_LABELS[zone.zone]}
                </caption>
                <thead role="rowgroup" className="text-xs text-(--text-secondary) max-md:sr-only">
                  <tr role="row">
                    <th role="columnheader" scope="col" className="px-3 py-2 font-medium">
                      Nấc
                    </th>
                    <th role="columnheader" scope="col" className="px-3 py-2 font-medium">
                      Khoảng khối lượng (g)
                    </th>
                    <th
                      role="columnheader"
                      scope="col"
                      className="px-3 py-2 text-right font-medium"
                    >
                      Cước gốc (VND)
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup" className="block space-y-2 md:table-row-group md:space-y-0">
                  {zone.brackets.map((bracket, index) => {
                    const from = zone.brackets[index - 1]?.up_to_g ?? 0;
                    const range = `Trên ${from} g đến ${bracket.up_to_g} g`;
                    const fee = formatVnd(bracket.fee_vnd);
                    return (
                      <tr
                        role="row"
                        key={bracket.up_to_g}
                        className="block rounded-lg border border-(--border-subtle) md:table-row md:rounded-none md:border-x-0 md:border-b-0"
                      >
                        <RateCell label="Nấc" value={String(index + 1)} />
                        <RateCell label="Khoảng khối lượng (g)" value={range} />
                        <RateCell label="Cước gốc (VND)" value={fee} money />
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ))}
          <CorrelationId disclosure value={correlationId} />
        </div>
      </SectionCard>
    </div>
  );
}

function RateCell({ label, value, money }: { label: string; value: string; money?: boolean }) {
  return (
    <td
      role="cell"
      className={`min-w-0 px-3 py-2 tabular-nums max-md:grid max-md:grid-cols-2 max-md:gap-2 ${money ? 'text-right font-medium' : ''}`}
    >
      <span aria-hidden="true" className="text-left text-xs text-(--text-secondary) md:hidden">
        {label}
      </span>
      <span className="block truncate max-md:text-right" title={value}>
        {value}
      </span>
    </td>
  );
}

function RateVersionAuthorContent({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const accountOptions = useCarrierAccountOptions(token, undefined, accountChoices);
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
          const labels = [...new Set(res.fields.map(validationFieldLabel).filter(Boolean))];
          const suffix = labels.length ? ` (${labels.join(', ')})` : '';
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
      <SectionCard>
        <EmptyState
          variant="plain"
          kind="forbidden"
          title="Bạn không có quyền xem nội dung này (403)"
          description="Bạn cần quyền soạn biểu giá hoặc quyền xem biểu giá hợp đồng trong cửa hàng này."
          testId="state-forbidden"
          action={
            <Link href="/reconciliation/rates/versions" className="btn-secondary">
              Về quản lý phiên bản biểu giá
            </Link>
          }
        />
        <CorrelationId disclosure value={forbiddenCorr} />
      </SectionCard>
    );
  }

  return (
    <div className="space-y-6">
      <SectionCard title="Tra cứu bảng nấc cước theo mã phiên bản">
        <FilterBar
          label="Tra cứu quy tắc biểu giá"
          idPrefix="rate-version-lookup"
          fields={[]}
          onChange={() => {}}
          onClear={() => setLookupId('')}
          onSubmit={handleLookup}
        >
          <div className="min-w-0 flex-1 basis-56 space-y-1">
            <label htmlFor="rate-lookup-id" className="block text-xs font-medium">
              Mã phiên bản biểu giá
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
              placeholder="Dán mã phiên bản đã sao chép"
              className={`${INPUT} font-mono`}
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
        </FilterBar>
      </SectionCard>

      {errorBanner && (
        <div id="rate-author-error">
          <SectionCard>
            <EmptyState
              kind="error"
              variant="plain"
              title={errorBanner.message}
              testId="rate-author-error"
            />
            <CorrelationId disclosure value={errorBanner.correlationId} />
          </SectionCard>
        </div>
      )}

      {result && (
        <StructuredRulesReadView
          key={result.version.id}
          version={result.version}
          correlationId={result.correlationId}
          accountName={
            accountOptions.kind === 'ok'
              ? accountOptions.options.find(
                  (option) => option.id === result.version.carrier_account_id.toLowerCase()
                )?.label
              : undefined
          }
        />
      )}

      <SectionCard
        title="Tạo bản nháp biểu giá hợp đồng"
        description="Bản nháp chỉ dùng để rà soát và gửi duyệt; nhập tiền bằng đồng và khối lượng bằng gram, dưới dạng số nguyên."
      >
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
              <CarrierAccountField
                state={
                  accountOptions.kind === 'ok'
                    ? {
                        ...accountOptions,
                        options:
                          draft.carrier_account_id &&
                          !accountOptions.options.some(
                            (option) => option.id === draft.carrier_account_id
                          )
                            ? [
                                ...accountOptions.options,
                                { id: draft.carrier_account_id, label: 'Tài khoản đã nhập' },
                              ]
                            : accountOptions.options,
                      }
                    : accountOptions.kind === 'loading'
                      ? accountOptions
                      : { ...accountOptions, correlationId: null }
                }
                invalid={invalidFields.has('rate-carrier-account')}
                describedBy={
                  invalidFields.has('rate-carrier-account') ? 'rate-validation-errors' : undefined
                }
                id="rate-carrier-account"
                value={draft.carrier_account_id}
                onChange={(value) => setDraft((prev) => ({ ...prev, carrier_account_id: value }))}
                placeholder="Nhập mã tài khoản hãng"
                className={INPUT}
              />
              {accountOptions.kind !== 'ok' && accountOptions.kind !== 'loading' && (
                <CorrelationId disclosure value={accountOptions.correlationId} />
              )}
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
                placeholder="Nhập mã dịch vụ theo hợp đồng"
                className={`${INPUT} font-mono`}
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
                className={`${INPUT} tabular-nums`}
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
                className={`${INPUT} tabular-nums`}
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
                className={`${INPUT} tabular-nums`}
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
                className={`${INPUT} tabular-nums`}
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
                className={`${INPUT} tabular-nums`}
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
                className={INPUT}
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
              className={INPUT}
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
                className="min-w-0 space-y-3 border-t border-(--border-subtle) pt-3"
              >
                <legend className="px-1 text-sm font-semibold">
                  Vùng {zoneIndex + 1}: {ZONE_LABELS[zone.zone]}
                </legend>
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div className="min-w-0 flex-1 basis-56 space-y-1">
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
                      className={INPUT}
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
                        className="btn-secondary size-11 justify-center p-0!"
                        aria-label="Xóa vùng"
                        title="Xóa vùng"
                        disabled={submitting}
                        onClick={() => removeZone(zone.id)}
                      >
                        <Trash2 aria-hidden="true" className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-2">
                  {zone.brackets.map((bracket, bracketIndex) => (
                    <div
                      key={bracket.id}
                      className="grid min-w-0 items-end gap-2 border-b border-(--border-subtle) pb-3 sm:grid-cols-3"
                    >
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
                          className={`${INPUT} tabular-nums`}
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
                          className={`${INPUT} text-right tabular-nums`}
                        />
                      </div>
                      <button
                        type="button"
                        className="btn-secondary size-11 justify-center p-0!"
                        aria-label="Xóa nấc"
                        title="Xóa nấc"
                        disabled={submitting || zone.brackets.length <= 1}
                        onClick={() => removeBracket(zone.id, bracket.id)}
                      >
                        <Trash2 aria-hidden="true" className="h-4 w-4" />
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
                          className={`${INPUT} tabular-nums`}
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
                          className={`${INPUT} text-right tabular-nums`}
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
      </SectionCard>
    </div>
  );
}

export function RateVersionAuthorPanel() {
  return (
    <SessionScreen
      title="Soạn biểu giá hợp đồng có cấu trúc"
      headerIcon={FilePlus2}
      discloseReference
      intro="Khai báo bảng cước gốc theo tài khoản hãng, dịch vụ, vùng tuyến, nấc khối lượng, quy đổi thể tích và quy tắc VAT."
    >
      {(token, onSessionInvalid) => (
        <RateVersionAuthorContent key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
