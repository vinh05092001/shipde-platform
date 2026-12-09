'use client';

import { AlertTriangle, CheckCircle2, HelpCircle, Lock, Truck } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  buildServiceabilityInput,
  checkServiceability,
  GOODS_CATEGORIES,
  type GoodsCategory,
  type ServiceabilityAvailability,
  ServiceabilityError,
  type ServiceabilityFailureKind,
  type ServiceabilityFieldError,
  type ServiceabilityFormDraft,
  type ServiceabilityReasonCode,
  type ServiceabilityResultData,
} from './serviceability-api';

const GOODS_LABELS: Record<GoodsCategory, string> = {
  GENERAL: 'Hàng thông thường',
  DOCUMENT: 'Tài liệu / chứng từ',
  FOOD: 'Thực phẩm',
  COSMETICS: 'Mỹ phẩm',
  FRAGILE: 'Hàng dễ vỡ',
  LIQUID: 'Chất lỏng',
  BATTERY: 'Hàng có pin / ắc quy',
  FLAMMABLE: 'Hàng dễ cháy nổ',
};

const AVAILABILITY_META: Record<ServiceabilityAvailability, { label: string; badgeClass: string }> =
  {
    AVAILABLE: {
      label: 'Khả dụng',
      badgeClass: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
    },
    UNSUPPORTED: {
      label: 'Không hỗ trợ',
      badgeClass: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
    },
    UNKNOWN_ERROR: {
      label: 'Chưa xác định (lỗi/quá hạn hãng)',
      badgeClass: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
    },
    ACCOUNT_ACTION_REQUIRED: {
      label: 'Cần xử lý tài khoản hãng',
      badgeClass: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
    },
    INPUT_REQUIRED: {
      label: 'Cần bổ sung thông tin tuyến',
      badgeClass: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
    },
  };

const REASON_LABELS: Record<ServiceabilityReasonCode, string> = {
  ACCOUNT_NOT_ACTIVE: 'Tài khoản vận chuyển chưa ở trạng thái hoạt động (ACTIVE)',
  ACCOUNT_EXPIRED: 'Thông tin xác thực tài khoản hãng đã hết hạn',
  ACCOUNT_AUTH_FAILED: 'Xác thực với hãng vận chuyển thất bại',
  ADDRESS_LEVEL_REQUIRED: 'Hãng yêu cầu bổ sung cấp địa chỉ chi tiết hơn',
  ROUTE_NOT_SERVED: 'Tuyến gửi/nhận này hiện nằm ngoài phạm vi phục vụ của hãng',
  WEIGHT_LIMIT_EXCEEDED: 'Khối lượng kiện hàng vượt giới hạn dịch vụ',
  SIZE_LIMIT_EXCEEDED: 'Kích thước cạnh dài nhất vượt giới hạn dịch vụ',
  COD_LIMIT_EXCEEDED: 'Tiền thu hộ COD vượt hạn mức dịch vụ',
  GOODS_PROHIBITED: 'Nhóm hàng hóa bị cấm vận chuyển trên mọi dịch vụ',
  GOODS_NOT_ALLOWED_FOR_SERVICE: 'Nhóm hàng hóa không được phép trên loại dịch vụ này',
  CARRIER_REJECTED: 'Hãng vận chuyển từ chối tiếp nhận tuyến/kiện hàng này',
  CARRIER_DEGRADED: 'Kết nối hãng đang suy giảm — chưa thể khẳng định',
  PARTNER_CONFIRMATION_REQUIRED: 'Năng lực dịch vụ chưa được xác nhận chính thức từ đối tác',
  CARRIER_TIMEOUT: 'Hãng phản hồi quá thời gian chờ (không xem là không hỗ trợ)',
  CARRIER_UNAVAILABLE: 'Hãng vận chuyển tạm thời không phản hồi',
  CARRIER_CHECK_UNAVAILABLE: 'Chưa kết nối bộ kiểm tra trực tiếp cho hãng này',
};

const INITIAL_DRAFT: ServiceabilityFormDraft = {
  originProvince: '79',
  originDistrict: '760',
  originWard: '26734',
  destProvince: '01',
  destDistrict: '001',
  destWard: '00001',
  weightG: '500',
  lengthCm: '',
  widthCm: '',
  heightCm: '',
  codVnd: '0',
  goods: ['GENERAL'],
};

