'use client';

import { AlertTriangle, Award, Clock, Info, Lock, Scale } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { quoteServiceLabel } from '@/features/live-quotes/quote-service-label';
import {
  buildQuoteComparisonRequest,
  compareLiveQuotes,
  type LiveQuoteAvailability,
  type QuoteBadge,
  type QuoteComparisonData,
  type QuoteComparisonDraft,
  QuoteComparisonError,
  type QuoteComparisonFailureKind,
} from './quote-comparison-api';

const BADGE_META: Record<QuoteBadge, { label: string; className: string }> = {
  CHEAPEST: {
    label: 'Rẻ nhất',
    className: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  },
  FASTEST: {
    label: 'Nhanh nhất',
    className: 'border-(--status-info-border) bg-(--status-info-bg) text-(--status-info-text)',
  },
  BALANCED: {
    label: 'Cân bằng',
    className: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  },
};

const ACCOUNT_AVAIL_LABELS: Record<LiveQuoteAvailability, string> = {
  AVAILABLE: 'Có báo giá',
  UNSUPPORTED: 'Không hỗ trợ',
  UNKNOWN_ERROR: 'Chưa xác định (lỗi/quá hạn hãng)',
  ACCOUNT_ACTION_REQUIRED: 'Cần xử lý tài khoản hãng',
};

const INITIAL_DRAFT: QuoteComparisonDraft = {
  originProvince: '79',
  originDistrict: '760',
  originWard: '26734',
  destProvince: '01',
  destDistrict: '001',
  destWard: '00001',
  weightGram: '500',
  declaredValueVnd: '200000',
  codVnd: '200000',
  lengthCm: '',
  widthCm: '',
  heightCm: '',
};

const FIELD_IDS: Record<keyof QuoteComparisonDraft, string> = {
  originProvince: 'qc-origin-province',
  originDistrict: 'qc-origin-district',
  originWard: 'qc-origin-ward',
  destProvince: 'qc-dest-province',
  destDistrict: 'qc-dest-district',
  destWard: 'qc-dest-ward',
  weightGram: 'qc-weight',
  declaredValueVnd: 'qc-declared',
  codVnd: 'qc-cod',
  lengthCm: 'qc-length',
  widthCm: 'qc-width',
  heightCm: 'qc-height',
};

const FORM_ERROR_ID = 'qc-form-error';

interface Feedback {
  tone: 'warn' | 'error';
  message: string;
  correlationId: string | null;
}

function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(parsed);
}

