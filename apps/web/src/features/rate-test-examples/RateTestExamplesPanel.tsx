'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  ListChecks,
  LockKeyhole,
  Plus,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { CorrelationId } from '@/components/notifications/StatePanels';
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
  INVALID_STATE_TRANSITION: 'Chỉ có thể thêm ví dụ kiểm thử vào bản nháp.',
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
            message: 'Bạn chưa có quyền thêm ví dụ kiểm thử vào biểu giá.',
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
      <div role="alert" data-testid="state-forbidden">
        <SectionCard>
          <EmptyState
            icon={LockKeyhole}
            title="Bạn không có quyền xem nội dung này (403)"
            description="Bạn chưa có quyền xem bộ ví dụ kiểm thử của biểu giá."
            action={
              <Link href="/reconciliation/rates/versions" className="btn-secondary">
                Về quản lý phiên bản biểu giá
              </Link>
            }
          />
          <CorrelationId disclosure value={listState.correlationId} />
        </SectionCard>
      </div>
    );
  }

  if (listState.status === 'invalid_version') {
    return (
      <section
        role="alert"
        data-testid="rate-examples-invalid-id"
        className="modern-card space-y-2 p-5"
      >
        <EmptyState
          icon={AlertTriangle}
          title="Mã phiên bản biểu giá không hợp lệ"
          description="Đường dẫn cần chứa mã UUID hợp lệ của một phiên bản biểu giá."
        />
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
        <EmptyState
          icon={AlertTriangle}
          title="Không tìm thấy phiên bản biểu giá"
          description="Phiên bản biểu giá không tồn tại hoặc nằm ngoài phạm vi tài khoản hãng bạn được cấp quyền."
        />
        <CorrelationId disclosure value={listState.correlationId} />
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap justify-end gap-2">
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
          <EmptyState
            icon={AlertTriangle}
            title="Không tải được bộ ví dụ kiểm thử"
            description="Máy chủ chưa trả lời hợp lệ. Không có dữ liệu nào bị thay đổi."
            action={
              <button type="button" className={`btn-secondary ${BUTTON}`} onClick={handleRefresh}>
                Thử lại
              </button>
            }
          />
          <CorrelationId disclosure value={listState.correlationId} />
        </section>
      )}

      {listState.status === 'ready' && (
        <section
          aria-label="Kết quả chạy bộ ví dụ kiểm thử"
          className="space-y-4"
          data-testid="rate-examples-list"
        >
          <div data-testid="rate-examples-summary" className="grid gap-3 sm:grid-cols-3">
            <StatCard
              label="Tổng"
              value={listState.data.summary.total}
              tone={listState.data.summary.total ? 'info' : 'neutral'}
              icon={ListChecks}
            />
            <StatCard
              label="Đạt"
              value={listState.data.summary.passed}
              tone={listState.data.summary.passed ? 'ok' : 'neutral'}
              icon={CheckCircle2}
            />
            <StatCard
              label="Không khớp"
              value={listState.data.summary.failed}
              tone={listState.data.summary.failed ? 'risk' : 'neutral'}
              icon={XCircle}
            />
          </div>

          <SectionCard title="Bộ ví dụ kiểm thử đã lưu">
            {listState.data.items.length === 0 ? (
              <div data-testid="rate-examples-empty">
                <EmptyState
                  icon={ClipboardCheck}
                  title="Chưa có ví dụ kiểm thử"
                  description="Bạn có thể thêm ví dụ bên dưới khi phiên bản đang ở trạng thái nháp."
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table
                  role="table"
                  className="block w-full text-left text-sm md:table md:table-fixed"
                >
                  <caption className="sr-only">
                    Danh sách ví dụ kiểm thử và kết quả tính lại theo điều khoản hiện tại
                  </caption>
                  <thead
                    role="rowgroup"
                    className="sr-only text-xs text-(--text-secondary) md:not-sr-only md:table-header-group"
                  >
                    <tr role="row">
                      <th role="columnheader" scope="col" className="px-3 py-2 font-medium">
                        Tên ví dụ
                      </th>
                      <th role="columnheader" scope="col" className="px-3 py-2 font-medium">
                        Vùng &amp; gói hàng
                      </th>
                      <th
                        role="columnheader"
                        scope="col"
                        className="px-3 py-2 text-right font-medium"
                      >
                        Kỳ vọng
                      </th>
                      <th
                        role="columnheader"
                        scope="col"
                        className="px-3 py-2 text-right font-medium"
                      >
                        Kết quả tính thực tế
                      </th>
                      <th role="columnheader" scope="col" className="px-3 py-2 font-medium">
                        Trạng thái
                      </th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup" className="grid gap-3 md:table-row-group">
                    {listState.data.items.map((run) => {
                      const ex = run.example;
                      const calc = run.calculation;
                      const boxText = ex.dimensions_cm
                        ? `${ex.dimensions_cm.length}×${ex.dimensions_cm.width}×${ex.dimensions_cm.height} cm`
                        : 'Không hộp';
                      const parcel = `${ex.actual_weight_g} g · ${boxText} (tính cước: ${calc.rounded_g} g)`;
                      const expected =
                        ex.expected_total_vnd === null
                          ? 'Thiếu dữ liệu'
                          : formatVnd(ex.expected_total_vnd);
                      const reason =
                        calc.incomplete_reason && INCOMPLETE_REASON_LABELS[calc.incomplete_reason];
                      const actual =
                        calc.outcome === 'CALCULATED' && calc.total_vnd !== null
                          ? formatVnd(calc.total_vnd)
                          : reason
                            ? `Thiếu dữ liệu (${reason})`
                            : 'Thiếu dữ liệu';
                      return (
                        <tr
                          key={ex.id}
                          data-testid={`rate-example-row-${ex.id}`}
                          role="row"
                          className="grid min-w-0 gap-2 rounded-lg border border-(--border-subtle) p-3 md:table-row md:border-x-0 md:border-b-0 md:p-0"
                        >
                          <td role="cell" className="font-medium md:px-3 md:py-2">
                            <span className="line-clamp-2" title={ex.name}>
                              {ex.name}
                            </span>
                          </td>
                          <td role="cell" className="text-xs md:px-3 md:py-2">
                            <span
                              className="block truncate"
                              title={RATE_EXAMPLE_ZONE_LABELS[ex.zone]}
                            >
                              {RATE_EXAMPLE_ZONE_LABELS[ex.zone]}
                            </span>
                            <span
                              className="block truncate tabular-nums text-(--text-secondary)"
                              title={parcel}
                            >
                              {parcel}
                            </span>
                          </td>
                          <td
                            role="cell"
                            className="grid grid-cols-2 gap-2 text-right tabular-nums md:table-cell md:px-3 md:py-2"
                          >
                            <span
                              aria-hidden="true"
                              className="text-left text-(--text-secondary) md:hidden"
                            >
                              Kỳ vọng
                            </span>
                            <span className="line-clamp-2" title={expected}>
                              {expected}
                            </span>
                          </td>
                          <td
                            role="cell"
                            className="grid grid-cols-2 gap-2 text-right tabular-nums md:table-cell md:px-3 md:py-2"
                          >
                            <span
                              aria-hidden="true"
                              className="text-left text-(--text-secondary) md:hidden"
                            >
                              Kết quả tính thực tế
                            </span>
                            <span className="line-clamp-2" title={actual}>
                              {actual}
                            </span>
                          </td>
                          <td role="cell" className="md:px-3 md:py-2">
                            <StatusBadge
                              status={run.passed ? 'passed' : 'failed'}
                              tone={run.passed ? 'ok' : 'risk'}
                              label={run.passed ? 'Khớp' : 'Không khớp'}
                              icon={run.passed ? CheckCircle2 : XCircle}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <CorrelationId disclosure value={listState.correlationId} />
          </SectionCard>
        </section>
      )}

      <SectionCard
        title="Thêm ví dụ kiểm thử vào bản nháp"
        description="Mọi ví dụ đã lưu sẽ được hệ thống tự động chạy lại khi phê duyệt biểu giá (tối đa 50 ví dụ / phiên bản)."
      >
        {actionAlert && (
          <div
            role={actionAlert.kind === 'ok' ? 'status' : 'alert'}
            data-testid="rate-example-action-alert"
            className="mb-4 space-y-1 rounded-md border border-(--border-subtle) p-3 text-sm"
          >
            <p className="font-medium">{actionAlert.message}</p>
            <CorrelationId disclosure value={actionAlert.correlationId} />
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
              Kỳ vọng không tính được giá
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
      </SectionCard>
    </div>
  );
}

export function RateTestExamplesPanel({ versionId }: { versionId: string }) {
  return (
    <SessionScreen
      title="Ví dụ kiểm thử biểu giá hợp đồng"
      headerIcon={ClipboardCheck}
      discloseReference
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
