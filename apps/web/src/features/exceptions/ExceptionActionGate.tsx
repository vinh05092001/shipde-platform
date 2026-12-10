'use client';

import { type ReactNode, useEffect, useState } from 'react';
import {
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
  NotFoundPanel,
} from '@/components/notifications/StatePanels';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession } from '@/features/cod-ledger/session-end';
import { findWorkboxCase, WorkboxError } from './exceptions-api';

const back = { href: '/exceptions', label: 'Về hộp công việc ngoại lệ' };
type ReadState =
  | { kind: 'loading' }
  | { kind: 'found'; version?: number }
  | { kind: 'missing' | 'forbidden' | 'error'; correlationId: string | null };

export function ExceptionActionGate({
  token,
  caseId,
  onSessionInvalid,
  children,
}: {
  token: string;
  caseId: string;
  onSessionInvalid: SessionInvalid;
  children: (version?: number) => ReactNode;
}) {
  const [state, setState] = useState<ReadState>(() =>
    isUuid(caseId) ? { kind: 'loading' } : { kind: 'missing', correlationId: null }
  );
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!isUuid(caseId)) return;
    const controller = new AbortController();
    const { signal } = controller;
    const session = beginLedgerSession(token);
    findWorkboxCase(token, caseId, signal, (status, correlationId) => {
      if (status === 401) onSessionInvalid(session, correlationId);
      if (status === 403 && !signal.aborted) setState({ kind: 'forbidden', correlationId });
    }).then(
      (item) => {
        if (signal.aborted) return;
        setState(
          item ? { kind: 'found', version: item.version } : { kind: 'missing', correlationId: null }
        );
      },
      (error: unknown) => {
        const failure = error instanceof WorkboxError ? error : null;
        const correlationId = failure?.correlationId ?? null;
        if (failure?.kind === 'session') return onSessionInvalid(session, correlationId);
        if (signal.aborted) return;
        if (failure?.status === 404) setState({ kind: 'missing', correlationId });
        else if (failure?.kind === 'forbidden') setState({ kind: 'forbidden', correlationId });
        else setState({ kind: 'error', correlationId });
      }
    );
    return () => controller.abort();
  }, [token, caseId, attempt, onSessionInvalid]);

  if (state.kind === 'missing') {
    return (
      <NotFoundPanel
        message="Mã hồ sơ sự cố không hợp lệ hoặc không tồn tại."
        back={back}
        correlationId={state.correlationId}
      />
    );
  }
  if (state.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Bạn chưa được cấp quyền xem hồ sơ sự cố giao hàng."
        links={[back]}
        correlationId={state.correlationId}
      />
    );
  }
  if (state.kind === 'error') {
    return (
      <ErrorPanel
        title="Chưa tải được hồ sơ sự cố giao hàng"
        error={{
          message: 'Dữ liệu chưa thay đổi. Hãy thử tải lại hồ sơ.',
          correlationId: state.correlationId,
        }}
        onRetry={() => {
          setState({ kind: 'loading' });
          setAttempt(attempt + 1);
        }}
      />
    );
  }
  if (state.kind === 'found') return children(state.version);
  return <LoadingPanel label="Đang tải hồ sơ sự cố giao hàng" />;
}
