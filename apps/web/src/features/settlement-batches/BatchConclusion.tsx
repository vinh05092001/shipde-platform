'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import {
  DecisionDialog,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog';

const REASON = {
  INCOMPLETE: 'Chưa có kết quả so khớp đầy đủ để kết luận.',
  NOT_PROMOTED: 'Lô này chưa được chuyển từ bảng kê đã nhập.',
  PERIOD_CLOSED: 'Kỳ đối soát đã đóng.',
  CONCLUDED: 'Đã kết luận bản đối soát này.',
} as const;
type State =
  | { kind: keyof typeof REASON | 'READY'; importId: string | null }
  | { kind: 'HIDDEN' | 'FAILED' | 'LOADING' };

const BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function BatchConclusion({
  token,
  periodId,
  batchId,
  onSession,
}: {
  token: string;
  periodId: string;
  batchId: string;
  onSession: () => void;
}) {
  const [state, setState] = useState<State>({ kind: 'LOADING' });
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const sendingRef = useRef(false);
  const sessionRef = useRef(onSession);
  const requestRef = useRef<AbortController | null>(null);
  const reasonId = useId();
  const url = `${BASE}/api/v1/audit-periods/${periodId}/settlement-batches/${batchId}`;
  useEffect(() => {
    sessionRef.current = onSession;
  }, [onSession]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(`${url}/conclusion`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: 'no-store',
        });
        if (controller.signal.aborted) return;
        if (res.status === 401) {
          sessionRef.current();
          return;
        }
        if (res.status === 403 || res.status === 404) {
          setState({ kind: 'HIDDEN' });
          return;
        }
        if (!res.ok) throw new Error('Conclusion state unavailable');
        const { data } = await res.json();
        if (controller.signal.aborted) return;
        if (
          !data ||
          (data.state !== 'READY' && !Object.hasOwn(REASON, data.state)) ||
          (data.state === 'NOT_PROMOTED'
            ? data.import_id !== null
            : typeof data.import_id !== 'string' || !UUID.test(data.import_id))
        )
          throw new Error('Invalid conclusion state');
        setState({ kind: data.state, importId: data.import_id });
      } catch {
        if (!controller.signal.aborted) setState({ kind: 'FAILED' });
      }
    })();
    return () => {
      controller.abort();
      requestRef.current?.abort();
    };
  }, [url, token, refresh]);

  async function submit() {
    if (state.kind !== 'READY' || !state.importId || sendingRef.current) return;
    const controller = new AbortController();
    requestRef.current = controller;
    sendingRef.current = true;
    setSending(true);
    setFailed(false);
    try {
      const res = await fetch(`${url}/conclusions/${state.importId}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (res.status === 401) return sessionRef.current();
      if (res.status !== 200 && res.status !== 201) setFailed(true);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) {
        sendingRef.current = false;
        setSending(false);
        setOpen(false);
        setState({ kind: 'LOADING' });
        setRefresh((n) => n + 1);
      }
    }
  }

  if (state.kind === 'HIDDEN' || state.kind === 'LOADING') return null;
  const reason =
    state.kind === 'FAILED'
      ? 'Chưa kiểm tra được. Vui lòng thử lại.'
      : state.kind === 'READY'
        ? null
        : REASON[state.kind];

  return (
    <div className="space-y-2">
      {failed && (
        <p role="alert">Chưa xác nhận được kết luận. Kiểm tra trạng thái trước khi gửi lại.</p>
      )}
      {state.kind !== 'CONCLUDED' && state.kind !== 'FAILED' && (
        <button
          type="button"
          className="btn-secondary"
          disabled={state.kind !== 'READY'}
          aria-describedby={reason ? reasonId : undefined}
          onClick={() => {
            setFailed(false);
            setOpen(true);
          }}
        >
          Kết luận đối soát
        </button>
      )}
      {reason && (
        <p id={reasonId} role="status" className="text-sm text-(--text-secondary)">
          {reason}
        </p>
      )}
      {state.kind === 'FAILED' && (
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            setState({ kind: 'LOADING' });
            setRefresh((n) => n + 1);
          }}
        >
          Thử lại
        </button>
      )}
      {open && state.kind === 'READY' && (
        <DecisionDialog busy={sending} onCancel={() => setOpen(false)}>
          <DialogTitle>Kết luận đối soát</DialogTitle>
          <DialogDescription>
            Ghi nhận các vận đơn đủ điều kiện của bản này. Một vận đơn đã ghi nhận sẽ không bị tính
            lại.
          </DialogDescription>
          <DialogFooter>
            <button
              type="button"
              className="btn-secondary"
              disabled={sending}
              onClick={() => setOpen(false)}
            >
              Hủy
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={sending}
              onClick={() => void submit()}
            >
              {sending ? 'Đang kết luận…' : 'Xác nhận kết luận'}
            </button>
          </DialogFooter>
        </DecisionDialog>
      )}
    </div>
  );
}
