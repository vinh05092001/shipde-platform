'use client';

import Link from 'next/link';
import { TechnicalReference } from './TechnicalReference';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CarrierAccountSummary } from './api';
import { type HealthState, healthFailureOf, listHealth, metricsOf } from './health';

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

/** The account's management row discloses the metrics for its health snapshot. */
export function AccountHealthMetrics(props: {
  account: CarrierAccountSummary;
  state: HealthState;
}) {
  const metrics = metricsOf(props.account.id, props.state);
  if (!metrics) return null;
  return (
    <div className="py-2 text-sm">
      <h3 className="mb-2 font-semibold">Chi tiết sức khỏe kết nối</h3>
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        <HealthMetric label="Tỷ lệ lỗi gần đây" value={metrics.errorRate} />
        <HealthMetric label="Độ trễ trung vị (p50)" value={metrics.latencyP50} />
        <HealthMetric label="Độ trễ bách phân vị 95 (p95)" value={metrics.latencyP95} />
        <HealthMetric label="Độ mới khi đo" value={metrics.freshness} />
        <HealthMetric label="Lần lỗi gần nhất" value={metrics.lastFailure} />
      </dl>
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
      className="flex flex-wrap items-center gap-2 border-b border-(--status-warn-border) bg-(--status-warn-bg) px-4 py-2 text-sm"
      data-testid="health-error"
    >
      <p className="text-(--status-warn-text)">{text}</p>
      <TechnicalReference key={state.failure.correlationId} id={state.failure.correlationId} />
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
