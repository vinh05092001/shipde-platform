'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, CheckCircle2, Plus, RefreshCw, XCircle } from 'lucide-react';
import { CorrelationId, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  createRateTestExample,
  type ExampleConflictCode,
  INCOMPLETE_REASON_LABELS,
  listRateTestExamples,
  RATE_EXAMPLE_ZONE_LABELS,
  RATE_EXAMPLE_ZONES,
  type RateExampleZone,
  type RateTestExampleCollection,
  type RateTestExampleDraft,
  validateRateTestExampleDraft,
} from './rate-test-examples-api';

const BUTTON = 'inline-flex h-10 items-center gap-2 rounded-md px-4';

const CONFLICT_TEXT: Record<ExampleConflictCode, string> = {
  INVALID_STATE_TRANSITION:
    'Chỉ có thể thêm ví dụ kiểm thử vào phiên bản biểu giá ở trạng thái nháp (DRAFT).',
  DUPLICATE_EXAMPLE_NAME: 'Tên ví dụ kiểm thử đã được dùng trong phiên bản biểu giá này.',
  EXAMPLE_LIMIT_REACHED: 'Phiên bản biểu giá đã đạt tối đa 50 ví dụ kiểm thử.',
  CONFLICT: 'Biểu giá đang được xử lý đồng thời. Vui lòng thử lại.',
};

type ListState =
  | { status: 'loading' }
  | { status: 'invalid_version' }
  | { status: 'not_found'; correlationId: string | null }
  | { status: 'forbidden'; correlationId: string | null }
  | { status: 'unavailable'; correlationId: string | null }
  | { status: 'ready'; data: RateTestExampleCollection; correlationId: string | null };

function emptyDraft(): RateTestExampleDraft {
  return {
    name: '',
    zone: 'INTRA_PROVINCE',
    actual_weight_g: '',
    length_cm: '',
    width_cm: '',
    height_cm: '',
    expectIncomplete: false,
    expected_total_vnd: '',
  };
}

