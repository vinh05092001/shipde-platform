'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import type { ShipmentCarrierSwitchPlan } from '@shipde/contracts';
import { AlertTriangle, ArrowLeftRight, CheckCircle2, RefreshCw, ShieldAlert } from 'lucide-react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import { SHIPMENT_STATUS_LABEL } from '@/features/exceptions/labels';
import {
  ACCOUNT_OUTCOME_LABELS,
  BLOCKED_REASON_LABELS,
  CARRIER_LABELS,
  loadCarrierSwitchPlan,
  STAGE_LABELS,
} from './carrier-switch-api';

function SwitchPlanView({
  plan,
  shipmentId,
  correlationId,
  onReload,
}: {
  plan: ShipmentCarrierSwitchPlan;
  shipmentId: string;
  correlationId: string;
  onReload: () => void;
}) {
  const readyAccounts = plan.accounts.filter((a) => a.outcome === 'READY');
  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    readyAccounts[0]?.account_id ?? ''
  );
  const [previewConfirmed, setPreviewConfirmed] = useState(false);

  const blockedText = plan.blocked_reason ? BLOCKED_REASON_LABELS[plan.blocked_reason] : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Link
            href={`/shipments/${encodeURIComponent(shipmentId)}/tracking`}
            className="text-(--text-secondary) underline"
          >
            Xem hành trình vận đơn
          </Link>
          <Link
            href={`/shipments/${encodeURIComponent(shipmentId)}/cancel`}
            className="text-(--text-secondary) underline"
          >
            Hủy vận đơn
          </Link>
        </div>
        <button type="button" className="btn-secondary" onClick={onReload}>
          <RefreshCw aria-hidden="true" className="mr-1.5 inline h-4 w-4" />
          Kiểm tra lại điều kiện
        </button>
      </div>

      <section aria-labelledby="switch-summary-heading" className="modern-card p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="switch-summary-heading" className="font-semibold">
              Điều kiện đổi hãng vận chuyển
            </h2>
            <p className="mt-0.5 text-sm text-(--text-secondary)">
              Chỉ cho phép đổi hãng trước khi bàn giao bưu kiện cho hãng vận chuyển hiện tại.
            </p>
          </div>
          <span
            data-testid="switch-eligibility-badge"
            className={
              plan.switchable
                ? 'inline-flex items-center rounded-full border border-(--status-ok-border) bg-(--status-ok-bg) px-3 py-1 text-xs font-semibold text-(--status-ok-text)'
                : 'inline-flex items-center rounded-full border border-(--status-warn-border) bg-(--status-warn-bg) px-3 py-1 text-xs font-semibold text-(--status-warn-text)'
            }
          >
            {plan.switchable ? 'Có thể đổi hãng' : 'Không thể đổi hãng'}
          </span>
        </div>

        <dl className="mt-4 grid gap-3 border-t border-(--border-subtle) pt-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Hãng hiện tại</dt>
            <dd className="mt-1 text-sm font-semibold">{CARRIER_LABELS[plan.carrier_code]}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Trạng thái vận đơn</dt>
            <dd className="mt-1 text-sm font-semibold">
              {SHIPMENT_STATUS_LABEL[plan.status] ?? plan.status}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Giai đoạn bàn giao</dt>
            <dd className="mt-1 text-sm font-semibold">{STAGE_LABELS[plan.stage]}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Phiên bản vận đơn</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums">v{plan.shipment_version}</dd>
          </div>
        </dl>
      </section>

      {!plan.switchable && blockedText && (
        <section
          role="status"
          data-testid="switch-blocked-reason"
          className="flex items-start gap-3 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm"
        >
          <ShieldAlert
            aria-hidden="true"
            className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
          />
          <div className="space-y-1">
            <p className="font-semibold">Không thể đổi hãng: {blockedText}</p>
            <p className="text-(--text-secondary)">
              {plan.blocked_reason === 'AFTER_PICKUP'
                ? 'Bưu kiện đã được bàn giao hoặc đã qua bước lấy hàng; Ship Dễ không hỗ trợ ghi đè đổi hãng sau bàn giao.'
                : plan.blocked_reason === 'SHIPMENT_CLOSED'
                  ? 'Vận đơn đã ở trạng thái kết thúc và không thể chuyển sang hãng khác.'
                  : plan.blocked_reason === 'SCOPE_READ_ONLY'
                    ? 'Tài khoản của bạn chỉ có quyền xem tại kho gửi của vận đơn này.'
                    : 'Cửa hàng chưa có tài khoản hãng khác sẵn sàng tạo vận đơn cho kho gửi này.'}
            </p>
            <CorrelationId value={correlationId} />
          </div>
        </section>
      )}

      {plan.switchable && (
        <section
          aria-labelledby="switch-action-heading"
          data-testid="switch-action-panel"
          className="modern-card space-y-4 p-4 sm:p-5"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2
              aria-hidden="true"
              className="mt-0.5 h-5 w-5 shrink-0 text-(--status-ok-text)"
            />
            <div>
              <h2 id="switch-action-heading" className="font-semibold">
                Chọn tài khoản hãng đích
              </h2>
              <p className="mt-0.5 text-sm text-(--text-secondary)">
                Vận đơn đủ điều kiện đổi hãng trước khi bàn giao. Tem vận đơn cũ sẽ bị vô hiệu hóa
                khi lệnh đổi hãng thực thi.
              </p>
            </div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold">
              Tài khoản sẵn sàng ({readyAccounts.length})
            </legend>
            {readyAccounts.map((account) => (
              <label
                key={account.account_id}
                className={
                  selectedAccountId === account.account_id
                    ? 'flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-(--border-focus) bg-(--status-info-bg) p-3.5 text-sm'
                    : 'flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-(--border-subtle) p-3.5 text-sm hover:border-(--border-strong)'
                }
              >
                <span className="flex items-center gap-3">
                  <input
                    type="radio"
                    name="target-carrier-account"
                    value={account.account_id}
                    checked={selectedAccountId === account.account_id}
                    onChange={() => {
                      setSelectedAccountId(account.account_id);
                      setPreviewConfirmed(false);
                    }}
                    className="h-4 w-4 shrink-0 accent-(--border-focus)"
                  />
                  <span className="font-semibold">{CARRIER_LABELS[account.carrier_code]}</span>
                </span>
                <code className="font-mono text-xs text-(--text-secondary)">
                  {account.account_id.slice(0, 8)}
                </code>
              </label>
            ))}
          </fieldset>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="btn-primary"
              disabled={!selectedAccountId}
              onClick={() => setPreviewConfirmed(true)}
            >
              <ArrowLeftRight aria-hidden="true" className="mr-1.5 inline h-4 w-4" />
              Đổi hãng
            </button>
          </div>

          {previewConfirmed && (
            <p
              role="status"
              data-testid="switch-command-pending-note"
              className="rounded-lg border border-(--status-info-border) bg-(--status-info-bg) p-3 text-xs text-(--text-secondary)"
            >
              Đã chọn tài khoản đích{' '}
              <code className="font-mono">{selectedAccountId.slice(0, 8)}</code>. Lệnh hủy vận đơn
              cũ và tạo vận đơn mới tự động sẽ kích hoạt ngay khi kết nối lệnh đổi hãng (Slice A2)
              hoàn tất.
            </p>
          )}
        </section>
      )}

      <section aria-labelledby="switch-accounts-heading" className="modern-card p-4 sm:p-5">
        <h2 id="switch-accounts-heading" className="mb-3 font-semibold">
          Danh sách tài khoản hãng đã kiểm tra
        </h2>
        {plan.accounts.length === 0 ? (
          <p className="text-sm text-(--text-secondary)">
            Không có tài khoản hãng đích nào được đánh giá cho vận đơn ở trạng thái hiện tại.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table aria-labelledby="switch-accounts-heading" className="w-full min-w-max text-sm">
              <thead className="text-(--text-secondary)">
                <tr>
                  <th scope="col" className="pb-2 pr-3 text-left">
                    Hãng vận chuyển
                  </th>
                  <th scope="col" className="pb-2 px-3 text-left">
                    Mã tài khoản
                  </th>
                  <th scope="col" className="pb-2 pl-3 text-left">
                    Kết quả kiểm tra
                  </th>
                </tr>
              </thead>
              <tbody>
                {plan.accounts.map((account) => (
                  <tr key={account.account_id} className="border-t border-(--border-subtle)">
                    <th scope="row" className="py-2.5 pr-3 text-left font-medium">
                      {CARRIER_LABELS[account.carrier_code]}
                    </th>
                    <td className="py-2.5 px-3 font-mono text-xs text-(--text-secondary)">
                      {account.account_id}
                    </td>
                    <td className="py-2.5 pl-3">
                      <span
                        className={
                          account.outcome === 'READY'
                            ? 'font-semibold text-(--status-ok-text)'
                            : 'text-(--text-secondary)'
                        }
                      >
                        {ACCOUNT_OUTCOME_LABELS[account.outcome]}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function CarrierSwitchPanel({
  shipmentId,
  token,
  onSessionInvalid,
}: {
  shipmentId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [attempt, setAttempt] = useState(0);
  const query = useMemo(() => ({ shipmentId, attempt }), [shipmentId, attempt]);

  const { loading, data, failure } = useSessionRequest(
    token,
    query,
    loadCarrierSwitchPlan,
    onSessionInvalid
  );

  if (loading) return <LoadingPanel label="Đang kiểm tra điều kiện đổi hãng vận chuyển…" />;

  if (data?.status === 'not-found') {
    return (
      <section role="alert" data-testid="state-not-found" className="modern-card space-y-3 p-6">
        <h2 className="flex items-center gap-2 font-semibold">
          <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
          Không tìm thấy vận đơn (404)
        </h2>
        <p className="text-sm text-(--text-secondary)">
          Vận đơn không tồn tại hoặc nằm ngoài phạm vi kho/chi nhánh bạn được cấp quyền.
        </p>
        <CorrelationId value={data.correlationId} />
        <Link href="/?view=shipments" className="btn-secondary">
          Về danh sách vận đơn
        </Link>
      </section>
    );
  }

  if (data?.status === 'ok') {
    return (
      <SwitchPlanView
        key={`${attempt}-${data.plan.shipment_version}-${data.plan.switchable}`}
        plan={data.plan}
        shipmentId={shipmentId}
        correlationId={data.correlationId}
        onReload={() => setAttempt((current) => current + 1)}
      />
    );
  }

  if (!failure) return null;
  if (failure.error.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Vai trò của bạn chưa được cấp quyền kiểm tra hoặc đổi hãng vận chuyển."
        correlationId={failure.correlationId}
        links={[{ href: '/?view=shipments', label: 'Về danh sách vận đơn' }]}
      />
    );
  }
  return (
    <ErrorPanel
      title="Chưa kiểm tra được điều kiện đổi hãng"
      error={{
        message: 'Hãy thử kiểm tra lại điều kiện đổi hãng cho vận đơn này.',
        correlationId: failure.correlationId,
      }}
      onRetry={() => setAttempt((current) => current + 1)}
    />
  );
}
