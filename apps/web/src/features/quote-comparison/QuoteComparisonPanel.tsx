'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/Skeleton';
import { CorrelationId } from '@/components/notifications/StatePanels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  fetchSenderWarehouses,
  requestError,
  type WarehouseOption,
} from '@/features/orders/source-order/api';
import {
  buildQuoteComparisonRequest,
  compareLiveQuotes,
  QuoteComparisonError,
  type QuoteComparisonData,
} from './quote-comparison-api';
import { readRoute, routeQuery, mergeRetry, type RouteDraft } from './route-model';
import { RouteFields } from './RouteFields';
import { QuoteResults } from './QuoteResults';

export function QuoteComparisonPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [draft, setDraft] = useState(() =>
    readRoute(typeof window === 'undefined' ? '' : window.location.search)
  );
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);
  const [warehouseState, setWarehouseState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [reload, setReload] = useState(0);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<QuoteComparisonError | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [busy, setBusy] = useState(false);
  const [output, setOutput] = useState<{ data: QuoteComparisonData; query: string } | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    let mounted = true;
    const session = beginLedgerSession(token);
    void fetchSenderWarehouses()
      .then((list) => {
        if (mounted && isCurrentSession(session)) {
          setWarehouses(list);
          setWarehouseState('ready');
        }
      })
      .catch((reason) => {
        if (!mounted) return;
        const err = requestError(reason);
        if (err.status === 401) {
          onSessionInvalid(session, err.correlationId ?? null);
          return;
        }
        setWarehouseState('failed');
      });
    return () => {
      mounted = false;
    };
  }, [token, onSessionInvalid, reload]);
  useEffect(() => {
    const restore = () => {
      active.current?.abort();
      active.current = null;
      setBusy(false);
      setDraft(readRoute(location.search));
      setAttempted(false);
    };
    window.addEventListener('popstate', restore);
    return () => {
      active.current?.abort();
      window.removeEventListener('popstate', restore);
    };
  }, []);
  function update(patch: Partial<RouteDraft>) {
    active.current?.abort();
    active.current = null;
    setBusy(false);
    const next = { ...draft, ...patch };
    setDraft(next);
    window.history.replaceState(window.history.state, '', '?' + routeQuery(next));
  }
  const warehouse = warehouses.find((w) =>
    draft.warehouse_id
      ? w.id === draft.warehouse_id
      : draft.originWard &&
        w.canonical_address?.ward_code === draft.originWard &&
        w.canonical_address?.province_code === draft.originProvince &&
        (w.canonical_address?.district_code ?? '') === draft.originDistrict
  );
  const origin = warehouse?.canonical_address;
  const query = routeQuery(draft);
  const stale = !!output && output.query !== query;
  const built = buildQuoteComparisonRequest(
    {
      ...draft,
      originProvince: origin?.province_code ?? '',
      originDistrict: origin?.district_code ?? '',
      originWard: origin?.ward_code ?? '',
    },
    true
  );
  const invalid = !origin?.ward_code
    ? ['warehouse_id']
    : !draft.destWard
      ? ['destWard']
      : built.ok
        ? []
        : built.fields;
  const validation = !warehouse
    ? 'Chọn kho gửi để so sánh.'
    : !origin?.ward_code
      ? 'Kho chưa có phường/xã đã xác minh. Cập nhật địa chỉ kho hoặc chọn kho khác.'
      : !draft.destWard
        ? 'Kiểm tra và xác nhận phường/xã nhận.'
        : !built.ok
          ? built.error
          : null;
  async function compare(account?: string) {
    if (active.current || error?.kind === 'forbidden') return;
    if (validation || !built.ok) {
      setAttempted(true);
      requestAnimationFrame(() => {
        const field = document.getElementById(invalid[0]);
        (
          field ??
          document.querySelector<HTMLInputElement>('[data-testid="address-normalize"] input')
        )?.focus();
      });
      return;
    }
    if (account && (!output || stale)) return;
    const session = beginLedgerSession(token),
      controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError(null);
    try {
      const { comparison } = await compareLiveQuotes(
        token,
        { ...built.input, ...(account && { account_ids: [account] }) },
        controller.signal,
        (reference) => {
          if (isCurrentSession(session)) {
            setOutput(null);
            setError(new QuoteComparisonError('forbidden', reference));
          }
        }
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      if (!account) setExpanded(false);
      setOutput({
        query,
        data: account && output ? mergeRetry(output.data, comparison, account) : comparison,
      });
    } catch (caught) {
      const issue =
        caught instanceof QuoteComparisonError
          ? caught
          : new QuoteComparisonError('unavailable', null);
      if (issue.kind === 'session' || issue.kind === 'stale-session') {
        onSessionInvalid(session, issue.correlationId);
        return;
      }
      if (!isCurrentSession(session) || (controller.signal.aborted && issue.kind !== 'forbidden'))
        return;
      setError(issue);
      if (!account || issue.kind === 'forbidden') setOutput(null);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  if (error?.kind === 'forbidden')
    return (
      <section role="alert" className="modern-card p-5">
        {error.message}
        <CorrelationId value={error.correlationId} />
      </section>
    );
  return (
    <div className="space-y-4">
      <form
        className="modern-card p-4 md:p-5"
        onSubmit={(e) => {
          e.preventDefault();
          void compare();
        }}
      >
        {output && (
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 w-full justify-between md:hidden"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {warehouse?.name} → {draft.destWard} · {draft.weightGram} g · Sửa tuyến
          </Button>
        )}
        <div className={expanded ? '' : 'hidden md:block'}>
          <RouteFields
            draft={{ ...draft, warehouse_id: warehouse?.id ?? draft.warehouse_id }}
            warehouses={warehouses}
            update={update}
            busy={busy || warehouseState === 'loading'}
            stale={stale}
            invalid={attempted ? invalid : []}
          />
        </div>
        {warehouseState === 'failed' && (
          <p role="alert">
            Chưa tải được danh sách kho.{' '}
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setWarehouseState('loading');
                setReload((n) => n + 1);
              }}
            >
              Tải lại kho
            </Button>
          </p>
        )}
        {warehouseState === 'ready' && !warehouses.length && (
          <p>
            Chưa có kho gửi khả dụng.{' '}
            <Link className="underline" href="/settings/warehouses">
              Quản lý kho
            </Link>
          </p>
        )}
        {attempted && validation && (
          <p id="route-error" role="alert">
            {validation}
          </p>
        )}
      </form>
      {error && (
        <section role="alert" className="modern-card p-4">
          {error.message}
          <CorrelationId value={error.correlationId} />
        </section>
      )}
      {busy && (
        <section role="status" className="space-y-2">
          <p>Đang hỏi giá các tài khoản hãng…</p>
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </section>
      )}
      {stale && (
        <p role="status" className="rounded-lg bg-(--status-warn-bg) p-3 text-(--status-warn-text)">
          Kết quả bên dưới dùng thông số cũ. So sánh lại trước khi chọn.
        </p>
      )}
      {output ? (
        <QuoteResults
          key={output.data.compared_at}
          warehouse={warehouse}
          onSessionInvalid={onSessionInvalid}
          token={token}
          draftId={draft.draft_id}
          data={output.data}
          locked={busy || stale}
          retry={compare}
        />
      ) : (
        !busy &&
        !error && (
          <p className="modern-card p-5">
            Chọn kho, phường/xã nhận và nhập khối lượng để lấy báo giá.
          </p>
        )
      )}
    </div>
  );
}
