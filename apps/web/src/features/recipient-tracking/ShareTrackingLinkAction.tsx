'use client';

import { isBrowserSessionStorageKey } from '@/lib/session-transport';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, Lock, Share2 } from 'lucide-react';
import type { ShipmentTracking } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { Sheet } from '@/components/ui/sheet';
import { CARRIER_LABEL, formatTime } from '../tracking/labels';
import { beginTrackingSession, type TrackingSession } from '../tracking/session-end';
import { isUuid, storedSessionToken, TrackingError } from '../tracking/tracking-api';
import {
  buildRecipientTrackingUrl,
  issueRecipientTrackingLink,
  settleIssueAnswer,
  type IssuedRecipientLink,
} from './recipient-link-api';

type CopyState = 'idle' | 'copied' | 'manual';

type ShareState =
  | { phase: 'confirm' }
  | { phase: 'issuing' }
  | { phase: 'issued'; issued: IssuedRecipientLink; shareUrl: string; copyState: CopyState }
  | { phase: 'error'; error: TrackingError };

export interface ShareTrackingLinkActionProps {
  token: string;
  shipmentId: string;
  carrierCode: ShipmentTracking['carrier_code'];
  trackingCode: string;
  onSessionInvalid: (correlationId: string | null, session: TrackingSession) => boolean;
  disabled?: boolean;
}

const FAILURE_COPY: Record<Exclude<TrackingError['kind'], 'session'>, [string, string]> = {
  session_changed: [
    'Phiên đăng nhập đã thay đổi ở tab khác',
    'Kết quả của phiên trước đã được ẩn. Tải lại trang để tiếp tục bằng phiên hiện tại.',
  ],
  forbidden: [
    'Bạn không có quyền tạo liên kết theo dõi (403)',
    'Cần quyền theo dõi vận đơn và ngoại lệ (shipment:track_exceptions). Chưa có liên kết mới nào được tạo. Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  not_found: [
    'Không tìm thấy vận đơn trong phạm vi được phép',
    'Vận đơn không tồn tại, không thuộc cửa hàng hiện tại hoặc nằm ngoài chi nhánh, kho bạn được xem. Chưa có liên kết mới nào được tạo.',
  ],
  unavailable: [
    'Chưa thể xác nhận việc tạo liên kết theo dõi',
    'Máy chủ tạm gián đoạn hoặc trả về phản hồi không hợp lệ. Một liên kết có thể đã được tạo và các liên kết cũ vẫn có hiệu lực cho đến khi hết hạn. Hãy đóng hộp thoại và chỉ tạo liên kết mới khi bạn chắc chắn cần gửi cho người nhận.',
  ],
};

/**
 * FEAT-RECIP-01 Slice B2: reusable staff share action for issuing and copying a public recipient
 * tracking link. Mounted on SCR-TRACK-01 (/shipments/[id]/tracking) today and built for reuse on
 * future SCR-SHIP-01 (/shipments/:id).
 */
