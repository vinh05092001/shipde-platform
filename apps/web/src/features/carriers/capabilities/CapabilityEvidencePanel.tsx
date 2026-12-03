'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listCapabilities, type CapabilityFailure, type CapabilityPage } from './api';
import { AccountCapabilities } from './AccountCapabilities';

interface Props {
  /** True while the session is restored; loading waits so the list is fetched once, signed in. */
  hydrating: boolean;
  token: string | null;
  /** Clears the local session before the sign-in link navigates. */
  onSignIn: () => void;
}

type State =
  | { phase: 'loading' }
  | ({ phase: 'ready' } & CapabilityPage)
  | { phase: 'failed'; failure: CapabilityFailure; page: number };

/** FEAT-CAR-06 Slice B: capability evidence per carrier account on the CAR-06 A1 read API. */
export function CapabilityEvidencePanel({ hydrating, token, onSignIn }: Props) {
  const [state, setState] = useState<State>({ phase: 'loading' });
  const [pending, setPending] = useState(false);
  const request = useRef(0);
  const forbidden = useRef(false);

  const load = useCallback(
    async (page: number) => {
      if (forbidden.current) return;
      const id = ++request.current;
      setPending(true);
      const result = await listCapabilities(token, page);
      // D10.4: a 403 locks the panel even when it answers an older request.
      if (!result.ok && result.kind === 'forbidden') {
        forbidden.current = true;
        request.current += 1;
      } else if (id !== request.current) return;
      setPending(false);
      setState(
        result.ok
          ? { phase: 'ready', accounts: result.accounts, page, pageSize: result.pageSize }
          : { phase: 'failed', failure: result, page }
      );
    },
    [token]
  );

  useEffect(() => {
    if (!hydrating) load(1);
  }, [load, hydrating]);

  const page = state.phase === 'loading' ? 1 : state.page;
  // D10.4: the header refresh shows only with data or after a 500/503. Every other failure,
  // including a malformed 200 and a network error, keeps only the recovery its Failure state offers.
  const retryable =
    state.phase === 'failed' && (state.failure.status === 500 || state.failure.status === 503);

  return (
    <section
      className="space-y-4"
      aria-labelledby="capabilities-title"
      aria-busy={pending || state.phase === 'loading'}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-(--border-subtle) pb-3">
        <div>
          <h1 id="capabilities-title" className="text-base font-bold text-(--text-primary)">
            Năng lực và bằng chứng theo tài khoản hãng
          </h1>
          <p className="text-sm text-(--text-muted)">
            Chỉ năng lực có bằng chứng ghi nhận trên chính tài khoản mới được coi là đã xác minh.
            Tài liệu công khai chỉ cho biết hãng có thể hỗ trợ.
          </p>
        </div>
        {(state.phase === 'ready' || retryable) && (
          <button
            type="button"
            className="btn-secondary"
            disabled={pending}
            onClick={() => load(page)}
          >
            Làm mới
          </button>
        )}
      </div>
      {state.phase === 'loading' && (
        <p role="status" className="text-sm text-(--text-muted)" data-testid="capabilities-loading">
          Đang tải năng lực của các tài khoản hãng…
        </p>
      )}
      {state.phase === 'failed' && (
        <Failure
          failure={state.failure}
          pending={pending}
          onRetry={() => load(state.page)}
          onFirst={() => load(1)}
        >
          {state.failure.kind === 'expired' && (
            <Link href="/" className="btn-secondary" onClick={onSignIn}>
              Đăng nhập lại
            </Link>
          )}
        </Failure>
      )}
      {state.phase === 'ready' && state.accounts.length === 0 && (
        <div className="py-8 text-center space-y-3" data-testid="capabilities-empty">
          <p className="text-sm font-semibold text-(--text-primary)">
            {page > 1 ? 'Trang này không còn tài khoản nào.' : 'Chưa có tài khoản hãng nào.'}
          </p>
          <p className="text-sm text-(--text-muted)">
            Kết nối tài khoản hãng trong mục Tài khoản hãng; năng lực sẽ hiện ở đây theo từng tài
            khoản và môi trường.
          </p>
          {page > 1 ? (
            <button
              type="button"
              className="btn-secondary"
              disabled={pending}
              onClick={() => load(1)}
            >
              Về trang đầu
            </button>
          ) : (
            <Link href="/settings/carriers" className="btn-secondary">
              Mở Tài khoản hãng
            </Link>
          )}
        </div>
      )}
      {state.phase === 'ready' && state.accounts.length > 0 && (
        <>
          <div className="space-y-6" data-testid="capabilities-list">
            {state.accounts.map((account) => (
              <AccountCapabilities key={account.carrier_account_id} account={account} />
            ))}
          </div>
          <nav aria-label="Phân trang tài khoản" className="flex items-center justify-end gap-2">
            <span className="text-sm text-(--text-muted) tabular-nums">Trang {page}</span>
            <button
              type="button"
              className="btn-secondary"
              disabled={pending || page === 1}
              onClick={() => load(page - 1)}
            >
              Trang trước
            </button>
            <button
              type="button"
              className="btn-secondary"
              disabled={pending || state.accounts.length < state.pageSize}
              onClick={() => load(page + 1)}
            >
              Trang sau
            </button>
          </nav>
        </>
      )}
    </section>
  );
}

const MESSAGE: Record<CapabilityFailure['kind'], string> = {
  forbidden:
    'Bạn không có quyền xem năng lực tài khoản hãng. Liên hệ chủ cửa hàng để được cấp quyền kết nối tài khoản hãng.',
  expired: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để xem năng lực tài khoản hãng.',
  rejected: 'Trang yêu cầu không hợp lệ. Quay về trang đầu để xem lại danh sách.',
  unavailable:
    'Hệ thống tạm thời quá tải nên chưa tải được năng lực. Không có dữ liệu nào thay đổi; thử lại sau ít phút.',
  error:
    'Chưa tải được năng lực của các tài khoản hãng. Không có dữ liệu nào thay đổi; hãy thử lại.',
};

function Failure(props: {
  failure: CapabilityFailure;
  pending: boolean;
  onRetry: () => void;
  onFirst: () => void;
  children?: React.ReactNode;
}) {
  const { failure, pending, onRetry, onFirst, children } = props;
  const kind = failure.kind;
  return (
    <div
      role="alert"
      className="p-4 border border-(--status-risk-border) bg-(--status-risk-bg) rounded-lg text-sm space-y-2"
      data-testid={`capabilities-${kind}`}
    >
      <p className="text-(--status-risk-text)">{MESSAGE[kind]}</p>
      {failure.correlationId && (
        <p className="text-(--text-secondary)">
          Mã tra cứu: <span className="font-mono">{failure.correlationId}</span>
        </p>
      )}
      {children}
      {kind === 'forbidden' && (
        <Link href="/settings/carriers" className="btn-secondary">
          Về trang Hãng vận chuyển
        </Link>
      )}
      {kind === 'rejected' && (
        <button type="button" className="btn-secondary" disabled={pending} onClick={onFirst}>
          Về trang đầu
        </button>
      )}
      {(kind === 'unavailable' || kind === 'error') && (
        <button type="button" className="btn-secondary" disabled={pending} onClick={onRetry}>
          Thử lại
        </button>
      )}
    </div>
  );
}
