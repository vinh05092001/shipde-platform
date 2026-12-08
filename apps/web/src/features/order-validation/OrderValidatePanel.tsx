'use client';

import type { OrderValidation } from '@shipde/contracts';
import { AlertTriangle, CheckCircle2, ClipboardCheck, Lock, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { labelForIssueCode, labelForIssueField } from './issue-labels';
import {
  buildOrderValidatePayload,
  type OrderValidateDraft,
  OrderValidateError,
  type OrderValidateFailureKind,
  validateSourceOrder,
} from './order-validate-api';

const INITIAL_DRAFT: OrderValidateDraft = {
  sourceOrderCode: '',
  warehouseId: '',
  recipientName: '',
  recipientPhone: '',
  province: '',
  district: '',
  ward: '',
  street: '',
  itemName: '',
  itemQty: '1',
  weightG: '500',
  lengthCm: '',
  widthCm: '',
  heightCm: '',
  codVnd: '0',
  feePayer: 'SENDER',
  prohibitedGoodsAcknowledged: false,
};

interface Feedback {
  kind: OrderValidateFailureKind;
  tone: 'warn' | 'error';
  message: string;
  correlationId: string | null;
}

export function OrderValidatePanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [draft, setDraft] = useState<OrderValidateDraft>(INITIAL_DRAFT);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  // Event audit 08/12 (P2): an empty order code is caught here instead of posting an empty form.
  const [codeError, setCodeError] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<{
    validation: OrderValidation;
    correlationId: string | null;
  } | null>(null);

  const roleDenied = feedback?.kind === 'forbidden';
  const submittingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  async function handleValidate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || roleDenied) return;
    if (!draft.sourceOrderCode.trim()) {
      setResult(null);
      setCodeError('Nhập mã đơn hàng nguồn.');
      codeRef.current?.focus();
      return;
    }
    setCodeError(null);

    submittingRef.current = true;
    setSubmitting(true);
    setFeedback(null);
    setResult(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await validateSourceOrder(
        token,
        buildOrderValidatePayload(draft),
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      setResult(res);
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof OrderValidateError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof OrderValidateError ? caught : new OrderValidateError('unavailable', null);
      const warnKinds: OrderValidateFailureKind[] = ['forbidden', 'scope-forbidden', 'bad-request'];
      setFeedback({
        kind: err.kind,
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Link href="/orders/new" className="text-(--text-secondary) underline">
          Mở biểu mẫu tạo đơn hàng nguồn
        </Link>
      </div>

      {feedback && (
        <section
          role="alert"
          data-testid={`order-validate-feedback-${feedback.tone}`}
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
            <CorrelationId value={feedback.correlationId} />
          </div>
        </section>
      )}

      <form
        onSubmit={handleValidate}
        onChange={() => setResult(null)}
        aria-labelledby="order-validate-heading"
        className="modern-card space-y-5 p-4 sm:p-5"
      >
        <div>
          <h2 id="order-validate-heading" className="flex items-center gap-2 font-semibold">
            <ClipboardCheck aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
            Kiểm tra hợp lệ đơn hàng trước khi lưu
          </h2>
          <p className="mt-0.5 text-sm text-(--text-secondary)">
            Hệ thống kiểm tra toàn bộ trường bắt buộc, mã đơn trùng, cam kết hàng cấm và cảnh báo
            trùng lặp trong 24 giờ mà không ghi dữ liệu hay xóa thông tin bạn đang nhập.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1">
            <label htmlFor="val-order-code" className="block text-xs font-semibold">
              Mã đơn hàng nguồn
            </label>
            <input
              ref={codeRef}
              id="val-order-code"
              type="text"
              value={draft.sourceOrderCode}
              disabled={submitting}
              aria-invalid={codeError ? true : undefined}
              aria-describedby={codeError ? 'val-order-code-error' : undefined}
              onChange={(e) => {
                setDraft({ ...draft, sourceOrderCode: e.target.value });
                if (e.target.value.trim()) setCodeError(null);
              }}
              placeholder="VD: DH-2026-0001"
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
            />
            {codeError && (
              <p
                id="val-order-code-error"
                role="alert"
                className="text-sm text-(--status-risk-text)"
              >
                {codeError}
              </p>
            )}
          </div>
          <div className="space-y-1">
            <label htmlFor="val-warehouse" className="block text-xs font-semibold">
              Mã kho gửi (ID/Code)
            </label>
            <input
              id="val-warehouse"
              type="text"
              value={draft.warehouseId}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, warehouseId: e.target.value })}
              placeholder="Tùy chọn hoặc UUID kho"
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="val-fee-payer" className="block text-xs font-semibold">
              Bên trả phí vận chuyển
            </label>
            <select
              id="val-fee-payer"
              value={draft.feePayer}
              disabled={submitting}
              onChange={(e) =>
                setDraft({ ...draft, feePayer: e.target.value as 'SENDER' | 'RECEIVER' })
              }
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm"
            >
              <option value="SENDER">Người gửi trả cước (SENDER)</option>
              <option value="RECEIVER">Người nhận trả cước (RECEIVER)</option>
            </select>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div className="space-y-1">
            <label htmlFor="val-recip-name" className="block text-xs font-semibold">
              Tên người nhận
            </label>
            <input
              id="val-recip-name"
              type="text"
              value={draft.recipientName}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, recipientName: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="val-recip-phone" className="block text-xs font-semibold">
              Số điện thoại người nhận
            </label>
            <input
              id="val-recip-phone"
              type="tel"
              value={draft.recipientPhone}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, recipientPhone: e.target.value })}
              placeholder="09xxxxxxxx"
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="val-street" className="block text-xs font-semibold">
              Địa chỉ chi tiết
            </label>
            <input
              id="val-street"
              type="text"
              value={draft.street}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, street: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="val-province" className="block text-xs font-semibold">
              Tỉnh / Thành phố
            </label>
            <input
              id="val-province"
              type="text"
              value={draft.province}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, province: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="val-district" className="block text-xs font-semibold">
              Quận / Huyện
            </label>
            <input
              id="val-district"
              type="text"
              value={draft.district}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, district: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="val-ward" className="block text-xs font-semibold">
              Phường / Xã
            </label>
            <input
              id="val-ward"
              type="text"
              value={draft.ward}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, ward: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm"
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="space-y-1 lg:col-span-2">
            <label htmlFor="val-item-name" className="block text-xs font-semibold">
              Tên sản phẩm
            </label>
            <input
              id="val-item-name"
              type="text"
              value={draft.itemName}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, itemName: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="val-item-qty" className="block text-xs font-semibold">
              Số lượng
            </label>
            <input
              id="val-item-qty"
              type="number"
              inputMode="numeric"
              min={1}
              value={draft.itemQty}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, itemQty: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="val-weight" className="block text-xs font-semibold">
              Khối lượng (g)
            </label>
            <input
              id="val-weight"
              type="number"
              inputMode="numeric"
              min={1}
              value={draft.weightG}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, weightG: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1 lg:col-span-2">
            <label htmlFor="val-cod" className="block text-xs font-semibold">
              Tiền thu hộ COD (VND)
            </label>
            <input
              id="val-cod"
              type="number"
              inputMode="numeric"
              min={0}
              value={draft.codVnd}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, codVnd: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
        </div>

        <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-(--border-subtle) p-3 text-sm">
          <input
            id="val-prohibited-ack"
            type="checkbox"
            checked={draft.prohibitedGoodsAcknowledged}
            disabled={submitting}
            onChange={(e) => setDraft({ ...draft, prohibitedGoodsAcknowledged: e.target.checked })}
            className="mt-1"
          />
          <span>
            <span className="font-semibold">Cam kết không gửi hàng cấm vận chuyển</span> — Tôi xác
            nhận đơn hàng không chứa hàng hóa bị cấm theo quy định pháp luật và đơn vị vận chuyển.
          </span>
        </label>

        {!roleDenied && (
          <div className="flex justify-end">
            <button
              type="submit"
              className="btn-primary"
              disabled={submitting}
              aria-busy={submitting}
            >
              {submitting ? 'Đang kiểm tra…' : 'Kiểm tra hợp lệ đơn hàng'}
            </button>
          </div>
        )}
      </form>

      {result && (
        <section
          aria-labelledby="order-validate-result-heading"
          data-testid="order-validate-result"
          className={`modern-card space-y-4 p-4 sm:p-5 ${
            result.validation.valid
              ? 'border-(--status-ok-border)'
              : 'border-(--status-risk-border)'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h2
              id="order-validate-result-heading"
              className="flex items-center gap-2 font-semibold"
            >
              {result.validation.valid ? (
                <>
                  <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
                  Đơn hàng hợp lệ — sẵn sàng lưu
                </>
              ) : (
                <>
                  <ShieldAlert aria-hidden="true" className="h-5 w-5 text-(--status-risk-text)" />
                  Phát hiện {result.validation.blocking.length} lỗi chặn cần xử lý
                </>
              )}
            </h2>
            <CorrelationId value={result.correlationId} />
          </div>

          {result.validation.blocking.length > 0 && (
            <div className="space-y-2" data-testid="order-validate-blocking">
              <h3 className="text-sm font-semibold text-(--status-risk-text)">
                Lỗi chặn ({result.validation.blocking.length})
              </h3>
              <ul className="space-y-1.5">
                {result.validation.blocking.map((issue, idx) => (
                  <li
                    key={`${issue.field}-${issue.code}-${idx}`}
                    className="rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) px-3 py-2 text-sm"
                  >
                    <span className="font-semibold">{labelForIssueField(issue.field)}</span>:{' '}
                    {labelForIssueCode(issue.code)}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {result.validation.warnings.length > 0 && (
            <div className="space-y-2" data-testid="order-validate-warnings">
              <h3 className="text-sm font-semibold text-(--status-warn-text)">
                Cảnh báo không chặn ({result.validation.warnings.length})
              </h3>
              <ul className="space-y-1.5">
                {result.validation.warnings.map((issue, idx) => (
                  <li
                    key={`${issue.field}-${issue.code}-${idx}`}
                    className="rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) px-3 py-2 text-sm"
                  >
                    <span className="font-semibold">{labelForIssueField(issue.field)}</span>:{' '}
                    {labelForIssueCode(issue.code)}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
