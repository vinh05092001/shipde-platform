'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import type { RecommendationWeights } from '@shipde/contracts';
import { AlertTriangle, Award, RefreshCw, Scale } from 'lucide-react';
import { CorrelationId, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  buildQuoteComparisonRequest,
  compareLiveQuotes,
  type QuoteComparisonDraft,
  QuoteComparisonError,
} from '@/features/quote-comparison/quote-comparison-api';
import {
  buildRecommendationBreakdown,
  computeEffectiveWeights,
  fetchShopRecommendationWeights,
  type RecommendationBreakdownSummary,
} from './recommendation-breakdown-api';

const BUTTON = 'inline-flex h-10 items-center gap-2 rounded-md px-4';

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

type DraftField =
  | 'originProvince'
  | 'originDistrict'
  | 'originWard'
  | 'destProvince'
  | 'destDistrict'
  | 'destWard'
  | 'weightGram'
  | 'declaredValueVnd'
  | 'codVnd';

const FIELD_IDS: Record<DraftField, string> = {
  originProvince: 'rb-orig-prov',
  originDistrict: 'rb-orig-dist',
  originWard: 'rb-orig-ward',
  destProvince: 'rb-dest-prov',
  destDistrict: 'rb-dest-dist',
  destWard: 'rb-dest-ward',
  weightGram: 'rb-weight',
  declaredValueVnd: 'rb-declared',
  codVnd: 'rb-cod',
};
const ERROR_ID = 'rb-form-error';
const isNonNegInt = (v: string) => /^\d+$/.test(v.trim()) && Number.isSafeInteger(Number(v.trim()));
const isPosInt = (v: string) => isNonNegInt(v) && Number(v.trim()) >= 1;

/** The fields behind the first rejection of `buildQuoteComparisonRequest`, in the same order. */
function rejectedFields(draft: QuoteComparisonDraft): DraftField[] {
  const empty = (keys: DraftField[]) => keys.filter((key) => !draft[key].trim());
  const origin = empty(['originProvince', 'originDistrict', 'originWard']);
  if (origin.length) return origin;
  const dest = empty(['destProvince', 'destDistrict', 'destWard']);
  if (dest.length) return dest;
  if (!isPosInt(draft.weightGram)) return ['weightGram'];
  if (!isNonNegInt(draft.declaredValueVnd)) return ['declaredValueVnd'];
  if (!isNonNegInt(draft.codVnd)) return ['codVnd'];
  return [];
}

type WeightsLoadState =
  | { status: 'loading' }
  | { status: 'forbidden'; correlationId: string | null }
  | { status: 'unavailable'; correlationId: string | null }
  | { status: 'ready'; weights: RecommendationWeights; correlationId: string | null };

