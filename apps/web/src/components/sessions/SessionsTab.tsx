'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import Link from 'next/link';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import { deleteSession, requestSessions } from './session-api';
import {
  AlertCircle,
  Loader2,
  LogOut,
  MonitorSmartphone,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { EmptyState } from '@/components/ui/EmptyState';
import { StatusBadge } from '@/components/ui/StatusBadge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DeviceName,
  RemoteSessions,
  formatDate,
  formatDisplayIp,
  sessionLabel,
} from './SessionList';
export { describeUserAgent, formatDisplayIp, sessionLabel } from './SessionList';

export interface SessionItem {
  session_id: string;
  device_id: string;
  device_model: string | null;
  user_agent: string | null;
  ip_address: string | null;
  status: 'ACTIVE' | 'REVOKED' | 'EXPIRED' | 'INACTIVE';
  last_active_at: string;
  expires_at: string;
  created_at: string;
  is_current: boolean;
}

export interface SessionsTabProps {
  onToast?: (msg: string) => void;
  initialSessions?: SessionItem[];
  initialState?:
    | 'loading'
    | 'empty'
    | 'error'
    | 'forbidden'
    | 'unauthenticated'
    | 'validation'
    | 'success';
  initialErrorMessage?: string;
  initialValidationMessage?: string;
  initialRevokingId?: string | null;
  initialRevokeAllOpen?: boolean;
  initialRevokeAllLoading?: boolean;
  initialIsFetching?: boolean;
  apiUrl?: string;
  authToken?: string;
}

export async function executeFetchSessions(options: {
  baseUrl: string;
  token?: string | null;
  sessions?: SessionItem[];
  isFetching?: boolean;
  isFetchingRef?: React.MutableRefObject<boolean> | { current: boolean };
  setFetchState: (
    state: 'loading' | 'error' | 'forbidden' | 'unauthenticated' | 'validation' | 'success'
  ) => void;
  setSessions: (sessions: SessionItem[]) => void;
  setErrorMessage: (msg: string | null) => void;
  setValidationMessage: (msg: string | null) => void;
  setActionError: (msg: string | null) => void;
  setIsFetching: (fetching: boolean) => void;
}): Promise<{ executed: boolean; locked?: boolean; success?: boolean; error?: string }> {
  const isFetchingNow = Boolean(options.isFetching) || Boolean(options.isFetchingRef?.current);
  if (isFetchingNow) {
    return { executed: false, locked: true };
  }
  if (options.isFetchingRef) {
    options.isFetchingRef.current = true;
  }
  const currentSessions = options.sessions ?? [];
  if (!options.token) {
    if (currentSessions.length === 0) {
      options.setErrorMessage('Vui lòng đăng nhập để tiếp tục.');
      options.setFetchState('unauthenticated');
    } else {
      options.setActionError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
    }
    if (options.isFetchingRef) {
      options.isFetchingRef.current = false;
    }
    return { executed: true, success: false, error: 'UNAUTHENTICATED' };
  }

  try {
    options.setIsFetching(true);
    if (currentSessions.length === 0) {
      options.setFetchState('loading');
    }
    options.setErrorMessage(null);
    options.setValidationMessage(null);
    options.setActionError(null);

    const res = await requestSessions(options.baseUrl, options.token);

    if (res.status === 401) {
      const errJson = await res.json().catch(() => null);
      const errCode = errJson?.error?.code || 'UNAUTHENTICATED';
      const errMsg =
        errCode === 'SESSION_INVALID'
          ? 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại.'
          : 'Vui lòng đăng nhập để tiếp tục.';

      if (currentSessions.length === 0) {
        options.setErrorMessage(errMsg);
        options.setFetchState('unauthenticated');
      } else {
        options.setActionError(errMsg);
      }
      return { executed: true, success: false, error: errCode };
    }

    if (res.status === 403) {
      const errMsg = 'Không có quyền truy cập vào danh sách phiên làm việc.';

      options.setSessions([]);
      options.setErrorMessage(errMsg);
      options.setFetchState('forbidden');
      return { executed: true, success: false, error: 'FORBIDDEN' };
    }

    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      if (errJson?.error?.code === 'VALIDATION_ERROR') {
        options.setValidationMessage('Thông tin lọc phiên không hợp lệ. Hãy kiểm tra và thử lại.');
        options.setFetchState('validation');
        return { executed: true, success: false, error: 'VALIDATION_ERROR' };
      }
      throw new Error('Không thể tải danh sách phiên đăng nhập');
    }

    const data = await res.json();
    options.setSessions(data.data || []);
    options.setFetchState('success');
    return { executed: true, success: true };
  } catch (err: any) {
    options.setErrorMessage('Vui lòng thử lại để cập nhật danh sách thiết bị.');
    options.setFetchState('error');
    return { executed: true, success: false, error: err?.message };
  } finally {
    if (options.isFetchingRef) {
      options.isFetchingRef.current = false;
    }
    options.setIsFetching(false);
  }
}

