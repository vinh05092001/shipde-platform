'use client';

import { type ReactNode, useEffect, useState } from 'react';
import {
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
  NotFoundPanel,
} from '@/components/notifications/StatePanels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession } from '@/features/cod-ledger/session-end';
import { findWorkboxCase, WorkboxError } from './exceptions-api';

const back = { href: '/exceptions', label: 'Về hộp công việc ngoại lệ' };
type ReadState = { kind: 'loading' } | { kind: 'found'; version: number } | FailureState;

type FailureState = { kind: 'missing' | 'forbidden' | 'error'; correlationId: string | null };

export function ExceptionActionGate({
  token,
  caseId,
  onSessionInvalid,
  renderFailure,
  children,
}: {
  token: string;
  caseId: string;
  onSessionInvalid: SessionInvalid;
  renderFailure?: (failure: FailureState, retry: () => void) => ReactNode;
  children: (version: number) => ReactNode;
}) {
  const [state, setState] = useState<ReadState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // A new case id must not keep the previous case's form or version while its read is pending.
  const [readFor, setReadFor] = useState(caseId);
  if (readFor !== caseId) {
    setReadFor(caseId);
    setState({ kind: 'loading' });
  }
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const session = beginLedgerSession(token);
    let endingSession = false;
    findWorkboxCase(token, caseId, signal, (status, correlationId) => {
      if (signal.aborted) return;
      if (status === 401) {
        endingSession = true;
        onSessionInvalid(session, correlationId);
      }
      if (status === 403) setState({ kind: 'forbidden', correlationId });
    }).then(
      (item) => {
        if (signal.aborted) return;
        setState({ kind: 'found', version: item.version });
      },
      (error: unknown) => {
        if (signal.aborted) return;
        const failure = error instanceof WorkboxError ? error : null;
        const correlationId = failure?.correlationId ?? null;
        if (failure?.kind === 'session') return onSessionInvalid(session, correlationId);
        if (failure?.status === 400 || failure?.status === 404)
          setState({ kind: 'missing', correlationId });
        else if (failure?.kind === 'forbidden') setState({ kind: 'forbidden', correlationId });
        else setState({ kind: 'error', correlationId });
      }
    );
    return () => {
      // Login recovery unmounts the gate at the 401 headers; its body carries the support code.
      if (!endingSession) controller.abort();
    };
  }, [token, caseId, attempt, onSessionInvalid]);

  const retry = () => {
    setState({ kind: 'loading' });
    setAttempt(attempt + 1);
  };
  if (renderFailure && state.kind !== 'found' && state.kind !== 'loading') {
    return renderFailure(state, retry);
  }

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
        onRetry={retry}
      />
    );
  }
  if (state.kind === 'found') return children(state.version);
  return <LoadingPanel label="Đang tải hồ sơ sự cố giao hàng" />;
}