function RecommendationBreakdownContent({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [reloadKey, setReloadKey] = useState(0);
  const [weightsState, setWeightsState] = useState<WeightsLoadState>({ status: 'loading' });
  const [draft, setDraft] = useState<QuoteComparisonDraft>(INITIAL_DRAFT);
  const [submitting, setSubmitting] = useState(false);
  const [errorBanner, setErrorBanner] = useState<{
    message: string;
    correlationId: string | null;
  } | null>(null);
  const [invalid, setInvalid] = useState<DraftField[]>([]);
  const [breakdown, setBreakdown] = useState<{
    summary: RecommendationBreakdownSummary;
    correlationId: string | null;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const session = beginLedgerSession(token);

    fetchShopRecommendationWeights(token, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !isCurrentSession(session)) return;
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden') {
          setWeightsState({ status: 'forbidden', correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'ok') {
          setWeightsState({
            status: 'ready',
            weights: res.weights,
            correlationId: res.correlationId,
          });
          return;
        }
        setWeightsState({ status: 'unavailable', correlationId: res.correlationId });
      })
      .catch(() => {
        if (!controller.signal.aborted && isCurrentSession(session)) {
          setWeightsState({ status: 'unavailable', correlationId: null });
        }
      });

    return () => controller.abort();
  }, [token, reloadKey, onSessionInvalid]);

  const handleReloadWeights = () => {
    setWeightsState({ status: 'loading' });
    setReloadKey((k) => k + 1);
  };

  const handleCompare = (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting || weightsState.status !== 'ready') return;

    const built = buildQuoteComparisonRequest(draft);
    if (!built.ok) {
      const fields = rejectedFields(draft);
      setErrorBanner({ message: built.error, correlationId: null });
      setInvalid(fields);
      if (fields.length) document.getElementById(FIELD_IDS[fields[0]])?.focus();
      return;
    }

    setErrorBanner(null);
    setInvalid([]);
    setSubmitting(true);
    const controller = new AbortController();
    const session = beginLedgerSession(token);
    const activeWeights = weightsState.weights;

    compareLiveQuotes(token, built.input, controller.signal)
      .then((res) => {
        if (!isCurrentSession(session)) return;
        setSubmitting(false);
        const summary = buildRecommendationBreakdown(res.comparison.options, activeWeights);
        setBreakdown({ summary, correlationId: res.correlationId });
      })
      .catch((error: unknown) => {
        if (!isCurrentSession(session)) return;
        setSubmitting(false);
        if (error instanceof QuoteComparisonError) {
          if (error.kind === 'session' || error.kind === 'stale-session') {
            onSessionInvalid(session, error.correlationId);
            return;
          }
          if (error.kind === 'forbidden') {
            setWeightsState({ status: 'forbidden', correlationId: error.correlationId });
            return;
          }
          setErrorBanner({
            message:
              error.kind === 'validation'
                ? 'Thông tin tuyến hoặc kiện hàng chưa hợp lệ.'
                : 'Không lấy được báo giá so sánh từ máy chủ. Vui lòng thử lại.',
            correlationId: error.correlationId,
          });
          return;
        }
        setErrorBanner({
          message: 'Không kết nối được tới máy chủ so sánh báo giá.',
          correlationId: null,
        });
      });
  };

  if (weightsState.status === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Vai trò của bạn cần quyền shipment:quote_carrier trong phiên làm việc của cửa hàng để xem giải thích điểm đề xuất."
        correlationId={weightsState.correlationId}
        links={[{ href: '/settings/recommendation-weights', label: 'Về cấu hình trọng số' }]}
      />
    );
  }

  if (weightsState.status === 'loading') {
    return (
      <section
        role="status"
        data-testid="rec-breakdown-loading"
        className="modern-card space-y-2 p-5"
      >
        <span className="sr-only">Đang tải hồ sơ trọng số đề xuất của cửa hàng…</span>
        {[0, 1, 2].map((i) => (
          <div key={i} aria-hidden="true" className="h-9 animate-pulse rounded bg-(--bg-subtle)" />
        ))}
      </section>
    );
  }

  if (weightsState.status === 'unavailable') {
    return (
      <section
        role="alert"
        data-testid="rec-breakdown-weights-error"
        className="modern-card space-y-2 p-5"
      >
        <p className="flex items-center gap-2 font-semibold">
          <AlertTriangle aria-hidden="true" className="h-4 w-4 text-(--status-risk-text)" />
          Không tải được hồ sơ trọng số đề xuất
        </p>
        <CorrelationId value={weightsState.correlationId} />
        <button type="button" className={`btn-secondary ${BUTTON}`} onClick={handleReloadWeights}>
          <RefreshCw aria-hidden="true" className="h-4 w-4" />
          Thử lại
        </button>
      </section>
    );
  }

  const effective = computeEffectiveWeights(weightsState.weights);
  const edit = (key: DraftField, value: string) => {
    setDraft((p) => ({ ...p, [key]: value }));
    setInvalid((keys) => keys.filter((k) => k !== key));
  };
  const markProps = (key: DraftField) =>
    invalid.includes(key) ? ({ 'aria-invalid': true, 'aria-describedby': ERROR_ID } as const) : {};

  return (
    <div className="space-y-6">
      <section
        data-testid="rec-weights-profile-card"
        aria-label="Hồ sơ trọng số đề xuất đang áp dụng"
        className="modern-card space-y-3 p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Scale aria-hidden="true" className="h-5 w-5" />
            Trọng số đang áp dụng:{' '}
            {weightsState.weights.source === 'SHOP'
              ? `Hồ sơ cửa hàng (v${weightsState.weights.version})`
              : 'Mặc định hệ thống (v0)'}
          </h2>
          <Link href="/settings/recommendation-weights" className={`btn-secondary ${BUTTON}`}>
            Chỉnh sửa trọng số
          </Link>
        </div>

        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-(--text-secondary)">Cấu hình Giá / Tốc độ / Tin cậy</dt>
            <dd className="font-semibold tabular-nums">
              {effective.costWeight}% / {effective.speedWeight}% / {effective.reliabilityWeight}%
            </dd>
          </div>
          <div>
            <dt className="text-xs text-(--text-secondary)">
              Tỷ lệ chuẩn hóa hiệu lực (BR-SEL-03)
            </dt>
            <dd className="font-semibold tabular-nums">
              Giá {effective.effectiveCostPct}% · Tốc độ {effective.effectiveSpeedPct}%
            </dd>
          </div>
          <div>
            <dt className="text-xs text-(--text-secondary)">Độ tin cậy lịch sử</dt>
            <dd className="text-(--text-secondary)">
              Chưa áp dụng (chưa có nguồn dữ liệu hiệu suất đủ mẫu)
            </dd>
          </div>
        </dl>
        <CorrelationId value={weightsState.correlationId} />
      </section>

      <section
        aria-label="Nhập tuyến và kiện hàng để giải thích điểm"
        className="modern-card space-y-4 p-5"
      >
        <h2 className="text-lg font-semibold">So sánh &amp; giải thích lý do xếp hạng</h2>
        <form onSubmit={handleCompare} className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3">
            <div className="space-y-1">
              <label htmlFor="rb-orig-prov" className="block text-xs font-medium">
                Tỉnh lấy hàng
              </label>
              <input
                id="rb-orig-prov"
                type="text"
                value={draft.originProvince}
                onChange={(e) => edit('originProvince', e.target.value)}
                {...markProps('originProvince')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rb-orig-dist" className="block text-xs font-medium">
                Quận/Huyện lấy hàng
              </label>
              <input
                id="rb-orig-dist"
                type="text"
                value={draft.originDistrict}
                onChange={(e) => edit('originDistrict', e.target.value)}
                {...markProps('originDistrict')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rb-orig-ward" className="block text-xs font-medium">
                Phường/Xã lấy hàng
              </label>
              <input
                id="rb-orig-ward"
                type="text"
                value={draft.originWard}
                onChange={(e) => edit('originWard', e.target.value)}
                {...markProps('originWard')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rb-dest-prov" className="block text-xs font-medium">
                Tỉnh giao hàng
              </label>
              <input
                id="rb-dest-prov"
                type="text"
                value={draft.destProvince}
                onChange={(e) => edit('destProvince', e.target.value)}
                {...markProps('destProvince')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rb-dest-dist" className="block text-xs font-medium">
                Quận/Huyện giao hàng
              </label>
              <input
                id="rb-dest-dist"
                type="text"
                value={draft.destDistrict}
                onChange={(e) => edit('destDistrict', e.target.value)}
                {...markProps('destDistrict')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rb-dest-ward" className="block text-xs font-medium">
                Phường/Xã giao hàng
              </label>
              <input
                id="rb-dest-ward"
                type="text"
                value={draft.destWard}
                onChange={(e) => edit('destWard', e.target.value)}
                {...markProps('destWard')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <label htmlFor="rb-weight" className="block text-xs font-medium">
                Khối lượng (g)
              </label>
              <input
                id="rb-weight"
                type="text"
                inputMode="numeric"
                value={draft.weightGram}
                onChange={(e) => edit('weightGram', e.target.value)}
                {...markProps('weightGram')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rb-declared" className="block text-xs font-medium">
                Giá trị khai giá (VND)
              </label>
              <input
                id="rb-declared"
                type="text"
                inputMode="numeric"
                value={draft.declaredValueVnd}
                onChange={(e) => edit('declaredValueVnd', e.target.value)}
                {...markProps('declaredValueVnd')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="rb-cod" className="block text-xs font-medium">
                Tiền thu hộ COD (VND)
              </label>
              <input
                id="rb-cod"
                type="text"
                inputMode="numeric"
                value={draft.codVnd}
                onChange={(e) => edit('codVnd', e.target.value)}
                {...markProps('codVnd')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>
          </div>

          {errorBanner && (
            <div
              id={ERROR_ID}
              role="alert"
              data-testid="rec-breakdown-error"
              className="space-y-1 text-sm text-(--status-risk-text)"
            >
              <p className="font-semibold">{errorBanner.message}</p>
              <CorrelationId value={errorBanner.correlationId} />
            </div>
          )}

          <button
            type="submit"
            data-testid="rec-breakdown-submit"
            className={`btn-primary ${BUTTON}`}
            disabled={submitting}
          >
            {submitting ? 'Đang tính điểm đề xuất…' : 'Tính & giải thích điểm xếp hạng'}
          </button>
        </form>
      </section>

      {breakdown && (
        <section
          data-testid="rec-breakdown-results"
          aria-label="Bảng phân rã điểm đề xuất theo trọng số cửa hàng"
          className="modern-card space-y-4 p-5"
        >
          <h2 className="text-lg font-semibold">
            Phân rã điểm &amp; lý do đề xuất ({breakdown.summary.rows.length} tuyến khả dụng)
          </h2>

          {breakdown.summary.rows.length === 0 ? (
            <p className="text-sm text-(--text-secondary)">
              Không có tuyến vận chuyển khả dụng để chấm điểm.
            </p>
          ) : (
            <div
              role="region"
              aria-label="Chi tiết điểm đề xuất theo tuyến"
              tabIndex={0}
              className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
            >
              <table className="w-full min-w-2xl text-left text-sm">
                <caption className="sr-only">
                  Phân rã điểm giá, điểm tốc độ, điểm tổng hợp và lý do đề xuất cho từng tuyến
                </caption>
                <thead className="text-xs text-(--text-secondary)">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Hãng &amp; dịch vụ
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Tổng cước / SLA
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Điểm giá / Tốc độ
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Điểm đề xuất
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Lý do giải thích (BR-SEL-02)
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {breakdown.summary.rows.map((row) => (
                    <tr
                      key={`${row.option.carrier_account_id}:${row.option.service_code}`}
                      data-testid={`rec-row-${row.option.service_code}`}
                      className="border-t border-(--border-subtle) align-top"
                    >
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1.5 font-semibold">
                          {row.isTopWeighted && (
                            <Award aria-hidden="true" className="h-4 w-4 text-(--status-ok-text)" />
                          )}
                          <span>{row.option.carrier_code}</span> ·{' '}
                          <code className="font-mono text-xs">{row.option.service_code}</code>
                        </div>
                      </td>
                      <td className="px-3 py-2 tabular-nums">
                        <div>{formatVnd(row.option.total_fee_vnd)}</div>
                        <div className="text-xs text-(--text-secondary)">
                          {row.option.sla_days
                            ? `${row.option.sla_days.min_days}–${row.option.sla_days.max_days} ngày`
                            : 'Không công bố SLA'}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-xs tabular-nums">
                        <div>Giá: {row.priceScore}/100</div>
                        <div>
                          Tốc độ:{' '}
                          {row.speedScore !== null ? `${row.speedScore}/100` : 'Không áp dụng'}
                        </div>
                      </td>
                      <td className="px-3 py-2 font-semibold tabular-nums">
                        {row.weightedScore !== null ? `${row.weightedScore}/100` : '—'}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        <ul className="list-disc space-y-0.5 pl-4">
                          {row.reasons.map((r) => (
                            <li key={r}>{r}</li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <CorrelationId value={breakdown.correlationId} />
        </section>
      )}
    </div>
  );
}

export function RecommendationBreakdownPanel() {
  return (
    <SessionScreen
      title="Giải thích điểm đề xuất hãng vận chuyển"
      intro="Hiển thị minh bạch công thức điểm cân bằng theo trọng số của cửa hàng, tỷ lệ chuẩn hóa BR-SEL-03 và lý do xếp hạng từng tuyến."
    >
      {(token, onSessionInvalid) => (
        <RecommendationBreakdownContent
          key={token}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