function ShareTrackingLinkActionInner({
  token,
  shipmentId,
  carrierCode,
  trackingCode,
  onSessionInvalid,
  disabled = false,
}: ShareTrackingLinkActionProps) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<ShareState>({ phase: 'confirm' });
  const inputId = useId();
  const noteId = useId();
  const linkInputRef = useRef<HTMLInputElement>(null);
  const sessionInvalidRef = useRef(onSessionInvalid);
  const live = useRef({
    open: false,
    issuing: false,
    request: 0,
    token,
    shipmentId,
    abort: null as AbortController | null,
  });

  useEffect(() => {
    sessionInvalidRef.current = onSessionInvalid;
  }, [onSessionInvalid]);

  const cancelInFlight = useCallback(() => {
    const ref = live.current;
    ref.request += 1;
    ref.issuing = false;
    ref.abort?.abort();
    ref.abort = null;
  }, []);

  // Unmount (including key reset on token/shipment change) aborts any in-flight write and
  // invalidates its sequence so late responses are dropped whole.
  useEffect(() => {
    const ref = live.current;
    return () => {
      ref.open = false;
      cancelInFlight();
    };
  }, [cancelInFlight]);

  // If another tab changes or clears the stored session while this dialog is open, wipe any in-memory
  // link immediately and drop any in-flight issue.
  useEffect(() => {
    if (!open) return;
    const onStorage = (event: StorageEvent) => {
      if (!isBrowserSessionStorageKey(event.key)) return;
      if (storedSessionToken() === token) return;
      cancelInFlight();
      setState({ phase: 'error', error: new TrackingError('session_changed') });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [open, token, cancelInFlight]);

  const close = useCallback(() => {
    live.current.open = false;
    cancelInFlight();
    setOpen(false);
    setState({ phase: 'confirm' });
  }, [cancelInFlight]);

  const openSheet = useCallback(() => {
    if (disabled || !isUuid(shipmentId)) return;
    cancelInFlight();
    live.current.open = true;
    setState({ phase: 'confirm' });
    setOpen(true);
  }, [disabled, shipmentId, cancelInFlight]);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next) openSheet();
      else close();
    },
    [openSheet, close]
  );

  const selectForManualCopy = useCallback(() => {
    const input = linkInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
    try {
      input.setSelectionRange(0, input.value.length);
    } catch {
      // Selection API may not be supported on some synthetic inputs.
    }
  }, []);

  const handleConfirmIssue = useCallback(() => {
    const ref = live.current;
    if (!ref.open || ref.issuing || !isUuid(shipmentId)) return;
    if (storedSessionToken() !== token) {
      setState({ phase: 'error', error: new TrackingError('session_changed') });
      return;
    }

    const seq = ++ref.request;
    const abort = new AbortController();
    const session = beginTrackingSession(token);
    const targetShipment = shipmentId;
    ref.issuing = true;
    ref.abort = abort;
    setState({ phase: 'issuing' });

    const finish = (answer: { issued: IssuedRecipientLink } | { caught: unknown }) => {
      if (
        abort.signal.aborted ||
        seq !== ref.request ||
        !ref.open ||
        ref.token !== token ||
        ref.shipmentId !== targetShipment
      ) {
        return;
      }
      ref.issuing = false;
      ref.abort = null;

      const settled = settleIssueAnswer(answer, session, sessionInvalidRef.current);
      if (settled.kind === 'error') {
        if (settled.error.kind === 'session') {
          ref.open = false;
          setOpen(false);
          setState({ phase: 'confirm' });
          return;
        }
        setState({ phase: 'error', error: settled.error });
        return;
      }

      const shareUrl = buildRecipientTrackingUrl(settled.issued.link.token);
      if (!shareUrl) {
        setState({
          phase: 'error',
          error: new TrackingError('unavailable', settled.issued.correlationId),
        });
        return;
      }
      setState({
        phase: 'issued',
        issued: settled.issued,
        shareUrl,
        copyState: 'idle',
      });
    };

    issueRecipientTrackingLink(token, targetShipment, abort.signal).then(
      (issued) => finish({ issued }),
      (caught: unknown) => finish({ caught })
    );
  }, [token, shipmentId]);

  const handleCopy = useCallback(async () => {
    if (state.phase !== 'issued') return;
    if (storedSessionToken() !== token) {
      cancelInFlight();
      setState({ phase: 'error', error: new TrackingError('session_changed') });
      return;
    }
    const copySeq = live.current.request;
    const urlToCopy = state.shareUrl;
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      try {
        await navigator.clipboard.writeText(urlToCopy);
        if (live.current.request !== copySeq || !live.current.open) return;
        setState((prev) =>
          prev.phase === 'issued' && prev.shareUrl === urlToCopy
            ? { ...prev, copyState: 'copied' }
            : prev
        );
        return;
      } catch {
        // Fall back to accessible manual selection below without claiming clipboard success.
      }
    }
    if (live.current.request !== copySeq || !live.current.open) return;
    setState((prev) =>
      prev.phase === 'issued' && prev.shareUrl === urlToCopy
        ? { ...prev, copyState: 'manual' }
        : prev
    );
    selectForManualCopy();
  }, [state, token, cancelInFlight, selectForManualCopy]);

  const validShipment = isUuid(shipmentId);
  const issuing = state.phase === 'issuing';

  return (
    <>
      <button
        type="button"
        className="btn-secondary"
        aria-haspopup="dialog"
        disabled={disabled || !validShipment}
        onClick={openSheet}
        data-testid="share-recipient-link-trigger"
      >
        <Share2 aria-hidden="true" className="h-4 w-4" />
        Chia sẻ liên kết cho người nhận
      </button>
      <Sheet
        open={open}
        onOpenChange={handleOpenChange}
        title="Chia sẻ liên kết theo dõi"
        variant="command"
      >
        {open ? (
          <div
            className="space-y-4 p-5 text-sm"
            aria-busy={issuing}
            data-testid="share-recipient-link-sheet"
          >
            {(state.phase === 'confirm' || state.phase === 'issuing') && (
              <>
                <dl className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
                  <div>
                    <dt className="text-xs text-(--text-muted)">Hãng vận chuyển</dt>
                    <dd className="font-medium text-(--text-primary)">
                      {CARRIER_LABEL[carrierCode]}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-(--text-muted)">Mã vận đơn</dt>
                    <dd className="font-mono break-all font-medium text-(--text-primary)">
                      {trackingCode}
                    </dd>
                  </div>
                </dl>
                <div className="space-y-2 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-3.5 text-(--text-secondary)">
                  <p>
                    Liên kết công khai có hiệu lực trong{' '}
                    <strong className="font-semibold text-(--text-primary)">14 ngày</strong> và chỉ
                    hiển thị dữ liệu tối thiểu cho người nhận: hãng vận chuyển, mã vận đơn đã che,
                    trạng thái hành trình và các mốc cập nhật chuẩn. Không hiển thị số điện thoại,
                    địa chỉ, tiền thu hộ hay thông tin nội bộ cửa hàng.
                  </p>
                  <p data-testid="share-recipient-link-earlier-note">
                    Mỗi lần tạo sẽ sinh một liên kết mới; các liên kết đã tạo trước đó vẫn tiếp tục
                    có hiệu lực cho đến khi hết hạn.
                  </p>
                </div>
                {issuing && (
                  <p
                    role="status"
                    data-testid="share-recipient-link-issuing"
                    className="text-xs text-(--text-secondary)"
                  >
                    Đang tạo liên kết theo dõi công khai…
                  </p>
                )}
                <div className="flex flex-wrap justify-end gap-2 border-t border-(--border-subtle) pt-4">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={close}
                    data-testid="share-recipient-link-cancel"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={issuing}
                    onClick={handleConfirmIssue}
                    data-testid="share-recipient-link-confirm"
                  >
                    {issuing ? 'Đang tạo liên kết…' : 'Tạo liên kết theo dõi'}
                  </button>
                </div>
              </>
            )}

            {state.phase === 'issued' && (
              <>
                <div
                  role="status"
                  data-testid="share-recipient-link-issued"
                  className="rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-(--status-ok-text)"
                >
                  <p className="font-semibold">Đã tạo liên kết theo dõi cho người nhận</p>
                  <p className="mt-1 text-xs">
                    Liên kết chỉ hiển thị một lần tại đây và không được lưu trên trình duyệt. Hãy
                    sao chép trước khi đóng hộp thoại.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor={inputId} className="block font-semibold text-(--text-primary)">
                    Liên kết theo dõi công khai
                  </label>
                  <input
                    ref={linkInputRef}
                    id={inputId}
                    type="text"
                    readOnly
                    value={state.shareUrl}
                    aria-describedby={noteId}
                    data-testid="share-recipient-link-url"
                    className="modern-input font-mono text-xs"
                    onFocus={(event) => event.currentTarget.select()}
                    onClick={(event) => event.currentTarget.select()}
                  />
                  <p id={noteId} className="text-xs text-(--text-secondary)">
                    Các liên kết đã tạo trước đó vẫn tiếp tục có hiệu lực cho đến khi hết hạn.
                  </p>
                </div>
                {state.copyState === 'copied' && (
                  <p
                    role="status"
                    data-testid="share-recipient-link-copy-status"
                    className="flex items-center gap-1.5 text-xs font-medium text-(--status-ok-text)"
                  >
                    <Check aria-hidden="true" className="h-4 w-4 shrink-0" />
                    Đã sao chép liên kết vào bộ nhớ tạm.
                  </p>
                )}
                {state.copyState === 'manual' && (
                  <div
                    role="status"
                    data-testid="share-recipient-link-copy-manual"
                    className="rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-xs text-(--status-warn-text)"
                  >
                    Trình duyệt không hỗ trợ hoặc đã chặn sao chép tự động. Liên kết đã được chọn
                    sẵn trong ô trên — nhấn Ctrl+C (hoặc Cmd+C) để sao chép thủ công.
                  </div>
                )}
                <dl className="grid gap-x-4 gap-y-2 border-t border-(--border-subtle) pt-3 text-xs sm:grid-cols-2">
                  <div>
                    <dt className="text-(--text-muted)">Hết hạn lúc</dt>
                    <dd className="mt-0.5 font-medium text-(--text-primary)">
                      <time dateTime={state.issued.link.expires_at} className="tabular-nums">
                        {formatTime(state.issued.link.expires_at)}
                      </time>{' '}
                      (giờ Việt Nam)
                    </dd>
                  </div>
                  <div>
                    <dt className="text-(--text-muted)">Mã liên kết</dt>
                    <dd
                      data-testid="share-recipient-link-id"
                      className="mt-0.5 font-mono break-all text-(--text-primary)"
                    >
                      {state.issued.link.link_id}
                    </dd>
                  </div>
                </dl>
                <CorrelationId value={state.issued.correlationId} />
                <div className="flex flex-wrap justify-end gap-2 border-t border-(--border-subtle) pt-4">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={close}
                    data-testid="share-recipient-link-close"
                  >
                    Đóng
                  </button>
                  {state.copyState === 'manual' && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={selectForManualCopy}
                      data-testid="share-recipient-link-select"
                    >
                      Chọn toàn bộ liên kết
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void handleCopy()}
                    data-testid="share-recipient-link-copy"
                  >
                    {state.copyState === 'copied' ? (
                      <Check aria-hidden="true" className="h-4 w-4" />
                    ) : (
                      <Copy aria-hidden="true" className="h-4 w-4" />
                    )}
                    {state.copyState === 'copied' ? 'Đã sao chép' : 'Sao chép liên kết'}
                  </button>
                </div>
              </>
            )}

            {state.phase === 'error' && state.error.kind !== 'session' && (
              <>
                <div
                  role="alert"
                  data-testid={`share-recipient-link-${state.error.kind}`}
                  className="space-y-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-4"
                >
                  <p className="flex items-center gap-2 font-semibold text-(--status-risk-text)">
                    {state.error.kind === 'forbidden' ||
                    state.error.kind === 'not_found' ||
                    state.error.kind === 'session_changed' ? (
                      <Lock aria-hidden="true" className="h-4 w-4 shrink-0" />
                    ) : (
                      <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
                    )}
                    {FAILURE_COPY[state.error.kind][0]}
                  </p>
                  <p className="text-(--text-secondary)">{FAILURE_COPY[state.error.kind][1]}</p>
                  <CorrelationId value={state.error.correlationId} />
                </div>
                <div className="flex flex-wrap justify-end gap-2 border-t border-(--border-subtle) pt-4">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={close}
                    data-testid="share-recipient-link-close"
                  >
                    Đóng
                  </button>
                  {state.error.kind === 'session_changed' && (
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => window.location.reload()}
                      data-testid="share-recipient-link-reload"
                    >
                      Tải lại trang
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        ) : null}
      </Sheet>
    </>
  );
}

/**
 * Keyed by `(token, shipmentId)` so switching sessions or shipments unconditionally unmounts any
 * in-flight POST and wipes any in-memory issued token, even when reused outside SCR-TRACK-01.
 */
export function ShareTrackingLinkAction(props: ShareTrackingLinkActionProps) {
  return <ShareTrackingLinkActionInner key={`${props.token}:${props.shipmentId}`} {...props} />;
}