export async function executeRevokeSession(options: {
  sessionId: string;
  baseUrl: string;
  token?: string | null;
  revokingId: string | null;
  revokingIdRef?: React.MutableRefObject<string | null> | { current: string | null };
  revokeAllLoading: boolean;
  revokeAllLoadingRef?: React.MutableRefObject<boolean> | { current: boolean };
  isFetching: boolean;
  isFetchingRef?: React.MutableRefObject<boolean> | { current: boolean };
  fetchState?: 'loading' | 'error' | 'forbidden' | 'unauthenticated' | 'validation' | 'success';
  setRevokingId: (id: string | null) => void;
  setActionError: (msg: string | null) => void;
  setValidationMessage: (msg: string | null) => void;
  setSessions: React.Dispatch<React.SetStateAction<SessionItem[]>>;
  onToast?: (msg: string) => void;
}): Promise<{ executed: boolean; locked?: boolean; success?: boolean; message?: string }> {
  const isRevokingLocked = options.revokingIdRef
    ? Boolean(options.revokingIdRef.current)
    : Boolean(options.revokingId);
  const isRevokeAllLocked = options.revokeAllLoadingRef
    ? Boolean(options.revokeAllLoadingRef.current)
    : Boolean(options.revokeAllLoading);
  const isFetchLocked = options.isFetchingRef
    ? Boolean(options.isFetchingRef.current)
    : Boolean(options.isFetching);

  if (isRevokingLocked || isRevokeAllLocked || isFetchLocked || options.fetchState === 'loading') {
    return { executed: false, locked: true };
  }
  if (options.revokingIdRef) {
    options.revokingIdRef.current = options.sessionId;
  }
  options.setRevokingId(options.sessionId);
  options.setActionError(null);

  try {
    const res = await deleteSession(options.baseUrl, options.token, options.sessionId);

    if (res.status === 401) {
      const errMsg = 'Phiên làm việc đã hết hạn. Vui lòng đăng nhập lại.';
      options.setActionError(errMsg);
      options.onToast?.('Phiên đăng nhập đã hết hạn');
      return { executed: true, success: false, message: errMsg };
    }

    if (res.status === 403) {
      const errMsg = 'Không có quyền thu hồi phiên làm việc này.';
      options.setActionError(errMsg);
      options.onToast?.('Không có quyền thu hồi phiên làm việc');
      return { executed: true, success: false, message: errMsg };
    }

    const resData = await res.json().catch(() => null);

    if (!res.ok) {
      if (
        resData?.error?.code === 'VALIDATION_ERROR' ||
        resData?.error?.code === 'SESSION_NOT_FOUND'
      ) {
        options.setValidationMessage('Không tìm thấy phiên làm việc. Vui lòng tải lại danh sách.');
      }
      throw new Error('Thu hồi phiên thất bại');
    }

    options.setSessions((prev) =>
      prev.map((s) => (s.session_id === options.sessionId ? { ...s, status: 'REVOKED' } : s))
    );
    const successMsg = 'Đã thu hồi 1 phiên làm việc';
    options.onToast?.(successMsg);
    return { executed: true, success: true, message: successMsg };
  } catch {
    const errMsg = 'Chưa xác nhận được việc thu hồi phiên. Vui lòng thử lại.';
    options.setActionError(errMsg);
    options.onToast?.(errMsg);
    return { executed: true, success: false, message: errMsg };
  } finally {
    if (options.revokingIdRef) {
      options.revokingIdRef.current = null;
    }
    options.setRevokingId(null);
  }
}