export function QuoteComparisonPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [draft, setDraft] = useState<QuoteComparisonDraft>(INITIAL_DRAFT);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  // Set by a rejected submit; the marks follow the live draft, so fixing a field clears them.
  const [attempted, setAttempted] = useState(false);
  const [output, setOutput] = useState<{
    comparison: QuoteComparisonData;
    correlationId: string | null;
  } | null>(null);

  const submittingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const built = buildQuoteComparisonRequest(draft);
  const rejected = attempted && !built.ok ? new Set(built.fields) : null;
  const fieldMarks = (key: keyof QuoteComparisonDraft) =>
    rejected?.has(key)
      ? { 'aria-invalid': true as const, 'aria-describedby': FORM_ERROR_ID }
      : { 'aria-invalid': undefined, 'aria-describedby': undefined };

  async function handleCompare(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) return;
    if (!built.ok) {
      setAttempted(true);
      const first = built.fields[0];
      if (first) document.getElementById(FIELD_IDS[first])?.focus();
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await compareLiveQuotes(token, built.input, controller.signal);
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      setOutput(res);
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof QuoteComparisonError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof QuoteComparisonError
          ? caught
          : new QuoteComparisonError('unavailable', null);
      const warnKinds: QuoteComparisonFailureKind[] = ['forbidden', 'validation'];
      setOutput(null);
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <Link href="/shipping-options/serviceability" className="text-(--text-secondary) underline">
          Kiểm tra khả năng phục vụ
        </Link>
        <Link href="/settings/recommendation-weights" className="text-(--text-secondary) underline">
          Cấu hình trọng số gợi ý
        </Link>
        <Link href="/settings/routing-policy" className="text-(--text-secondary) underline">
          Chính sách định tuyến tự động
        </Link>
      </div>

      {feedback && (
        <section
          role="alert"
          data-testid={`quote-compare-feedback-${feedback.tone}`}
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
        onSubmit={handleCompare}
        aria-labelledby="quote-compare-form-heading"
        className="modern-card space-y-5 p-4 sm:p-5"
      >
        <div>
          <h2 id="quote-compare-form-heading" className="flex items-center gap-2 font-semibold">
            <Scale aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
            Thông số tuyến & kiện hàng để so sánh báo giá trực tiếp
          </h2>
          <p className="mt-0.5 text-sm text-(--text-secondary)">
            Hệ thống hỏi song song toàn bộ tài khoản vận chuyển đủ điều kiện, tự loại các báo giá đã
            hết hạn và gắn nhãn Rẻ nhất, Nhanh nhất, Cân bằng.
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <fieldset className="space-y-2 rounded-lg border border-(--border-subtle) p-3.5">
            <legend className="px-1 text-sm font-semibold">Điểm gửi (GSO)</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor="qc-origin-province" className="block text-xs font-medium">
                  Mã tỉnh/TP *
                </label>
                <input
                  id="qc-origin-province"
                  {...fieldMarks('originProvince')}
                  type="text"
                  value={draft.originProvince}
                  disabled={submitting}
                  onChange={(e) => setDraft({ ...draft, originProvince: e.target.value })}
                  className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="qc-origin-district" className="block text-xs font-medium">
                  Mã quận/huyện *
                </label>
                <input
                  id="qc-origin-district"
                  {...fieldMarks('originDistrict')}
                  type="text"
                  value={draft.originDistrict}
                  disabled={submitting}
                  onChange={(e) => setDraft({ ...draft, originDistrict: e.target.value })}
                  className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="qc-origin-ward" className="block text-xs font-medium">
                  Mã phường/xã *
                </label>
                <input
                  id="qc-origin-ward"
                  {...fieldMarks('originWard')}
                  type="text"
                  value={draft.originWard}
                  disabled={submitting}
                  onChange={(e) => setDraft({ ...draft, originWard: e.target.value })}
                  className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
            </div>
          </fieldset>

          <fieldset className="space-y-2 rounded-lg border border-(--border-subtle) p-3.5">
            <legend className="px-1 text-sm font-semibold">Điểm nhận (GSO)</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor="qc-dest-province" className="block text-xs font-medium">
                  Mã tỉnh/TP *
                </label>
                <input
                  id="qc-dest-province"
                  {...fieldMarks('destProvince')}
                  type="text"
                  value={draft.destProvince}
                  disabled={submitting}
                  onChange={(e) => setDraft({ ...draft, destProvince: e.target.value })}
                  className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="qc-dest-district" className="block text-xs font-medium">
                  Mã quận/huyện *
                </label>
                <input
                  id="qc-dest-district"
                  {...fieldMarks('destDistrict')}
                  type="text"
                  value={draft.destDistrict}
                  disabled={submitting}
                  onChange={(e) => setDraft({ ...draft, destDistrict: e.target.value })}
                  className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="qc-dest-ward" className="block text-xs font-medium">
                  Mã phường/xã *
                </label>
                <input
                  id="qc-dest-ward"
                  {...fieldMarks('destWard')}
                  type="text"
                  value={draft.destWard}
                  disabled={submitting}
                  onChange={(e) => setDraft({ ...draft, destWard: e.target.value })}
                  className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
            </div>
          </fieldset>
        </div>

        <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div className="space-y-1">
            <label htmlFor="qc-weight" className="block text-xs font-semibold">
              Khối lượng (g) *
            </label>
            <input
              id="qc-weight"
              {...fieldMarks('weightGram')}
              type="number"
              inputMode="numeric"
              min={1}
              value={draft.weightGram}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, weightGram: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="qc-declared" className="block text-xs font-semibold">
              Giá trị khai báo (VND) *
            </label>
            <input
              id="qc-declared"
              {...fieldMarks('declaredValueVnd')}
              type="number"
              inputMode="numeric"
              min={0}
              value={draft.declaredValueVnd}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, declaredValueVnd: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="qc-cod" className="block text-xs font-semibold">
              Tiền thu hộ COD (VND) *
            </label>
            <input
              id="qc-cod"
              {...fieldMarks('codVnd')}
              type="number"
              inputMode="numeric"
              min={0}
              value={draft.codVnd}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, codVnd: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="qc-length" className="block text-xs font-semibold">
              Dài (cm)
            </label>
            <input
              id="qc-length"
              {...fieldMarks('lengthCm')}
              type="number"
              inputMode="numeric"
              min={1}
              value={draft.lengthCm}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, lengthCm: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="qc-width" className="block text-xs font-semibold">
              Rộng (cm)
            </label>
            <input
              id="qc-width"
              {...fieldMarks('widthCm')}
              type="number"
              inputMode="numeric"
              min={1}
              value={draft.widthCm}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, widthCm: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="qc-height" className="block text-xs font-semibold">
              Cao (cm)
            </label>
            <input
              id="qc-height"
              {...fieldMarks('heightCm')}
              type="number"
              inputMode="numeric"
              min={1}
              value={draft.heightCm}
              disabled={submitting}
              onChange={(e) => setDraft({ ...draft, heightCm: e.target.value })}
              className="w-full rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
            />
          </div>
        </div>

        {!built.ok && (
          <p id={FORM_ERROR_ID} role="alert" className="text-xs text-(--status-risk-text)">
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
            {submitting ? 'Đang hỏi báo giá…' : 'So sánh báo giá trực tiếp'}
          </button>
        </div>
      </form>

      {output && (
        <div className="space-y-4" data-testid="quote-compare-results">
          <section
            role="status"
            data-testid="quote-compare-history-note"
            className="flex items-center gap-2 rounded-xl border border-(--border-subtle) px-4 py-3 text-xs text-(--text-secondary)"
          >
            <Info aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span>
              Chưa có dữ liệu hiệu suất lịch sử hãng vận chuyển — xếp hạng hiện chỉ dựa trên tổng
              cước và SLA cam kết tại thời điểm {formatDateTime(output.comparison.compared_at)}.
            </span>
          </section>

          {output.comparison.truncated && (
            <section
              role="status"
              className="rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) px-4 py-3 text-xs font-semibold text-(--status-warn-text)"
            >
              Cửa hàng có hơn 25 tài khoản vận chuyển đủ điều kiện; chỉ 25 tài khoản đầu tiên được
              hỏi trong lượt này.
            </section>
          )}

          <section
            aria-labelledby="compared-options-heading"
            className="modern-card space-y-4 p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="compared-options-heading" className="flex items-center gap-2 font-semibold">
                <Award aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
                Phương án khả dụng & còn hiệu lực ({output.comparison.options.length})
              </h2>
              <CorrelationId value={output.correlationId} />
            </div>

            {output.comparison.options.length === 0 ? (
              <p className="text-sm text-(--text-secondary)">
                Chưa có báo giá khả dụng nào còn hiệu lực cho tuyến và kiện hàng này. Xem bảng trạng
                thái từng tài khoản hãng bên dưới để biết lý do chi tiết.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table
                  aria-labelledby="compared-options-heading"
                  className="w-full min-w-max text-sm"
                >
                  <thead className="text-(--text-secondary)">
                    <tr>
                      <th scope="col" className="pb-2 pr-3 text-left">
                        Hãng & Dịch vụ
                      </th>
                      <th scope="col" className="pb-2 px-2 text-left">
                        Nhãn nổi bật
                      </th>
                      <th scope="col" className="pb-2 px-2 text-right">
                        Tổng cước (VND)
                      </th>
                      <th scope="col" className="pb-2 px-2 text-left">
                        SLA cam kết
                      </th>
                      <th scope="col" className="pb-2 px-2 text-right">
                        Điểm cân bằng
                      </th>
                      <th scope="col" className="pb-2 pl-2 text-right">
                        Hết hạn báo giá
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {output.comparison.options.map((opt) => (
                      <tr
                        key={`${opt.carrier_account_id}-${opt.service_code}`}
                        className="border-t border-(--border-subtle)"
                      >
                        <th scope="row" className="py-2.5 pr-3 text-left font-semibold">
                          {opt.carrier_code === 'VIETTEL_POST' ? 'Viettel Post' : opt.carrier_code}{' '}
                          — {quoteServiceLabel(opt.service_code)}
                        </th>
                        <td className="py-2.5 px-2">
                          {opt.badges.length === 0 ? (
                            <span className="text-xs text-(--text-secondary)">—</span>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {opt.badges.map((badge) => (
                                <span
                                  key={badge}
                                  className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${BADGE_META[badge].className}`}
                                >
                                  {BADGE_META[badge].label}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-right font-semibold tabular-nums">
                          {formatVnd(opt.total_fee_vnd)}
                        </td>
                        <td className="py-2.5 px-2 tabular-nums">
                          {opt.sla_days
                            ? `${opt.sla_days.min_days}–${opt.sla_days.max_days} ngày`
                            : 'Không nêu SLA'}
                        </td>
                        <td className="py-2.5 px-2 text-right tabular-nums text-(--text-secondary)">
                          {opt.balanced_score !== null ? `${opt.balanced_score}/100` : '—'}
                        </td>
                        <td className="py-2.5 pl-2 text-right tabular-nums text-xs text-(--text-secondary)">
                          {opt.expires_at ? formatDateTime(opt.expires_at) : 'Không giới hạn'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section
            aria-labelledby="fanout-accounts-heading"
            className="modern-card space-y-3 p-4 sm:p-5"
          >
            <h2 id="fanout-accounts-heading" className="flex items-center gap-2 font-semibold">
              <Clock aria-hidden="true" className="h-5 w-5 text-(--text-secondary)" />
              Trạng thái phản hồi từng tài khoản hãng ({output.comparison.results.length})
            </h2>
            {output.comparison.results.length === 0 ? (
              <p className="text-sm text-(--text-secondary)">
                Không có tài khoản vận chuyển nào trong phạm vi được hỏi.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table
                  aria-labelledby="fanout-accounts-heading"
                  className="w-full min-w-max text-sm"
                >
                  <thead className="text-(--text-secondary)">
                    <tr>
                      <th scope="col" className="pb-2 pr-3 text-left">
                        Hãng
                      </th>
                      <th scope="col" className="pb-2 px-2 text-left">
                        Trạng thái
                      </th>
                      <th scope="col" className="pb-2 px-2 text-left">
                        Mã lý do
                      </th>
                      <th scope="col" className="pb-2 pl-2 text-right">
                        Độ trễ
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {output.comparison.results.map((res) => (
                      <tr
                        key={res.carrier_account_id}
                        className="border-t border-(--border-subtle)"
                      >
                        <th scope="row" className="py-2 pr-3 text-left font-semibold">
                          {res.carrier_code}
                        </th>
                        <td className="py-2 px-2">{ACCOUNT_AVAIL_LABELS[res.availability]}</td>
                        <td className="py-2 px-2 font-mono text-xs text-(--text-secondary)">
                          {res.reason_code ?? '—'}
                        </td>
                        <td className="py-2 pl-2 text-right font-mono text-xs tabular-nums text-(--text-secondary)">
                          {res.latency_ms} ms
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
