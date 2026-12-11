'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import type { SettlementThreshold } from '@shipde/contracts';
import { listSettlementThresholds, SettlementThresholdError } from './settlement-thresholds-api';
import { LIST_PARAM, pushUrl } from './threshold-url';

type ListState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; items: SettlementThreshold[]; correlationId: string };

export function useThresholdList(
  token: string,
  onSessionInvalid: SessionInvalid,
  initialAccount: string
) {
  const [listState, setListState] = useState<ListState>({ kind: 'loading' });
  const [accountFilter, setAccountFilter] = useState(initialAccount);
  const [filterError, setFilterError] = useState<string | null>(null);
  const [appliedAccountFilter, setAppliedAccountFilter] = useState<string | undefined>(
    initialAccount || undefined
  );
  // The applied list filter waiting for an answer ('' = none). Keyed by value, so an answer after
  // "Thử lại" (same filter, new request) still writes the URL; a refused filter never does.
  const pendingListUrl = useRef<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const abortRef = useRef<AbortController | null>(null);

  const triggerReload = useCallback(() => {
    setListState({ kind: 'loading' });
    setReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const session = beginLedgerSession(token);
    const tick = reloadTick;

    listSettlementThresholds(
      { carrierAccountId: appliedAccountFilter, page: 1, pageSize: 50 },
      ctrl.signal
    )
      .then((res) => {
        if (tick !== reloadTick || !isCurrentSession(session)) return;
        if (pendingListUrl.current === (appliedAccountFilter ?? '')) {
          pendingListUrl.current = null;
          pushUrl({ [LIST_PARAM]: appliedAccountFilter ?? '' });
        }
        setListState({
          kind: 'ready',
          items: res.items,
          correlationId: res.correlationId,
        });
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof SettlementThresholdError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'forbidden') {
            setListState({ kind: 'forbidden', correlationId: err.correlationId });
            return;
          }
          setListState({
            kind: 'error',
            message: err.message,
            correlationId: err.correlationId,
          });
          return;
        }
        setListState({
          kind: 'error',
          message: 'Hệ thống chính sách ngưỡng chuyển khoản tạm thời không phản hồi.',
          correlationId: null,
        });
      });

    return () => {
      ctrl.abort();
    };
  }, [appliedAccountFilter, onSessionInvalid, reloadTick, token]);

  const applyListFilter = useCallback((value: string) => {
    pendingListUrl.current = value;
    setListState({ kind: 'loading' });
    setAppliedAccountFilter(value || undefined);
    setReloadTick((n) => n + 1);
  }, []);

  const handleFilterSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      setFilterError(null);
      const trimmed = accountFilter.trim();
      if (trimmed && !isUuid(trimmed)) {
        setFilterError('Hãy chọn tài khoản hãng để lọc hoặc nhập mã tài khoản hợp lệ.');
        return;
      }
      applyListFilter(trimmed);
    },
    [accountFilter, applyListFilter]
  );

  const clearListFilter = useCallback(() => {
    setFilterError(null);
    setAccountFilter('');
    applyListFilter('');
  }, [applyListFilter]);

  const restoreList = useCallback((account: string) => {
    pendingListUrl.current = null;
    setFilterError(null);
    setAccountFilter(account);
    setListState({ kind: 'loading' });
    setAppliedAccountFilter(account || undefined);
    setReloadTick((n) => n + 1);
  }, []);
  return {
    listState,
    accountFilter,
    setAccountFilter,
    filterError,
    appliedAccountFilter,
    triggerReload,
    handleFilterSubmit,
    clearListFilter,
    restoreList,
  };
}
