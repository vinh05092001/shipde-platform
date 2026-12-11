'use client';

import type { BankAllocationList } from '@shipde/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CapabilityOff } from '@/features/shop-entitlements/capability-off';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  BankAllocationError,
  fetchBankAllocations,
  type BankAllocationSelector,
} from './bank-allocations-api';

type ListState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'capability-off'; capability: CapabilityOff | null; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; list: BankAllocationList; correlationId: string };

export function useAllocationQuery(token: string, onSessionInvalid: SessionInvalid) {
  const [listState, setListState] = useState<ListState>({ kind: 'idle' });
  const lastSelectorRef = useRef<BankAllocationSelector | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);
  const runListQuery = useCallback(
    async (selector: BankAllocationSelector) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const session = beginLedgerSession(token);
      lastSelectorRef.current = selector;
      setListState({ kind: 'loading' });

      try {
        const res = await fetchBankAllocations(selector, ctrl.signal);
        if (ctrl.signal.aborted || !isCurrentSession(session)) return;
        setListState({ kind: 'ready', list: res.list, correlationId: res.correlationId });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (ctrl.signal.aborted || !isCurrentSession(session)) return;
        if (err instanceof BankAllocationError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'forbidden') {
            setListState({ kind: 'forbidden', correlationId: err.correlationId });
            return;
          }
          if (err.kind === 'capability-off') {
            setListState({
              kind: 'capability-off',
              capability: err.capability,
              correlationId: err.correlationId,
            });
            return;
          }
          setListState({ kind: 'error', message: err.message, correlationId: err.correlationId });
          return;
        }
        setListState({
          kind: 'error',
          message: 'Hệ thống phân bổ sao kê ngân hàng tạm thời không phản hồi.',
          correlationId: null,
        });
      }
    },
    [onSessionInvalid, token]
  );

  function clear() {
    abortRef.current?.abort();
    lastSelectorRef.current = null;
    setListState({ kind: 'idle' });
  }
  function refresh() {
    if (lastSelectorRef.current) void runListQuery(lastSelectorRef.current);
  }
  return { state: listState, run: runListQuery, clear, refresh };
}
