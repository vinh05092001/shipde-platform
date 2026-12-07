'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CarrierAccountSummary } from './api';
import { type HealthState, cellOf, healthFailureOf, listHealth, metricsOf } from './health';

/**
 * FEAT-CAR-07 Slice B: reads `GET /carrier-health` each time the account list settles with rows.
 * A reload keeps the previous rows on screen until the new answer arrives.
 */
export function useAccountHealth(token: string | null, accounts: CarrierAccountSummary[] | null) {
  const [state, setState] = useState<HealthState>({ phase: 'idle' });
  const request = useRef(0);
  const load = useCallback(async () => {
    const id = ++request.current;
    if (!accounts?.length) return setState({ phase: 'idle' });
    setState((s) => (s.phase === 'ready' ? s : { phase: 'loading' }));
    const result = await listHealth(token);
    if (id !== request.current) return;
    setState(
      result.ok ? { phase: 'ready', rows: result.data } : { phase: 'failed', failure: result }
    );
  }, [token, accounts]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- health read follows the list
    load();
  }, [load]);
  return { state, retry: load };
}

const TONE_CLASS = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
  info: 'border-(--status-info-border) bg-(--status-info-bg) text-(--status-info-text)',
};

/** One SCR-CAR-01 row's "Sức khỏe và lần gọi thành công gần nhất" column (D11, D12). */
export function AccountHealthCell(props: { account: CarrierAccountSummary; state: HealthState }) {
  const cell = cellOf(props.account, props.state);
  const metrics = metricsOf(props.account.id, props.state);
  return (
    <div className="mt-1 space-y-2 text-sm text-(--text-secondary)" data-testid="account-health">
      <dl>
        <dt className="text-(--text-muted)">Sức khỏe kết nối</dt>
        <dd className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span
            className={`inline-block rounded-full border px-2 py-0.5 text-xs font-semibold ${TONE_CLASS[cell.tone]}`}
            data-health={cell.status}
          >
            {cell.label}
          </span>
          <span>{cell.lastSuccess}</span>
        </dd>
      </dl>
      {metrics && (
        <details>
          <summary className="cursor-pointer rounded px-1 py-2 font-semibold text-(--text-primary) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)">
            Chi tiết sức khỏe kết nối
          </summary>
          <dl className="grid gap-x-6 gap-y-2 border-t border-(--border-subtle) py-2 sm:grid-cols-2">
            <HealthMetric label="Tỷ lệ lỗi gần đây" value={metrics.errorRate} />
            <HealthMetric label="Độ trễ trung vị (p50)" value={metrics.latencyP50} />
            <HealthMetric label="Độ trễ bách phân vị 95 (p95)" value={metrics.latencyP95} />
            <HealthMetric label="Độ mới khi đo" value={metrics.freshness} />
            <HealthMetric label="Lần lỗi gần nhất" value={metrics.lastFailure} />
          </dl>
        </details>
      )}
    </div>
  );
}

function HealthMetric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-(--text-muted)">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

/** D13: a failed health read is announced once above the rows, with recovery and correlation ID. */
export function AccountHealthNotice(props: {
  state: HealthState;
  onRetry: () => void;
  onSignIn: () => void;
}) {
  const { state } = props;
  if (state.phase === 'loading')
    return (
      <p
        role="status"
        aria-busy="true"
        className="text-sm text-(--text-muted)"
        data-testid="health-loading"
      >
        Đang tải sức khỏe kết nối…
      </p>
    );
  if (state.phase !== 'failed') return null;
  const { text, action } = healthFailureOf(state.failure);
  return (
    <div
      role="status"
      className="p-3 border border-(--status-warn-border) bg-(--status-warn-bg) rounded-lg text-sm space-y-2"
      data-testid="health-error"
    >
      <p className="text-(--status-warn-text)">{text}</p>
      {state.failure.correlationId && (
        <p className="text-(--text-secondary)">
          Mã tra cứu: <span className="font-mono">{state.failure.correlationId}</span>
        </p>
      )}
      {action === 'sign-in' && (
        <Link href="/" className="btn-secondary" onClick={props.onSignIn}>
          Đăng nhập lại
        </Link>
      )}
      {action === 'retry' && (
        <button type="button" className="btn-secondary" onClick={props.onRetry}>
          Tải lại sức khỏe kết nối
        </button>
      )}
    </div>
  );
}
