'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import type { SettlementThreshold } from '@shipde/contracts';
import {
  fetchEffectiveSettlementThreshold,
  isValidCalendarDate,
  SettlementThresholdError,
} from './settlement-thresholds-api';
import {
  DEFAULT_LOOKUP_DATE,
  LOOKUP_ACCOUNT_PARAM,
  LOOKUP_DATE_PARAM,
  pushUrl,
  type urlState,
} from './threshold-url';

type EffectiveState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'result'; item: SettlementThreshold | null; correlationId: string; onDate: string }
  | { kind: 'error'; message: string; correlationId: string | null };

export function useThresholdLookup(
  token: string,
  onSessionInvalid: SessionInvalid,
  initial: ReturnType<typeof urlState>
) {
  const [effAccountId, setEffAccountId] = useState(initial.lookupAccount);
  const [effDate, setEffDate] = useState(initial.lookupDate || DEFAULT_LOOKUP_DATE);
  const [effValidation, setEffValidation] = useState<string | null>(null);
  const [effectiveState, setEffectiveState] = useState<EffectiveState>({ kind: 'idle' });

  // Each lookup gets a number; only the newest one may render or write the URL.
  const lookupSeq = useRef(0);
  const runLookup = useCallback(
    async (acct: string, date: string, record: boolean) => {
      const seq = ++lookupSeq.current;
      const session = beginLedgerSession(token);
      setEffectiveState({ kind: 'loading' });
      try {
        const res = await fetchEffectiveSettlementThreshold(acct, date);
        if (seq !== lookupSeq.current || !isCurrentSession(session)) return;
        if (record) pushUrl({ [LOOKUP_ACCOUNT_PARAM]: acct, [LOOKUP_DATE_PARAM]: date });
        setEffectiveState({
          kind: 'result',
          item: res.item,
          correlationId: res.correlationId,
          onDate: date,
        });
      } catch (err) {
        if (seq !== lookupSeq.current || !isCurrentSession(session)) return;
        if (err instanceof SettlementThresholdError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          setEffectiveState({
            kind: 'error',
            message: err.message,
            correlationId: err.correlationId,
          });
          return;
        }
        setEffectiveState({
          kind: 'error',
          message: 'Không thể tra cứu ngưỡng hiệu lực.',
          correlationId: null,
        });
      }
    },
    [onSessionInvalid, token]
  );

  const handleEffectiveLookup = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      setEffValidation(null);
      const acct = effAccountId.trim();
      const date = effDate.trim();
      if (!isUuid(acct)) {
        setEffValidation('Hãy chọn tài khoản hãng để tra cứu hoặc nhập mã tài khoản hợp lệ.');
        return;
      }
      if (!isValidCalendarDate(date)) {
        setEffValidation('Ngày tra cứu phải là ngày lịch hợp lệ dạng YYYY-MM-DD.');
        return;
      }
      void runLookup(acct, date, true);
    },
    [effAccountId, effDate, runLookup]
  );

  // Open with the lookup from the URL, and let Back/Forward restore both the filter and lookup.
  const restoreLookup = useCallback(
    (state: ReturnType<typeof urlState>) => {
      setEffValidation(null);
      setEffAccountId(state.lookupAccount);
      setEffDate(state.lookupDate || DEFAULT_LOOKUP_DATE);
      if (state.lookupAccount && state.lookupDate) {
        void runLookup(state.lookupAccount, state.lookupDate, false);
      } else {
        lookupSeq.current += 1;
        setEffectiveState({ kind: 'idle' });
      }
    },
    [runLookup]
  );
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (!initial.lookupAccount || !initial.lookupDate) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial lookup fetch from the URL
    restoreLookup(initial);
  }, [initial, restoreLookup]);

  return {
    effAccountId,
    setEffAccountId,
    effDate,
    setEffDate,
    effValidation,
    effectiveState,
    handleEffectiveLookup,
    restoreLookup,
  };
}
