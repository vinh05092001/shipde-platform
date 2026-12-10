'use client';

import React, { useContext, useEffect, useRef, useState } from 'react';
import type { RecommendationWeights } from '@shipde/contracts';
import { AlertTriangle, CheckCircle2, Lock, RefreshCw, Scale } from 'lucide-react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { ShellPermissions } from '@/components/shell/AppShell';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import {
  loadRecommendationWeights,
  parseWeightInput,
  RecommendationWeightsSaveError,
  saveRecommendationWeights,
  type WeightsSaveFailureKind,
} from './recommendation-weights-api';

/** POST /shipping-options/recommendation-weights needs iam:shop_config (EDIT_PERMISSION). */
export const WEIGHTS_EDIT_PERMISSION = 'iam:shop_config';

const updatedFormat = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
});

function formatUpdatedAt(iso: string | null): string {
  if (!iso) return 'Chưa có phiên bản lưu riêng';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'Chưa rõ thời điểm' : updatedFormat.format(date);
}

interface Preset {
  label: string;
  cost: number;
  speed: number;
  reliability: number;
}

const PRESETS: readonly Preset[] = [
  { label: 'Mặc định (50 / 30 / 20)', cost: 50, speed: 30, reliability: 20 },
  { label: 'Tiết kiệm cước (70 / 20 / 10)', cost: 70, speed: 20, reliability: 10 },
  { label: 'Ưu tiên tốc độ (20 / 65 / 15)', cost: 20, speed: 65, reliability: 15 },
];

interface SaveFeedback {
  tone: 'success' | 'conflict' | 'forbidden' | 'error';
  message: string;
  correlationId: string | null;
}