interface Feedback {
  tone: 'warn' | 'error';
  message: string;
  correlationId: string | null;
  /** Server-side field errors (400): shown as a validation error, not an access warning. */
  fields?: ServiceabilityFieldError[];
}

type DraftField = keyof ServiceabilityFormDraft;

const FIELD_LABELS: Record<DraftField, string> = {
  originProvince: 'Mã tỉnh/TP điểm gửi',
  originDistrict: 'Mã quận/huyện điểm gửi',
  originWard: 'Mã phường/xã điểm gửi',
  destProvince: 'Mã tỉnh/TP điểm nhận',
  destDistrict: 'Mã quận/huyện điểm nhận',
  destWard: 'Mã phường/xã điểm nhận',
  weightG: 'Khối lượng',
  lengthCm: 'Chiều dài',
  widthCm: 'Chiều rộng',
  heightCm: 'Chiều cao',
  codVnd: 'Tiền thu hộ COD',
  goods: 'Nhóm hàng hóa',
};

const FIELD_CODE_LABELS: Record<string, string> = {
  NOT_FOUND: 'không có trong danh mục địa chính',
  INVALID: 'không thuộc đơn vị hành chính cấp trên',
  OUT_OF_RANGE: 'nằm ngoài giới hạn cho phép',
  REQUIRED: 'là bắt buộc',
};

const fieldErrorText = (e: ServiceabilityFieldError) =>
  `${FIELD_LABELS[e.field]} ${FIELD_CODE_LABELS[e.code] ?? 'không hợp lệ'}.`;

const FIELD_IDS: Record<DraftField, string> = {
  originProvince: 'origin-province',
  originDistrict: 'origin-district',
  originWard: 'origin-ward',
  destProvince: 'dest-province',
  destDistrict: 'dest-district',
  destWard: 'dest-ward',
  weightG: 'parcel-weight',
  lengthCm: 'parcel-length',
  widthCm: 'parcel-width',
  heightCm: 'parcel-height',
  codVnd: 'parcel-cod',
  goods: `goods-${GOODS_CATEGORIES[0]}`,
};
const ERROR_ID = 'serviceability-form-error';
const SERVER_ERROR_ID = 'serviceability-server-error';