export async function executeRevokeAll(options: {
  baseUrl: string;
  token?: string | null;
  includeCurrent: boolean;
  revokeAllLoading: boolean;
  revokeAllLoadingRef?: React.MutableRefObject<boolean> | { current: boolean };
  revokingId: string | null;
  revokingIdRef?: React.MutableRefObject<string | null> | { current: string | null };
  isFetching: boolean;
  isFetchingRef?: React.MutableRefObject<boolean> | { current: boolean };
  fetchState?: 'loading' | 'error' | 'forbidden' | 'unauthenticated' | 'validation' | 'success';
  setRevokeAllLoading: (loading: boolean) => void;
  setActionError: (msg: string | null) => void;
  setSessions: React.Dispatch<React.SetStateAction<SessionItem[]>>;
  setFetchState: (
    state: 'loading' | 'error' | 'forbidden' | 'unauthenticated' | 'validation' | 'success'
  ) => void;
  setRevokeAllOpen: (open: boolean) => void;
  onToast?: (msg: string) => void;
}): Promise<{
  executed: boolean;
  locked?: boolean;
  success?: boolean;
  revokedCount?: number;
  message?: string;
}> {
  const isRevokeAllLocked = options.revokeAllLoadingRef
    ? Boolean(options.revokeAllLoadingRef.current)
    : Boolean(options.revokeAllLoading);
  const isRevokingLocked = options.revokingIdRef
    ? Boolean(options.revokingIdRef.current)
    : Boolean(options.revokingId);
  const isFetchLocked = options.isFetchingRef
    ? Boolean(options.isFetchingRef.current)
    : Boolean(options.isFetching);

  if (isRevokeAllLocked || isRevokingLocked || isFetchLocked || options.fetchState === 'loading') {
    return { executed: false, locked: true };
  }
  if (options.revokeAllLoadingRef) {
    options.revokeAllLoadingRef.current = true;
  }
  options.setRevokeAllLoading(true);
  options.setActionError(null);

  try {
    const res = await fetch(`${options.baseUrl}/api/v1/sessions/revoke-all`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${options.token}`,
        Accept: 'application/json',
      },
      body: JSON.stringify({ include_current: options.includeCurrent }),
    });

    if (res.status === 401) {
      const errMsg = 'Phiên làm việc đã hết hạn. Vui lòng đăng nhập lại.';
      options.setActionError(errMsg);
      options.onToast?.('Phiên đăng nhập đã hết hạn');
      return { executed: true, success: false, message: errMsg };
    }

    if (res.status === 403) {
      const errMsg = 'Không có quyền thực hiện thao tác này.';
      options.setActionError(errMsg);
      options.onToast?.('Không có quyền thu hồi tất cả phiên');
      return { executed: true, success: false, message: errMsg };
    }

    const resData = await res.json().catch(() => null);

    if (!res.ok) {
      throw new Error('Thu hồi tất cả phiên thất bại');
    }

    const count = resData?.revoked_count ?? 0;
    const msg =
      count === 0 ? 'Không có phiên nào cần thu hồi' : `Đã thu hồi ${count} phiên làm việc`;
    options.onToast?.(msg);

    if (count > 0) {
      if (options.includeCurrent) {
        options.setSessions(() => []);
        options.setFetchState('unauthenticated');
      } else {
        options.setSessions((prev) =>
          prev.map((s) => {
            if (!s.is_current && s.status === 'ACTIVE') {
              return { ...s, status: 'REVOKED' };
            }
            return s;
          })
        );
      }
    }
    options.setRevokeAllOpen(false);
    return { executed: true, success: true, revokedCount: count, message: msg };
  } catch {
    const errMsg = 'Chưa xác nhận được việc đăng xuất các thiết bị. Vui lòng thử lại.';
    options.setActionError(errMsg);
    options.onToast?.(errMsg);
    return { executed: true, success: false, message: errMsg };
  } finally {
    if (options.revokeAllLoadingRef) {
      options.revokeAllLoadingRef.current = false;
    }
    options.setRevokeAllLoading(false);
  }
}

export function createSessionHandlers(options: {
  baseUrl: string;
  token?: string | null;
  includeCurrent?: boolean;
  revokeAllIncludeCurrent?: boolean;
  revokingId?: string | null;
  revokingIdRef: React.MutableRefObject<string | null> | { current: string | null };
  revokeAllLoading?: boolean;
  revokeAllLoadingRef: React.MutableRefObject<boolean> | { current: boolean };
  isFetching?: boolean;
  isFetchingRef: React.MutableRefObject<boolean> | { current: boolean };
  fetchState?: 'loading' | 'error' | 'forbidden' | 'unauthenticated' | 'validation' | 'success';
  setRevokingId: (id: string | null) => void;
  setRevokeAllLoading: (loading: boolean) => void;
  setActionError: (msg: string | null) => void;
  setValidationMessage: (msg: string | null) => void;
  setSessions: React.Dispatch<React.SetStateAction<SessionItem[]>>;
  setFetchState: (
    state: 'loading' | 'error' | 'forbidden' | 'unauthenticated' | 'validation' | 'success'
  ) => void;
  setRevokeAllOpen: (open: boolean) => void;
  onToast?: (msg: string) => void;
}) {
  const handleRevoke = async (sessionId: string) => {
    return await executeRevokeSession({
      sessionId,
      baseUrl: options.baseUrl,
      token: options.token,
      revokingId: options.revokingId ?? options.revokingIdRef.current,
      revokingIdRef: options.revokingIdRef,
      revokeAllLoading: options.revokeAllLoading ?? options.revokeAllLoadingRef.current,
      revokeAllLoadingRef: options.revokeAllLoadingRef,
      isFetching: options.isFetching ?? options.isFetchingRef.current,
      isFetchingRef: options.isFetchingRef,
      fetchState: options.fetchState,
      setRevokingId: options.setRevokingId,
      setActionError: options.setActionError,
      setValidationMessage: options.setValidationMessage,
      setSessions: options.setSessions,
      onToast: options.onToast,
    });
  };

  const handleRevokeAll = async () => {
    return await executeRevokeAll({
      baseUrl: options.baseUrl,
      token: options.token,
      includeCurrent: options.includeCurrent ?? options.revokeAllIncludeCurrent ?? false,
      revokeAllLoading: options.revokeAllLoading ?? options.revokeAllLoadingRef.current,
      revokeAllLoadingRef: options.revokeAllLoadingRef,
      revokingId: options.revokingId ?? options.revokingIdRef.current,
      revokingIdRef: options.revokingIdRef,
      isFetching: options.isFetching ?? options.isFetchingRef.current,
      isFetchingRef: options.isFetchingRef,
      fetchState: options.fetchState,
      setRevokeAllLoading: options.setRevokeAllLoading,
      setActionError: options.setActionError,
      setSessions: options.setSessions,
      setFetchState: options.setFetchState,
      setRevokeAllOpen: options.setRevokeAllOpen,
      onToast: options.onToast,
    });
  };

  return { handleRevoke, handleRevokeAll };
}

export function SessionsTab({
  onToast,
  initialSessions,
  initialState,
  initialErrorMessage,
  initialValidationMessage,
  initialRevokingId,
  initialRevokeAllOpen,
  initialRevokeAllLoading,
  initialIsFetching,
  apiUrl,
  authToken,
}: SessionsTabProps) {
  const { token: contextToken, logout } = useAuth();
  const token = authToken !== undefined ? authToken : contextToken;

  const [fetchState, setFetchState] = useState<
    'loading' | 'error' | 'forbidden' | 'unauthenticated' | 'validation' | 'success'
  >(initialState === 'empty' ? 'success' : (initialState ?? 'loading'));
  const [sessions, setSessions] = useState<SessionItem[]>(initialSessions ?? []);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialErrorMessage ?? null);
  const [validationMessage, setValidationMessage] = useState<string | null>(
    initialValidationMessage ?? null
  );
  const recoveryToken = useRef<string | null>(null);
  const setSessionFetchState = useCallback(
    (state: typeof fetchState) => {
      if (state === 'unauthenticated') {
        recoveryToken.current = token;
      }
      setFetchState(state);
    },
    [token]
  );

  const [isFetching, setIsFetching] = useState(initialIsFetching ?? false);
  const isFetchingRef = useRef(initialIsFetching ?? false);
  const sessionsRef = useRef(sessions);
  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  const [revokingId, setRevokingId] = useState<string | null>(initialRevokingId ?? null);
  const revokingIdRef = useRef<string | null>(initialRevokingId ?? null);
  const [revokeAllOpen, setRevokeAllOpen] = useState(initialRevokeAllOpen ?? false);
  const [revokeAllLoading, setRevokeAllLoading] = useState(initialRevokeAllLoading ?? false);
  const revokeAllLoadingRef = useRef<boolean>(initialRevokeAllLoading ?? false);
  const [revokeAllIncludeCurrent, setRevokeAllIncludeCurrent] = useState(false);
  const [selectedSession, setSelectedSession] = useState<SessionItem | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    revokingIdRef.current = revokingId;
  }, [revokingId]);
  useEffect(() => {
    revokeAllLoadingRef.current = revokeAllLoading;
  }, [revokeAllLoading]);
  useEffect(() => {
    isFetchingRef.current = isFetching;
  }, [isFetching]);

  const baseUrl = apiUrl || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

  const fetchSessions = useCallback(async () => {
    if (isFetchingRef.current) return;
    await executeFetchSessions({
      baseUrl,
      token,
      sessions: sessionsRef.current,
      isFetching: isFetchingRef.current,
      isFetchingRef,
      setFetchState: setSessionFetchState,
      setSessions,
      setErrorMessage,
      setValidationMessage,
      setActionError,
      setIsFetching,
    });
  }, [baseUrl, token, setSessionFetchState]);

  useEffect(() => {
    if (!initialSessions && !initialState) {
      void fetchSessions();
    }
  }, [fetchSessions, initialSessions, initialState]);

  const handleRevoke = async (sessionId: string) => {
    return await executeRevokeSession({
      sessionId,
      baseUrl,
      token,
      revokingId,
      revokingIdRef,
      revokeAllLoading,
      revokeAllLoadingRef,
      isFetching,
      isFetchingRef,
      fetchState,
      setRevokingId,
      setActionError,
      setValidationMessage,
      setSessions,
      onToast,
    });
  };

  const handleRevokeAll = async () => {
    return await executeRevokeAll({
      baseUrl,
      token,
      includeCurrent: revokeAllIncludeCurrent,
      revokeAllLoading,
      revokeAllLoadingRef,
      revokingId,
      revokingIdRef,
      isFetching,
      isFetchingRef,
      fetchState,
      setRevokeAllLoading,
      setActionError,
      setSessions,
      setFetchState: setSessionFetchState,
      setRevokeAllOpen,
      onToast,
    });
  };

  const current = sessions.find((s) => s.is_current);
  const remote = sessions.filter((s) => !s.is_current);
  const activeCount = remote.filter((s) => s.status === 'ACTIVE').length;
  const canViewDevices = fetchState !== 'forbidden' && fetchState !== 'unauthenticated';
  const busy =
    isFetching ||
    fetchState === 'loading' ||
    !canViewDevices ||
    revokeAllLoading ||
    revokingId !== null;
  const dialogOpen = revokeAllOpen || selectedSession !== null;
  const closeDialog = () => {
    if (revokingIdRef.current || revokeAllLoadingRef.current) return;
    setSelectedSession(null);
    setRevokeAllOpen(false);
    setRevokeAllIncludeCurrent(false);
    setActionError(null);
  };
  const retry = (
    <button
      type="button"
      className="btn-secondary"
      data-testid="retry-fetch-button"
      disabled={isFetching}
      onClick={() => void fetchSessions()}
    >
      {isFetching ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
      {isFetching ? 'Đang thử lại...' : 'Thử lại'}
    </button>
  );
  return (
    <div className="console-stack" data-testid="sessions-manager">
      <PageHeader
        icon={MonitorSmartphone}
        title="Phiên đăng nhập"
        description="Kiểm tra thiết bị đã đăng nhập và thu hồi phiên bạn không nhận ra."
        secondaryActions={
          canViewDevices &&
          (activeCount > 0 || fetchState === 'loading') && (
            <button
              type="button"
              data-testid="revoke-all-button"
              disabled={busy}
              className="btn-danger"
              onClick={() => {
                setActionError(null);
                setRevokeAllIncludeCurrent(false);
                setRevokeAllOpen(true);
              }}
            >
              <LogOut size={16} aria-hidden="true" /> Đăng xuất các phiên khác
              {activeCount > 0 && ` (${activeCount})`}
            </button>
          )
        }
      />
      {actionError && !dialogOpen && (
        <div
          data-testid="action-error-alert"
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg bg-(--status-risk-bg) p-3 text-(--status-risk-text)"
        >
          {actionError}
          <button type="button" className="btn-secondary" onClick={() => setActionError(null)}>
            Đóng
          </button>
        </div>
      )}
      {validationMessage && (
        <EmptyState
          kind="error"
          testId="validation-alert"
          title="Không thể xác minh phiên"
          description={validationMessage}
          action={retry}
        />
      )}
      {fetchState === 'forbidden' && (
        <div role="alert" data-testid="forbidden-alert">
          <EmptyState
            kind="forbidden"
            title="Không có quyền truy cập"
            description="Hãy liên hệ quản trị viên để kiểm tra quyền xem các thiết bị đăng nhập."
            action={retry}
          />
        </div>
      )}
      {fetchState === 'unauthenticated' && (
        <div role="alert" data-testid="unauthenticated-alert">
          <EmptyState
            kind="forbidden"
            title="Phiên đăng nhập hết hạn hoặc không hợp lệ"
            description={errorMessage || 'Vui lòng đăng nhập lại để quản lý các thiết bị của bạn.'}
            action={
              <Link
                href="/"
                prefetch={false}
                onClick={() => {
                  if (
                    contextToken &&
                    recoveryToken.current === contextToken &&
                    localStorage.getItem('shipde_session_ref') === contextToken
                  ) {
                    logout();
                  }
                }}
                onNavigate={(event) => {
                  // Hydrate the root from storage, which may hold a newer sign-in from another tab.
                  event.preventDefault();
                  window.location.assign('/');
                }}
                data-testid="login-recovery-button"
                className="btn-primary inline-flex min-h-10 items-center justify-center rounded-lg px-4 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                Đăng nhập lại
              </Link>
            }
          />
        </div>
      )}
      {fetchState === 'error' && (
        <EmptyState
          kind="error"
          testId="error-alert"
          title="Chưa tải được danh sách phiên"
          description={errorMessage}
          action={retry}
        />
      )}
      {fetchState === 'loading' && sessions.length === 0 && (
        <SectionCard title="Thiết bị đăng nhập">
          <div
            role="status"
            aria-label="Đang tải danh sách thiết bị"
            aria-busy="true"
            data-testid="sessions-loading-skeleton"
            className="animate-pulse space-y-3"
          >
            <div className="h-5 w-1/3 rounded bg-muted" />
            <div className="h-4 w-2/3 rounded bg-muted" />
          </div>
        </SectionCard>
      )}
      {canViewDevices && (sessions.length > 0 || fetchState === 'success') && (
        <>
          <SectionCard
            title="Thiết bị hiện tại"
            testId="current-session-card"
            actions={current && <StatusBadge tone="ok" icon={ShieldCheck} label="Thiết bị này" />}
          >
            {current ? (
              <div className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm">
                <DeviceName session={current} />
                <dl className="flex flex-wrap gap-x-6 gap-y-2">
                  {formatDisplayIp(current.ip_address) && (
                    <div>
                      <dt className="text-meta text-(--text-secondary)">Địa chỉ IP</dt>
                      <dd className="font-mono break-all">{formatDisplayIp(current.ip_address)}</dd>
                    </div>
                  )}
                  <div>
                    <dt className="text-meta text-(--text-secondary)">Đăng nhập</dt>
                    <dd className="tabular-nums">{formatDate(current.created_at)}</dd>
                  </div>
                  <div>
                    <dt className="text-meta text-(--text-secondary)">Hoạt động gần nhất</dt>
                    <dd className="tabular-nums">{formatDate(current.last_active_at)}</dd>
                  </div>
                </dl>
              </div>
            ) : (
              <p>Chưa xác định thiết bị hiện tại</p>
            )}
          </SectionCard>
          <RemoteSessions
            sessions={remote}
            busy={busy}
            revokingId={revokingId}
            onRefresh={() => void fetchSessions()}
            onRevoke={(s) => {
              setActionError(null);
              setSelectedSession(s);
            }}
          />
        </>
      )}
      <Dialog
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
      >
        <DialogContent
          size="sm"
          showCloseButton={false}
          data-testid={selectedSession ? 'revoke-session-dialog' : 'revoke-all-dialog'}
        >
          <DialogHeader>
            <DialogTitle>
              {selectedSession ? 'Thu hồi phiên đăng nhập' : 'Đăng xuất các phiên khác'}
            </DialogTitle>
            <DialogDescription>
              {selectedSession
                ? `Thiết bị ${sessionLabel(selectedSession)} sẽ phải đăng nhập lại.`
                : `${activeCount} phiên trên thiết bị khác sẽ bị thu hồi.`}
            </DialogDescription>
            <button
              type="button"
              className="absolute right-3 top-3 grid size-9 place-items-center rounded-lg"
              aria-label="Đóng hộp thoại xác nhận"
              disabled={busy}
              onClick={closeDialog}
            >
              <X size={16} />
            </button>
          </DialogHeader>
          {!selectedSession && (
            <label className="flex items-center gap-2 px-5 py-4 text-sm">
              <input
                type="checkbox"
                data-testid="include-current-checkbox"
                checked={revokeAllIncludeCurrent}
                disabled={busy}
                onChange={(e) => setRevokeAllIncludeCurrent(e.target.checked)}
              />
              Đăng xuất cả thiết bị hiện tại
            </label>
          )}
          {actionError && (
            <div
              role="alert"
              className="flex items-center gap-2 px-5 py-3 text-(--status-risk-text)"
            >
              <AlertCircle size={16} />
              {actionError}
            </div>
          )}
          <DialogFooter>
            <button type="button" className="btn-secondary" disabled={busy} onClick={closeDialog}>
              Hủy
            </button>
            <button
              type="button"
              className="btn-danger"
              data-testid={selectedSession ? 'confirm-revoke-button' : 'confirm-revoke-all-button'}
              disabled={busy}
              onClick={async () => {
                if (selectedSession) {
                  const result = await handleRevoke(selectedSession.session_id);
                  if (result.success) setSelectedSession(null);
                } else {
                  await handleRevokeAll();
                }
              }}
            >
              {busy && <Loader2 size={16} className="animate-spin" />}
              {selectedSession
                ? 'Thu hồi phiên'
                : revokeAllIncludeCurrent
                  ? 'Đăng xuất mọi thiết bị'
                  : 'Đăng xuất các phiên khác'}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