function WeightsEditor({
  token,
  initial,
  onReload,
  onSessionInvalid,
}: {
  token: string;
  initial: RecommendationWeights;
  onReload: () => void;
  onSessionInvalid: SessionInvalid;
}) {
  const [weights, setWeights] = useState<RecommendationWeights>(initial);
  const [costRaw, setCostRaw] = useState(String(initial.cost_weight));
  const [speedRaw, setSpeedRaw] = useState(String(initial.speed_weight));
  const [reliabilityRaw, setReliabilityRaw] = useState(String(initial.reliability_weight));
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<SaveFeedback | null>(null);
  const savingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  // QA 10/12 N-4: a role without the edit permission reads the weights; outside the shell the API decides.
  const canEdit = useContext(ShellPermissions)?.includes(WEIGHTS_EDIT_PERMISSION) ?? true;
  const locked = saving || !canEdit;

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const cost = parseWeightInput(costRaw);
  const speed = parseWeightInput(speedRaw);
  const reliability = parseWeightInput(reliabilityRaw);
  const allValidInts = cost !== null && speed !== null && reliability !== null;
  const total = allValidInts ? cost + speed + reliability : null;
  const sumValid = total === 100;
  const isDirty =
    cost !== weights.cost_weight ||
    speed !== weights.speed_weight ||
    reliability !== weights.reliability_weight;

  const canSubmit = canEdit && !saving && allValidInts && sumValid && isDirty;

  // BR-SEL-03 preview: while carrier performance sample is absent, cost & speed renormalize.
  const activeCostSpeed = (cost ?? 0) + (speed ?? 0);
  const effectiveCostPct =
    activeCostSpeed > 0 ? Math.round(((cost ?? 0) / activeCostSpeed) * 1000) / 10 : 50;
  const effectiveSpeedPct =
    activeCostSpeed > 0 ? Math.round(((speed ?? 0) / activeCostSpeed) * 1000) / 10 : 50;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      savingRef.current ||
      !canSubmit ||
      cost === null ||
      speed === null ||
      reliability === null
    ) {
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const saved = await saveRecommendationWeights(
        token,
        {
          expected_version: weights.version,
          cost_weight: cost,
          speed_weight: speed,
          reliability_weight: reliability,
        },
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      setWeights(saved.weights);
      setCostRaw(String(saved.weights.cost_weight));
      setSpeedRaw(String(saved.weights.speed_weight));
      setReliabilityRaw(String(saved.weights.reliability_weight));
      setFeedback({
        tone: 'success',
        message: `Đã lưu bộ trọng số phiên bản ${saved.weights.version} (${saved.weights.cost_weight}% cước · ${saved.weights.speed_weight}% tốc độ · ${saved.weights.reliability_weight}% tin cậy).`,
        correlationId: saved.correlationId,
      });
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof RecommendationWeightsSaveError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        void caught.details.then((correlationId) => {
          if (isCurrentSession(session)) onSessionInvalid(session, correlationId);
        });
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof RecommendationWeightsSaveError
          ? caught
          : new RecommendationWeightsSaveError('unavailable', null);
      const toneByKind: Record<
        Exclude<WeightsSaveFailureKind, 'session' | 'stale-session'>,
        SaveFeedback['tone']
      > = {
        conflict: 'conflict',
        forbidden: 'forbidden',
        validation: 'error',
        unavailable: 'error',
      };
      const tone =
        err.kind === 'session' || err.kind === 'stale-session' ? 'error' : toneByKind[err.kind];
      setFeedback({ tone, message: err.message, correlationId: err.correlationId });
      void err.details.then((correlationId) => {
        if (controller.signal.aborted || !isCurrentSession(session)) return;
        setFeedback((now) => (now ? { ...now, correlationId } : now));
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      savingRef.current = false;
      setSaving(false);
    }
  }

  function applyPreset(preset: Preset) {
    if (saving) return;
    setCostRaw(String(preset.cost));
    setSpeedRaw(String(preset.speed));
    setReliabilityRaw(String(preset.reliability));
  }

  function handleReset() {
    if (saving) return;
    setCostRaw(String(weights.cost_weight));
    setSpeedRaw(String(weights.speed_weight));
    setReliabilityRaw(String(weights.reliability_weight));
    setFeedback(null);
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby="weights-status-heading" className="modern-card p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="weights-status-heading" className="font-semibold">
              Bộ trọng số đang áp dụng
            </h2>
            <p className="mt-0.5 text-sm text-(--text-secondary)">
              Dùng để tính điểm gợi ý cân bằng (BALANCED) và giải thích lý do đề xuất hãng.
            </p>
          </div>
          <span
            data-testid="weights-source-badge"
            className={
              weights.source === 'SHOP'
                ? 'inline-flex items-center rounded-full border border-(--status-ok-border) bg-(--status-ok-bg) px-3 py-1 text-xs font-semibold text-(--status-ok-text)'
                : 'inline-flex items-center rounded-full border border-(--status-info-border) bg-(--status-info-bg) px-3 py-1 text-xs font-semibold text-(--status-info-text)'
            }
          >
            {weights.source === 'SHOP' ? 'Cấu hình cửa hàng' : 'Mặc định hệ thống'}
          </span>
        </div>

        <dl className="mt-4 grid gap-3 border-t border-(--border-subtle) pt-4 sm:grid-cols-2 lg:grid-cols-5">
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Phiên bản</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums" data-testid="weights-version">
              Phiên bản {weights.version}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Cước phí</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums">{weights.cost_weight}%</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Tốc độ giao</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums">{weights.speed_weight}%</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Độ tin cậy</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums">
              {weights.reliability_weight}%
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Cập nhật gần nhất</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums">
              {formatUpdatedAt(weights.created_at)}
            </dd>
          </div>
        </dl>
      </section>

      {feedback && (
        <section
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-testid={`weights-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'success'
              ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) p-4 text-sm'
              : feedback.tone === 'conflict' || feedback.tone === 'forbidden'
                ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
                : 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm'
          }
        >
          <div className="flex min-w-0 items-start gap-3">
            {feedback.tone === 'success' ? (
              <CheckCircle2
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-ok-text)"
              />
            ) : feedback.tone === 'forbidden' ? (
              <Lock
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
              />
            ) : (
              <AlertTriangle
                aria-hidden="true"
                className={
                  feedback.tone === 'conflict'
                    ? 'mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)'
                    : 'mt-0.5 h-5 w-5 shrink-0 text-(--status-risk-text)'
                }
              />
            )}
            <div className="space-y-1">
              <p className="font-semibold">{feedback.message}</p>
              <CorrelationId value={feedback.correlationId} />
            </div>
          </div>
          {feedback.tone === 'conflict' && (
            <button type="button" className="btn-secondary shrink-0" onClick={onReload}>
              Tải lại trọng số mới nhất
            </button>
          )}
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <form
          onSubmit={handleSubmit}
          aria-labelledby="weights-form-heading"
          className="modern-card space-y-5 p-4 sm:p-5 lg:col-span-2"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="weights-form-heading" className="font-semibold">
                Điều chỉnh trọng số xếp hạng
              </h2>
              <p className="mt-0.5 text-sm text-(--text-secondary)">
                Nhập số nguyên từ 0 đến 100 cho từng yếu tố; tổng ba yếu tố phải đúng bằng 100%.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {canEdit &&
                PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    disabled={locked}
                    onClick={() => applyPreset(preset)}
                    className="btn-secondary px-2.5 py-1 text-xs"
                  >
                    {preset.label}
                  </button>
                ))}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <label htmlFor="weight-cost" className="block text-sm font-semibold">
                Cước phí (%)
              </label>
              <input
                id="weight-cost"
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                step={1}
                disabled={locked}
                value={costRaw}
                onChange={(event) => setCostRaw(event.target.value)}
                className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm tabular-nums focus:border-(--border-focus) focus:outline-none"
              />
              <p className="text-xs text-(--text-secondary)">
                Ưu tiên tổng cước phải trả thấp hơn (BR-SEL-01).
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="weight-speed" className="block text-sm font-semibold">
                Tốc độ giao (%)
              </label>
              <input
                id="weight-speed"
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                step={1}
                disabled={locked}
                value={speedRaw}
                onChange={(event) => setSpeedRaw(event.target.value)}
                className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm tabular-nums focus:border-(--border-focus) focus:outline-none"
              />
              <p className="text-xs text-(--text-secondary)">
                Ưu tiên thời gian giao dự kiến ngắn hơn.
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="weight-reliability" className="block text-sm font-semibold">
                Độ tin cậy (%)
              </label>
              <input
                id="weight-reliability"
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                step={1}
                disabled={locked}
                value={reliabilityRaw}
                onChange={(event) => setReliabilityRaw(event.target.value)}
                className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm tabular-nums focus:border-(--border-focus) focus:outline-none"
              />
              <p className="text-xs text-(--text-secondary)">
                Áp dụng khi đủ mẫu hiệu suất lịch sử của hãng (BR-SEL-03).
              </p>
            </div>
          </div>

          <div
            data-testid="weights-sum-banner"
            className={
              sumValid
                ? 'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) px-4 py-3 text-sm text-(--status-ok-text)'
                : 'flex flex-wrap items-center justify-between gap-2 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) px-4 py-3 text-sm text-(--status-warn-text)'
            }
          >
            <span className="font-semibold tabular-nums">
              {total === null
                ? 'Vui lòng nhập số nguyên hợp lệ (0–100) cho cả 3 trọng số.'
                : total === 100
                  ? 'Tổng trọng số: 100% (hợp lệ)'
                  : total < 100
                    ? `Tổng trọng số: ${total}% (còn thiếu ${100 - total}%)`
                    : `Tổng trọng số: ${total}% (đang vượt ${total - 100}%)`}
            </span>
            {sumValid && (
              <span className="text-xs tabular-nums">
                Tỷ lệ thực tế hiện hành (chưa có dữ liệu hiệu suất): {effectiveCostPct}% cước /{' '}
                {effectiveSpeedPct}% tốc độ
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--border-subtle) pt-4">
            {canEdit ? (
              <p className="text-xs text-(--text-secondary)">
                {isDirty ? 'Có thay đổi chưa lưu.' : 'Đang khớp với phiên bản hiện hành.'}
              </p>
            ) : (
              <p
                data-testid="weights-read-only"
                className="flex items-center gap-1.5 text-xs text-(--text-secondary)"
              >
                <Lock aria-hidden="true" className="h-3.5 w-3.5" />
                Chỉ xem. Cần quyền cấu hình cửa hàng để đổi trọng số.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn-secondary" disabled={saving} onClick={onReload}>
                <RefreshCw aria-hidden="true" className="mr-1.5 inline h-4 w-4" />
                Tải lại
              </button>
              {canEdit && (
                <>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={saving || !isDirty}
                    onClick={handleReset}
                  >
                    Đặt lại
                  </button>
                  <button
                    type="submit"
                    className="btn-primary"
                    disabled={!canSubmit}
                    aria-busy={saving}
                  >
                    {saving ? 'Đang lưu…' : 'Lưu trọng số'}
                  </button>
                </>
              )}
            </div>
          </div>
        </form>

        <aside aria-labelledby="weights-rules-heading" className="modern-card space-y-3 p-4 sm:p-5">
          <h2 id="weights-rules-heading" className="flex items-center gap-2 font-semibold">
            <Scale aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
            Cách áp dụng trọng số
          </h2>
          <ul className="space-y-2.5 text-sm text-(--text-secondary)">
            <li>
              Mỗi lần lưu tạo một phiên bản mới để các đề xuất sau có thể chỉ rõ đã dùng phiên bản
              trọng số nào (BR-SEL-02).
            </li>
            <li>
              Đặt trọng số bằng 0 để tắt hoàn toàn một yếu tố khỏi công thức tính điểm cân bằng.
            </li>
            <li>
              Khi chưa có đủ dữ liệu hiệu suất giao hàng lịch sử (BR-SEL-03), trọng số độ tin cậy
              được lưu sẵn nhưng tạm thời chuẩn hoá lại giữa cước phí và tốc độ.
            </li>
            <li>
              Trọng số không bao giờ làm một hãng không khả dụng hoặc hết hạn báo giá trở thành hợp
              lệ.
            </li>
          </ul>
        </aside>
      </div>
    </div>
  );
}

export function RecommendationWeightsPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [attempt, setAttempt] = useState(0);
  const { loading, data, failure } = useSessionRequest(
    token,
    attempt,
    loadRecommendationWeights,
    onSessionInvalid
  );

  if (loading) return <LoadingPanel label="Đang tải trọng số gợi ý hãng…" />;
  if (data) {
    return (
      <WeightsEditor
        key={`${attempt}-${data.weights.version}-${data.weights.cost_weight}-${data.weights.speed_weight}-${data.weights.reliability_weight}`}
        token={token}
        initial={data.weights}
        onReload={() => setAttempt((current) => current + 1)}
        onSessionInvalid={onSessionInvalid}
      />
    );
  }
  if (!failure) return null;
  if (failure.error.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Vai trò của bạn chưa được cấp quyền xem trọng số gợi ý hãng."
        correlationId={failure.correlationId}
        links={[{ href: '/', label: 'Về bảng điều khiển' }]}
      />
    );
  }
  return (
    <ErrorPanel
      title="Chưa tải được trọng số gợi ý hãng"
      error={{
        message: 'Hãy thử tải lại bộ trọng số của cửa hàng.',
        correlationId: failure.correlationId,
      }}
      onRetry={() => setAttempt((current) => current + 1)}
    />
  );
}