function RateTestExamplesContent({
  token,
  versionId,
  onSessionInvalid,
}: {
  token: string;
  versionId: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [reloadKey, setReloadKey] = useState(0);
  const [listState, setListState] = useState<ListState>({ status: 'loading' });
  const [draft, setDraft] = useState<RateTestExampleDraft>(emptyDraft);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [actionAlert, setActionAlert] = useState<{
    kind: 'ok' | 'error';
    message: string;
    correlationId: string | null;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const session = beginLedgerSession(token);

    listRateTestExamples(token, versionId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !isCurrentSession(session)) return;
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden') {
          setListState({ status: 'forbidden', correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'not_found') {
          setListState({ status: 'not_found', correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'invalid_version') {
          setListState({ status: 'invalid_version' });
          return;
        }
        if (res.kind === 'ok') {
          setListState({ status: 'ready', data: res.data, correlationId: res.correlationId });
          return;
        }
        setListState({ status: 'unavailable', correlationId: res.correlationId });
      })
      .catch(() => {
        if (!controller.signal.aborted && isCurrentSession(session)) {
          setListState({ status: 'unavailable', correlationId: null });
        }
      });

    return () => controller.abort();
  }, [token, versionId, reloadKey, onSessionInvalid]);

  const handleRefresh = () => {
    setListState({ status: 'loading' });
    setReloadKey((k) => k + 1);
  };

  const handleAdd = (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const check = validateRateTestExampleDraft(draft);
    if (!check.ok) {
      setValidationErrors(check.errors);
      setActionAlert(null);
      return;
    }

    setValidationErrors([]);
    setActionAlert(null);
    setSubmitting(true);
    const session = beginLedgerSession(token);

    createRateTestExample(token, versionId, check.payload)
      .then((res) => {
        if (!isCurrentSession(session)) return;
        setSubmitting(false);
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden') {
          setActionAlert({
            kind: 'error',
            message:
              'Vai trò của bạn cần quyền reconciliation:author_rate_policy để thêm ví dụ kiểm thử.',
            correlationId: res.correlationId,
          });
          return;
        }
        if (res.kind === 'not_found') {
          setListState({ status: 'not_found', correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'conflict') {
          setActionAlert({
            kind: 'error',
            message: CONFLICT_TEXT[res.code],
            correlationId: res.correlationId,
          });
          return;
        }
        if (res.kind === 'validation') {
          setActionAlert({
            kind: 'error',
            message:
              'Máy chủ từ chối dữ liệu ví dụ kiểm thử. Hãy kiểm tra lại cân nặng, kích thước và kỳ vọng.',
            correlationId: res.correlationId,
          });
          return;
        }
        if (res.kind === 'ok') {
          setDraft(emptyDraft());
          setActionAlert({
            kind: 'ok',
            message: res.item.passed
              ? `Đã thêm ví dụ "${res.item.example.name}" — kết quả KHỚP kỳ vọng.`
              : `Đã thêm ví dụ "${res.item.example.name}" — kết quả CHƯA KHỚP kỳ vọng (sẽ chặn phê duyệt cho đến khi chỉnh sửa biểu giá).`,
            correlationId: res.correlationId,
          });
          setListState({ status: 'loading' });
          setReloadKey((k) => k + 1);
          return;
        }
        setActionAlert({
          kind: 'error',
          message: 'Máy chủ chưa trả lời hợp lệ khi thêm ví dụ kiểm thử. Vui lòng thử lại.',
          correlationId: res.correlationId,
        });
      })
      .catch(() => {
        if (!isCurrentSession(session)) return;
        setSubmitting(false);
        setActionAlert({
          kind: 'error',
          message: 'Không kết nối được tới máy chủ khi thêm ví dụ kiểm thử.',
          correlationId: null,
        });
      });
  };

  if (listState.status === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Vai trò của bạn cần quyền reconciliation:view_contract_rates để xem bộ ví dụ kiểm thử của biểu giá."
        correlationId={listState.correlationId}
        links={[{ href: '/reconciliation/rates/versions', label: 'Về quản lý phiên bản biểu giá' }]}
      />
    );
  }

  if (listState.status === 'invalid_version') {
    return (
      <section
        role="alert"
        data-testid="rate-examples-invalid-id"
        className="modern-card space-y-2 p-5"
      >
        <h2 className="font-semibold">Mã phiên bản biểu giá không hợp lệ</h2>
        <p className="text-sm text-(--text-secondary)">
          Đường dẫn cần chứa mã UUID hợp lệ của một phiên bản biểu giá.
        </p>
      </section>
    );
  }

  if (listState.status === 'not_found') {
    return (
      <section
        role="alert"
        data-testid="rate-examples-not-found"
        className="modern-card space-y-2 p-5"
      >
        <h2 className="font-semibold">Không tìm thấy phiên bản biểu giá</h2>
        <p className="text-sm text-(--text-secondary)">
          Phiên bản biểu giá không tồn tại hoặc nằm ngoài phạm vi tài khoản hãng bạn được cấp quyền.
        </p>
        <CorrelationId value={listState.correlationId} />
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-(--text-secondary)">
          Phiên bản biểu giá: <code className="font-mono text-xs">{versionId}</code>
        </p>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`/reconciliation/rates/versions?id=${encodeURIComponent(versionId)}`}
            className={`btn-secondary ${BUTTON}`}
          >
            Mở tab phê duyệt
          </Link>
          <button
            type="button"
            data-testid="rate-examples-refresh"
            className={`btn-secondary ${BUTTON}`}
            disabled={listState.status === 'loading'}
            onClick={handleRefresh}
          >
            <RefreshCw aria-hidden="true" className="h-4 w-4" />
            Chạy lại toàn bộ ví dụ
          </button>
        </div>
      </div>

      {listState.status === 'loading' && (
        <section
          role="status"
          data-testid="rate-examples-loading"
          className="modern-card space-y-2 p-5"
        >
          <span className="sr-only">Đang tải và chạy lại bộ ví dụ kiểm thử…</span>
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              aria-hidden="true"
              className="h-9 animate-pulse rounded bg-(--bg-subtle)"
            />
          ))}
        </section>
      )}

      {listState.status === 'unavailable' && (
        <section
          role="alert"
          data-testid="rate-examples-error"
          className="modern-card space-y-2 p-5"
        >
          <p className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden="true" className="h-4 w-4 text-(--status-risk-text)" />
            Không tải được bộ ví dụ kiểm thử
          </p>
          <p className="text-sm text-(--text-secondary)">
            Máy chủ chưa trả lời hợp lệ. Không có dữ liệu nào bị thay đổi.
          </p>
          <CorrelationId value={listState.correlationId} />
          <button type="button" className={`btn-secondary ${BUTTON}`} onClick={handleRefresh}>
            Thử lại
          </button>
        </section>
      )}

      {listState.status === 'ready' && (
        <section
          aria-label="Kết quả chạy bộ ví dụ kiểm thử"
          data-testid="rate-examples-list"
          className="modern-card space-y-4 p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Bộ ví dụ kiểm thử đã lưu (cổng phê duyệt D12)</h2>
            <dl
              data-testid="rate-examples-summary"
              className="flex flex-wrap gap-4 text-sm tabular-nums"
            >
              <div className="flex items-center gap-1.5">
                <dt className="text-(--text-secondary)">Tổng:</dt>
                <dd className="font-semibold">{listState.data.summary.total}</dd>
              </div>
              <div className="flex items-center gap-1.5">
                <dt className="text-(--text-secondary)">Đạt:</dt>
                <dd className="font-semibold text-(--status-ok-text)">
                  {listState.data.summary.passed}
                </dd>
              </div>
              <div className="flex items-center gap-1.5">
                <dt className="text-(--text-secondary)">Không khớp:</dt>
                <dd className="font-semibold text-(--status-risk-text)">
                  {listState.data.summary.failed}
                </dd>
              </div>
            </dl>
          </div>

          {listState.data.items.length === 0 ? (
            <p data-testid="rate-examples-empty" className="text-sm text-(--text-secondary)">
              Phiên bản biểu giá này chưa có ví dụ kiểm thử nào. Bạn có thể thêm ví dụ mẫu (như
              GX-03, GX-04) bên dưới khi phiên bản đang ở trạng thái DRAFT.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">
                  Danh sách ví dụ kiểm thử và kết quả tính lại theo điều khoản hiện tại
                </caption>
                <thead className="text-xs text-(--text-secondary)">
                  <tr>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Tên ví dụ
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Vùng &amp; gói hàng
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Kỳ vọng
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Kết quả tính thực tế
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      Trạng thái
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {listState.data.items.map((run) => {
                    const ex = run.example;
                    const calc = run.calculation;
                    const boxText = ex.dimensions_cm
                      ? `${ex.dimensions_cm.length}×${ex.dimensions_cm.width}×${ex.dimensions_cm.height} cm`
                      : 'Không hộp';
                    return (
                      <tr
                        key={ex.id}
                        data-testid={`rate-example-row-${ex.id}`}
                        className="border-t border-(--border-subtle)"
                      >
                        <td className="px-3 py-2 font-medium">{ex.name}</td>
                        <td className="px-3 py-2 text-xs">
                          <div>{RATE_EXAMPLE_ZONE_LABELS[ex.zone]}</div>
                          <div className="text-(--text-secondary) tabular-nums">
                            {ex.actual_weight_g} g · {boxText} (tính cước: {calc.rounded_g} g)
                          </div>
                        </td>
                        <td className="px-3 py-2 tabular-nums">
                          {ex.expected_total_vnd === null
                            ? 'Thiếu dữ liệu (DATA_INCOMPLETE)'
                            : formatVnd(ex.expected_total_vnd)}
                        </td>
                        <td className="px-3 py-2 tabular-nums">
                          {calc.outcome === 'CALCULATED' && calc.total_vnd !== null
                            ? formatVnd(calc.total_vnd)
                            : `Thiếu dữ liệu (${
                                (
                                  calc.incomplete_reason &&
                                    INCOMPLETE_REASON_LABELS[calc.incomplete_reason]
                                ) ||
                                calc.incomplete_reason ||
                                'DATA_INCOMPLETE'
                              })`}
                        </td>
                        <td className="px-3 py-2">
                          {run.passed ? (
                            <span className="inline-flex items-center gap-1 font-medium text-(--status-ok-text)">
                              <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
                              Khớp
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-medium text-(--status-risk-text)">
                              <XCircle aria-hidden="true" className="h-4 w-4" />
                              Không khớp
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <CorrelationId value={listState.correlationId} />
        </section>
      )}

      <section aria-label="Thêm ví dụ kiểm thử mới" className="modern-card space-y-4 p-5">
        <header className="space-y-1">
          <h2 className="text-lg font-semibold">Thêm ví dụ kiểm thử vào bản nháp (DRAFT)</h2>
          <p className="text-sm text-(--text-secondary)">
            Mọi ví dụ đã lưu sẽ được hệ thống tự động chạy lại khi phê duyệt biểu giá (tối đa 50 ví
            dụ / phiên bản).
          </p>
        </header>

        {actionAlert && (
          <div
            role={actionAlert.kind === 'ok' ? 'status' : 'alert'}
            data-testid="rate-example-action-alert"
            className="space-y-1 rounded-md border border-(--border-subtle) p-3 text-sm"
          >
            <p className="font-medium">{actionAlert.message}</p>
            <CorrelationId value={actionAlert.correlationId} />
          </div>
        )}

        <form onSubmit={handleAdd} aria-label="Biểu mẫu thêm ví dụ kiểm thử" className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-1">
              <label htmlFor="ex-name" className="block text-xs font-medium">
                Tên ví dụ (duy nhất trong phiên bản)
              </label>
              <input
                id="ex-name"
                type="text"
                value={draft.name}
                onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                placeholder="GX-03 Nội tỉnh 3.2kg"
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="ex-zone" className="block text-xs font-medium">
                Vùng tuyến
              </label>
              <select
                id="ex-zone"
                value={draft.zone}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, zone: e.target.value as RateExampleZone }))
                }
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              >
                {RATE_EXAMPLE_ZONES.map((z) => (
                  <option key={z} value={z}>
                    {RATE_EXAMPLE_ZONE_LABELS[z]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label htmlFor="ex-weight" className="block text-xs font-medium">
                Cân nặng thực tế (g)
              </label>
              <input
                id="ex-weight"
                type="text"
                inputMode="numeric"
                value={draft.actual_weight_g}
                onChange={(e) => setDraft((prev) => ({ ...prev, actual_weight_g: e.target.value }))}
                placeholder="3200"
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="ex-length" className="block text-xs font-medium">
                Dài (cm, tùy chọn)
              </label>
              <input
                id="ex-length"
                type="text"
                inputMode="numeric"
                value={draft.length_cm}
                onChange={(e) => setDraft((prev) => ({ ...prev, length_cm: e.target.value }))}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="ex-width" className="block text-xs font-medium">
                Rộng (cm, tùy chọn)
              </label>
              <input
                id="ex-width"
                type="text"
                inputMode="numeric"
                value={draft.width_cm}
                onChange={(e) => setDraft((prev) => ({ ...prev, width_cm: e.target.value }))}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="ex-height" className="block text-xs font-medium">
                Cao (cm, tùy chọn)
              </label>
              <input
                id="ex-height"
                type="text"
                inputMode="numeric"
                value={draft.height_cm}
                onChange={(e) => setDraft((prev) => ({ ...prev, height_cm: e.target.value }))}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="grid items-end gap-3 md:grid-cols-2">
            <label className="inline-flex items-center gap-2 pb-2 text-sm font-medium">
              <input
                type="checkbox"
                checked={draft.expectIncomplete}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, expectIncomplete: e.target.checked }))
                }
              />
              Kỳ vọng không tính được giá (DATA_INCOMPLETE, ví dụ GX-04)
            </label>

            {!draft.expectIncomplete && (
              <div className="space-y-1">
                <label htmlFor="ex-expected-total" className="block text-xs font-medium">
                  Tổng cước kỳ vọng (VND nguyên)
                </label>
                <input
                  id="ex-expected-total"
                  type="text"
                  inputMode="numeric"
                  value={draft.expected_total_vnd}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, expected_total_vnd: e.target.value }))
                  }
                  placeholder="31860"
                  className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm tabular-nums"
                />
              </div>
            )}
          </div>

          {validationErrors.length > 0 && (
            <div
              role="alert"
              data-testid="rate-example-validation-errors"
              className="space-y-1 rounded-md border border-(--status-risk-text) p-3 text-sm text-(--status-risk-text)"
            >
              <p className="font-semibold">Vui lòng kiểm tra lại ví dụ kiểm thử:</p>
              <ul className="list-disc space-y-0.5 pl-5">
                {validationErrors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          <button
            type="submit"
            data-testid="rate-example-submit"
            className={`btn-primary ${BUTTON}`}
            disabled={submitting}
          >
            <Plus aria-hidden="true" className="h-4 w-4" />
            {submitting ? 'Đang lưu ví dụ…' : 'Lưu ví dụ kiểm thử'}
          </button>
        </form>
      </section>
    </div>
  );
}

export function RateTestExamplesPanel({ versionId }: { versionId: string }) {
  return (
    <SessionScreen
      title="Ví dụ kiểm thử biểu giá hợp đồng"
      intro="Quản lý các gói hàng mẫu (golden examples) để đối chiếu kết quả tính cước tự động trước khi phê duyệt."
    >
      {(token, onSessionInvalid) => (
        <RateTestExamplesContent
          key={`${token}:${versionId}`}
          token={token}
          versionId={versionId}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