export function ServiceabilityPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [draft, setDraft] = useState<ServiceabilityFormDraft>(INITIAL_DRAFT);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  /** Set by a rejected submit: from then on the fields behind the message are marked. */
  const [attempted, setAttempted] = useState(false);
  const [output, setOutput] = useState<{
    result: ServiceabilityResultData;
    correlationId: string | null;
  } | null>(null);

  const submittingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);
  // Inputs are disabled while submitting; focus the first server-rejected field once re-enabled.
  const firstServerField = submitting ? undefined : feedback?.fields?.[0]?.field;
  useEffect(() => {
    if (firstServerField) document.getElementById(FIELD_IDS[firstServerField])?.focus();
  }, [firstServerField]);

  const built = buildServiceabilityInput(draft);
  const invalid = attempted && !built.ok ? built.fields : [];
  const serverInvalid = feedback?.fields?.map((f) => f.field) ?? [];
  const markProps = (key: DraftField) =>
    invalid.includes(key)
      ? ({ 'aria-invalid': true, 'aria-describedby': ERROR_ID } as const)
      : serverInvalid.includes(key)
        ? ({ 'aria-invalid': true, 'aria-describedby': SERVER_ERROR_ID } as const)
        : {};

  function toggleGoods(category: GoodsCategory) {
    setDraft((prev) => {
      const exists = prev.goods.includes(category);
      return {
        ...prev,
        goods: exists ? prev.goods.filter((c) => c !== category) : [...prev.goods, category],
      };
    });
  }

  async function handleCheck(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) return;
    if (!built.ok) {
      setAttempted(true);
      document.getElementById(FIELD_IDS[built.fields[0]])?.focus();
      return;
    }
    setAttempted(false);

    submittingRef.current = true;
    setSubmitting(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await checkServiceability(token, built.input, controller.signal);
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      setOutput(res);
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof ServiceabilityError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof ServiceabilityError
          ? caught
          : new ServiceabilityError('unavailable', null);
      const warnKinds: ServiceabilityFailureKind[] = ['forbidden', 'validation'];
      setOutput(null);
      if (err.kind === 'validation' && err.fields.length > 0) {
        setFeedback({
          tone: 'error',
          message: 'Thông tin kiểm tra chưa hợp lệ. Vui lòng sửa các trường được đánh dấu.',
          correlationId: err.correlationId,
          fields: err.fields,
        });
        return;
      }
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        message: err.message,
        correlationId: err.correlationId,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  const counts = output
    ? {
        available: output.result.options.filter((o) => o.availability === 'AVAILABLE').length,
        unsupported: output.result.options.filter((o) => o.availability === 'UNSUPPORTED').length,
        unknown: output.result.options.filter((o) => o.availability === 'UNKNOWN_ERROR').length,
        action: output.result.options.filter(
          (o) => o.availability === 'ACCOUNT_ACTION_REQUIRED' || o.availability === 'INPUT_REQUIRED'
        ).length,
      }
    : null;

  return (
    <div className="space-y-6">
      {feedback && (
        <section
          id={feedback.fields ? SERVER_ERROR_ID : undefined}
          role="alert"
          data-testid={`serviceability-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'warn'
              ? 'flex items-start gap-2.5 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
              : 'flex items-start gap-2.5 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm'
          }
        >
          {feedback.tone === 'warn' ? (
            <Lock
              aria-hidden="true"
              className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
            />
          ) : (
            <AlertTriangle
              aria-hidden="true"
              className="mt-0.5 h-5 w-5 shrink-0 text-(--status-risk-text)"
            />
          )}
          <div className="space-y-1">
            <p className="font-semibold">{feedback.message}</p>
            {feedback.fields && (
              <ul className="list-disc pl-4">
                {feedback.fields.map((f) => (
                  <li key={`${f.field}-${f.code}`}>{fieldErrorText(f)}</li>
                ))}
              </ul>
            )}
            <CorrelationId value={feedback.correlationId} />
          </div>
        </section>
      )}

      <form
        onSubmit={handleCheck}
        aria-labelledby="serviceability-form-heading"
        className="modern-card space-y-5 p-4 sm:p-5"
      >
        <div>
          <h2 id="serviceability-form-heading" className="flex items-center gap-2 font-semibold">
            <Truck aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
            Thông số tuyến, kiện hàng và loại hàng hóa
          </h2>
          <p className="mt-0.5 text-sm text-(--text-secondary)">
            Chỉ sử dụng mã địa chính chuẩn (GSO), không gửi thông tin liên hệ người nhận. Lỗi kết
            nối hoặc quá thời gian chờ luôn được đánh dấu “Chưa xác định”, không bao giờ bị gộp
            thành “Không hỗ trợ”.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <fieldset className="space-y-2.5 rounded-lg border border-(--border-subtle) p-3.5">
            <legend className="px-1 text-sm font-semibold">Điểm gửi (Origin GSO)</legend>
            <div className="grid gap-2.5 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor="origin-province" className="block text-xs font-medium">
                  Mã tỉnh/TP *
                </label>
                <input
                  id="origin-province"
                  type="text"
                  value={draft.originProvince}
                  disabled={submitting}
                  onChange={(e) => setDraft({ ...draft, originProvince: e.target.value })}
                  {...markProps('originProvince')}
                  className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="origin-district" className="block text-xs font-medium">
                  Mã quận/huyện
                </label>
                <input
                  id="origin-district"
                  type="text"
                  value={draft.originDistrict}
                  disabled={submitting}
                  onChange={(e) => setDraft({ ...draft, originDistrict: e.target.value })}
                  {...markProps('originDistrict')}
                  className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="origin-ward" className="block text-xs font-medium">
                  Mã phường/xã
                </label>
                <input
                  id="origin-ward"
                  type="text"
                  value={draft.originWard}
                  disabled={submitting}
                  onChange={(e) => setDraft({ ...draft, originWard: e.target.value })}
                  {...markProps('originWard')}
                  className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
            </div>
          </fieldset>

          <fieldset className="space-y-2.5 rounded-lg border border-(--border-subtle) p-3.5">
            <legend className="px-1 text-sm font-semibold">Điểm nhận (Destination GSO)</legend>
            <div className="grid gap-2.5 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor="dest-province" className="block text-xs font-medium">
                  Mã tỉnh/TP *
                </label>
                <input
                  id="dest-province"
                  type="text"
                  value={draft.destProvince}
                  disabled={submitting}
                  onChange={(e) => setDraft({ ...draft, destProvince: e.target.value })}
                  {...markProps('destProvince')}
                  className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="dest-district" className="block text-xs font-medium">
                  Mã quận/huyện
                </label>
                <input
                  id="dest-district"
                  type="text"
                  value={draft.destDistrict}
                  disabled={submitting}
                  onChange={(e) => setDraft({ ...draft, destDistrict: e.target.value })}
                  {...markProps('destDistrict')}
                  className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="dest-ward" className="block text-xs font-medium">
                  Mã phường/xã
                </label>
                <input
                  id="dest-ward"
                  type="text"
                  value={draft.destWard}
                  disabled={submitting}
                  onChange={(e) => setDraft({ ...draft, destWard: e.target.value })}
                  {...markProps('destWard')}
                  className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
            </div>
          </fieldset>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1">
            <label htmlFor="parcel-weight" className="block text-xs font-semibold">
              Khối lượng (gram) *
            </label>
            <input
              id="parcel-weight"
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              value={draft.weightG}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, weightG: e.target.value })}
              {...markProps('weightG')}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="parcel-length" className="block text-xs font-semibold">
              Dài (cm, tùy chọn)
            </label>
            <input
              id="parcel-length"
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              value={draft.lengthCm}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, lengthCm: e.target.value })}
              {...markProps('lengthCm')}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="parcel-width" className="block text-xs font-semibold">
              Rộng (cm, tùy chọn)
            </label>
            <input
              id="parcel-width"
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              value={draft.widthCm}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, widthCm: e.target.value })}
              {...markProps('widthCm')}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="parcel-height" className="block text-xs font-semibold">
              Cao (cm, tùy chọn)
            </label>
            <input
              id="parcel-height"
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              value={draft.heightCm}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, heightCm: e.target.value })}
              {...markProps('heightCm')}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="parcel-cod" className="block text-xs font-semibold">
              Tiền thu hộ COD (VND) *
            </label>
            <input
              id="parcel-cod"
              type="number"
              inputMode="numeric"
              min={0}
              step={1}
              value={draft.codVnd}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, codVnd: e.target.value })}
              {...markProps('codVnd')}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Nhóm hàng hóa khai báo</legend>
          <div className="flex flex-wrap gap-2">
            {GOODS_CATEGORIES.map((category) => {
              const checked = draft.goods.includes(category);
              return (
                <label
                  key={category}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-xs font-medium"
                >
                  <input
                    id={`goods-${category}`}
                    type="checkbox"
                    {...markProps('goods')}
                    checked={checked}
                    disabled={submitting}
                    onChange={() => toggleGoods(category)}
                  />
                  <span>{GOODS_LABELS[category]}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {!built.ok && (
          <p id={ERROR_ID} role="alert" className="text-xs text-(--status-risk-text)">
            {built.error}
          </p>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            className="btn-primary"
            disabled={submitting}
            aria-busy={submitting}
          >
            {submitting ? 'Đang kiểm tra hãng…' : 'Kiểm tra khả năng phục vụ'}
          </button>
        </div>
      </form>

      {output && counts && (
        <section
          aria-labelledby="serviceability-results-heading"
          data-testid="serviceability-results"
          className="space-y-4"
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="modern-card p-4">
              <p className="text-xs text-(--text-secondary)">Khả dụng (AVAILABLE)</p>
              <p className="mt-1 flex items-center gap-1.5 text-xl font-bold tabular-nums text-(--status-ok-text)">
                <CheckCircle2 aria-hidden="true" className="h-5 w-5" />
                {counts.available}
              </p>
            </div>
            <div className="modern-card p-4">
              <p className="text-xs text-(--text-secondary)">Chưa xác định (UNKNOWN_ERROR)</p>
              <p className="mt-1 flex items-center gap-1.5 text-xl font-bold tabular-nums text-(--status-warn-text)">
                <HelpCircle aria-hidden="true" className="h-5 w-5" />
                {counts.unknown}
              </p>
            </div>
            <div className="modern-card p-4">
              <p className="text-xs text-(--text-secondary)">Cần bổ sung / tài khoản</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-(--status-warn-text)">
                {counts.action}
              </p>
            </div>
            <div className="modern-card p-4">
              <p className="text-xs text-(--text-secondary)">Không hỗ trợ (UNSUPPORTED)</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-(--status-risk-text)">
                {counts.unsupported}
              </p>
            </div>
          </div>

          <div className="modern-card space-y-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 id="serviceability-results-heading" className="font-semibold">
                  Kết quả theo từng tài khoản & dịch vụ ({output.result.options.length})
                </h2>
                <p className="text-xs text-(--text-secondary)">
                  Quy tắc: <span className="font-mono">{output.result.rules_version}</span> · Danh
                  mục: <span className="font-mono">{output.result.catalog_revision}</span>
                </p>
              </div>
              <CorrelationId value={output.correlationId} />
            </div>

            {output.result.options.length === 0 ? (
              <p className="text-sm text-(--text-secondary)">
                Không có tài khoản vận chuyển nào trong phạm vi được cấp quyền của bạn.{' '}
                <Link href="/settings/carriers" className="underline">
                  Quản lý tài khoản vận chuyển
                </Link>
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table
                  aria-labelledby="serviceability-results-heading"
                  className="w-full min-w-max text-sm"
                >
                  <thead className="text-(--text-secondary)">
                    <tr>
                      <th scope="col" className="pb-2 pr-3 text-left">
                        Hãng & Dịch vụ
                      </th>
                      <th scope="col" className="pb-2 px-2 text-left">
                        Môi trường
                      </th>
                      <th scope="col" className="pb-2 px-2 text-left">
                        Trạng thái
                      </th>
                      <th scope="col" className="pb-2 px-2 text-left">
                        Lý do chi tiết
                      </th>
                      <th scope="col" className="pb-2 pl-2 text-right">
                        Mã đầu vào
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {output.result.options.map((opt) => {
                      const badge = AVAILABILITY_META[opt.availability];
                      return (
                        <tr
                          key={`${opt.carrier_account_id}-${opt.service_code}`}
                          className="border-t border-(--border-subtle)"
                        >
                          <th scope="row" className="py-2.5 pr-3 text-left">
                            <div className="font-semibold">
                              {opt.carrier_code} — {opt.service_code}
                            </div>
                            <div className="text-xs text-(--text-secondary)">
                              {opt.service_type}
                            </div>
                          </th>
                          <td className="py-2.5 px-2 font-mono text-xs">{opt.environment}</td>
                          <td className="py-2.5 px-2">
                            <span
                              className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${badge.badgeClass}`}
                            >
                              {badge.label}
                            </span>
                          </td>
                          <td className="py-2.5 px-2 text-xs">
                            {opt.reasons.length === 0 ? (
                              <span className="text-(--status-ok-text)">
                                Đạt toàn bộ điều kiện tuyến, kiện hàng và COD.
                              </span>
                            ) : (
                              <ul className="list-disc space-y-0.5 pl-4">
                                {opt.reasons.map((reason, idx) => (
                                  <li key={`${reason.code}-${reason.field ?? idx}`}>
                                    {REASON_LABELS[reason.code]}
                                    {reason.field ? ` (${reason.field})` : ''}
                                  </li>
                                ))}
                              </ul>
                            )}
                            {opt.availability === 'ACCOUNT_ACTION_REQUIRED' && (
                              <div className="mt-1">
                                <Link href="/settings/carriers" className="underline">
                                  Kiểm tra tài khoản vận chuyển
                                </Link>
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 pl-2 text-right font-mono text-xs text-(--text-secondary)">
                            {opt.input_hash.slice(0, 10)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
