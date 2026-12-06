'use client';

import Link from 'next/link';
import React, { useLayoutEffect, useRef, useState } from 'react';
import { Copy, Eye, EyeOff, KeyRound, RefreshCw, ShieldAlert } from 'lucide-react';
import { useDialogFocus } from '../catalog/useDialogFocus';
import { ownerEpoch, stillOwns } from '@/features/claim-policies/session-request';
import {
  DEFAULT_OVERLAP_SECONDS,
  MAX_OVERLAP_SECONDS,
  newWebhookRequestId,
  newWebhookRotateKey,
  revealWebhookSecret,
  rotateWebhookSecret,
  type CarrierWebhookSecret,
  type WebhookSecretFailure,
  type WebhookSecretOperation,
} from './api';
import {
  failureText,
  formatOverlapDuration,
  formatOverlapSummary,
  formatRotatedAt,
  MASKED_SECRET_PLACEHOLDER,
  OVERLAP_PRESETS,
  parseOverlapInput,
} from './labels';

export interface WebhookSecretDialogProps {
  account: { id: string; carrier: string; alias: string };
  token: string | null;
  shopId: string | null;
  onDismiss: () => void;
  onForbidden: (token: string | null) => void;
  onAccountChanged: () => void;
  onSignIn: () => void;
}

interface EphemeralSecret {
  scopeKey: string;
  secret: CarrierWebhookSecret;
  correlationId: string;
  source: WebhookSecretOperation;
  visible: boolean;
}

interface FrozenRotate {
  scopeKey: string;
  accountId: string;
  shopId: string | null;
  token: string | null;
  overlapSeconds: number;
  key: string;
  requestId: string;
}

interface DialogFailure {
  scopeKey: string;
  operation: WebhookSecretOperation;
  kind: WebhookSecretFailure;
  correlationId: string;
  afterUnknown: boolean;
}

const ALERT_CLASS =
  'rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm space-y-2';
const WARN_CLASS =
  'rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-sm space-y-2';
const OK_CLASS =
  'rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-sm space-y-1';

/**
 * FEAT-TRK-01 Slice B (AC-TRK-01-07): owner dialog for revealing the current derived webhook
 * signing secret and confirming rotation with bounded overlap (`0..86400s`).
 *
 * Security invariants:
 * - Secret value stays masked until deliberate reveal and lives only in ephemeral component state.
 * - Never written to localStorage/sessionStorage, URL, console, telemetry or DOM attributes while masked.
 * - Aborts in-flight requests and discards all ephemeral state and pending rotation retry keys on
 *   close, unmount, or any session/shop/account change.
 */
export function WebhookSecretDialog(props: WebhookSecretDialogProps) {
  const { account, token, shopId, onDismiss, onForbidden, onAccountChanged, onSignIn } = props;
  const scopeKey = `${shopId ?? ''}:${token ?? ''}:${account.id.toLowerCase()}`;
  const [epoch] = useState(ownerEpoch);
  const currentSession = () =>
    Boolean(token && shopId && stillOwns({ token, merchantId: shopId }, epoch));

  const [ephemeralRaw, setEphemeralRaw] = useState<EphemeralSecret | null>(null);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [showRotate, setShowRotate] = useState(false);
  const [overlapText, setOverlapText] = useState(String(DEFAULT_OVERLAP_SECONDS));
  const [overlapError, setOverlapError] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [frozenRaw, setFrozenRaw] = useState<FrozenRotate | null>(null);
  const [uncertainScope, setUncertainScope] = useState<string | null>(null);
  const [busyOp, setBusyOp] = useState<{ scopeKey: string; op: WebhookSecretOperation } | null>(
    null
  );
  const [failureRaw, setFailureRaw] = useState<DialogFailure | null>(null);

  const live = useRef({
    mounted: true,
    scopeKey,
    token,
    shopId,
    accountId: account.id,
    generation: 0,
    busy: false,
    abort: null as AbortController | null,
  });

  useLayoutEffect(() => {
    const ref = live.current;
    ref.mounted = true;
    ref.scopeKey = scopeKey;
    ref.token = token;
    ref.shopId = shopId;
    ref.accountId = account.id;
    return () => {
      ref.mounted = false;
      ref.generation += 1;
      ref.busy = false;
      ref.abort?.abort();
      ref.abort = null;
    };
  }, [scopeKey, token, shopId, account.id]);

  // Scope-bound views: if session/shop/account ever changes without remounting, stale state vanishes immediately.
  const ephemeral = ephemeralRaw?.scopeKey === scopeKey ? ephemeralRaw : null;
  const frozen = frozenRaw?.scopeKey === scopeKey ? frozenRaw : null;
  const failure = failureRaw?.scopeKey === scopeKey ? failureRaw : null;
  const uncertain = uncertainScope === scopeKey;
  const busy = busyOp?.scopeKey === scopeKey ? busyOp.op : null;

  const dismiss = () => {
    const ref = live.current;
    ref.generation += 1;
    ref.busy = false;
    ref.abort?.abort();
    ref.abort = null;
    setEphemeralRaw(null);
    setFrozenRaw(null);
    setUncertainScope(null);
    setFailureRaw(null);
    setCopyStatus('idle');
    setBusyOp(null);
    onDismiss();
  };

  const dialogRef = useDialogFocus(true, dismiss);

  const isStale = (generation: number, expectedScope: string) => {
    const ref = live.current;
    return (
      !ref.mounted ||
      ref.generation !== generation ||
      ref.scopeKey !== expectedScope ||
      !currentSession()
    );
  };

  const handleReveal = async () => {
    const ref = live.current;
    if (ref.busy || !token || authorizationBlocked || !currentSession()) return;
    ref.abort?.abort();
    const abort = new AbortController();
    const generation = ++ref.generation;
    const ownerScope = scopeKey;
    const ownerToken = token;
    const targetAccountId = account.id;
    ref.abort = abort;
    ref.busy = true;
    setBusyOp({ scopeKey: ownerScope, op: 'reveal' });
    setFailureRaw(null);
    setCopyStatus('idle');

    const result = await revealWebhookSecret(ownerToken, targetAccountId, abort.signal);
    if (isStale(generation, ownerScope) || !result) {
      if (ref.generation === generation) {
        ref.busy = false;
        setBusyOp(null);
      }
      return;
    }
    ref.busy = false;
    ref.abort = null;
    setBusyOp(null);

    if (result.ok) {
      setEphemeralRaw({
        scopeKey: ownerScope,
        secret: result.secret,
        correlationId: result.correlationId,
        source: 'reveal',
        visible: true,
      });
      setFailureRaw(null);
      return;
    }

    setEphemeralRaw(null);
    if (result.failure === 'forbidden') {
      setFrozenRaw(null);
      onForbidden(ownerToken);
    } else if (result.failure === 'fresh_mfa' || result.failure === 'expired') {
      setFrozenRaw(null);
    } else if (result.failure === 'not_found' || result.failure === 'state_conflict') {
      setFrozenRaw(null);
      onAccountChanged();
    }
    setFailureRaw({
      scopeKey: ownerScope,
      operation: 'reveal',
      kind: result.failure,
      correlationId: result.correlationId,
      afterUnknown: false,
    });
  };

  const handleRotateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const ref = live.current;
    if (ref.busy || !token || authorizationBlocked || !currentSession()) return;

    let command = frozen;
    const replaying = command !== null;
    if (command) {
      // Defensive live scope check before replaying a frozen uncertain rotation command.
      if (
        command.accountId !== account.id ||
        command.shopId !== shopId ||
        command.token !== token
      ) {
        setFrozenRaw(null);
        return;
      }
    } else {
      const parsed = parseOverlapInput(overlapText);
      if (!parsed.ok) {
        setOverlapError(parsed.message);
        document.getElementById('webhook-overlap-seconds')?.focus();
        return;
      }
      if (!acknowledged) return;
      command = {
        scopeKey,
        accountId: account.id,
        shopId,
        token,
        overlapSeconds: parsed.seconds,
        key: newWebhookRotateKey(),
        requestId: newWebhookRequestId(),
      };
    }

    ref.abort?.abort();
    const abort = new AbortController();
    const generation = ++ref.generation;
    const ownerScope = scopeKey;
    const ownerToken = token;
    ref.abort = abort;
    ref.busy = true;
    setOverlapError(null);
    setFailureRaw(null);
    setCopyStatus('idle');
    setEphemeralRaw(null);
    setFrozenRaw(command);
    setBusyOp({ scopeKey: ownerScope, op: 'rotate' });

    const result = await rotateWebhookSecret(
      ownerToken,
      command.accountId,
      {
        key: command.key,
        overlapSeconds: command.overlapSeconds,
        requestId: command.requestId,
      },
      abort.signal
    );

    if (isStale(generation, ownerScope) || !result) {
      if (ref.generation === generation) {
        ref.busy = false;
        setBusyOp(null);
      }
      return;
    }
    ref.busy = false;
    ref.abort = null;
    setBusyOp(null);

    if (result.ok) {
      setFrozenRaw(null);
      setUncertainScope(null);
      setAcknowledged(false);
      setShowRotate(false);
      setFailureRaw(null);
      // Keep the newly rotated value masked until deliberate reveal so post-rotate success is safe.
      setEphemeralRaw({
        scopeKey: ownerScope,
        secret: result.secret,
        correlationId: result.correlationId,
        source: 'rotate',
        visible: false,
      });
      return;
    }

    if (result.failure === 'unknown') {
      setUncertainScope(ownerScope);
      setFailureRaw({
        scopeKey: ownerScope,
        operation: 'rotate',
        kind: 'unknown',
        correlationId: result.correlationId,
        afterUnknown: false,
      });
      return;
    }

    // A rejected replay cannot establish the outcome of the original send.
    if (!replaying) setFrozenRaw(null);
    if (
      result.failure === 'forbidden' ||
      result.failure === 'fresh_mfa' ||
      result.failure === 'expired'
    ) {
      setEphemeralRaw(null);
    }
    if (result.failure === 'forbidden') onForbidden(ownerToken);
    if (result.failure === 'not_found' || result.failure === 'state_conflict') onAccountChanged();
    setFailureRaw({
      scopeKey: ownerScope,
      operation: 'rotate',
      kind: result.failure,
      correlationId: result.correlationId,
      afterUnknown: uncertain || replaying,
    });
  };

  const handleCopy = async () => {
    if (!ephemeral || busy !== null || !currentSession()) return;
    const generation = ++live.current.generation;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        setCopyStatus('failed');
        return;
      }
      await navigator.clipboard.writeText(ephemeral.secret.secret);
      if (!isStale(generation, scopeKey)) setCopyStatus('copied');
    } catch {
      if (!isStale(generation, scopeKey)) setCopyStatus('failed');
    }
  };

  const toggleVisible = () => {
    if (!currentSession()) return dismiss();
    setEphemeralRaw((prev) =>
      prev && prev.scopeKey === scopeKey ? { ...prev, visible: !prev.visible } : prev
    );
  };

  const clearEphemeral = () => {
    live.current.generation += 1;
    setEphemeralRaw(null);
    setCopyStatus('idle');
  };

  const parsedOverlap = parseOverlapInput(overlapText);
  const forbidden = failure?.kind === 'forbidden';
  const needsMfaStepUp = failure?.kind === 'fresh_mfa';
  const needsSignIn = failure?.kind === 'expired' || needsMfaStepUp;
  const authorizationBlocked = forbidden || needsSignIn;
  const rotateLocked = busy !== null || frozen !== null || authorizationBlocked;
  const titleName =
    account.carrier && account.alias
      ? `${account.carrier} · ${account.alias}`
      : account.carrier || account.alias;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="webhook-secret-dialog-title"
      aria-describedby="webhook-secret-dialog-desc"
      className="fixed inset-0 z-50 flex items-center justify-center bg-(--text-primary)/50 p-4"
      data-testid="webhook-secret-dialog"
    >
      <div className="max-h-full w-full max-w-xl overflow-y-auto rounded-xl border border-(--border-subtle) bg-(--bg-card) p-5 text-(--text-primary) space-y-4">
        <div className="flex items-start justify-between gap-3 border-b border-(--border-subtle) pb-3">
          <div className="min-w-0 space-y-1">
            <h2
              id="webhook-secret-dialog-title"
              className="flex items-start gap-2 text-base font-bold break-words"
            >
              <KeyRound className="mt-1 h-4 w-4 shrink-0 text-(--primary)" aria-hidden="true" />
              <span>Bí mật webhook · {titleName}</span>
            </h2>
            <p id="webhook-secret-dialog-desc" className="text-sm text-(--text-secondary)">
              Khóa HMAC-SHA256 xác thực webhook của hãng. Chủ cửa hàng cần xác thực hai yếu tố gần
              đây để xem hoặc xoay khóa.
            </p>
          </div>
          <button type="button" className="btn-secondary shrink-0" onClick={dismiss}>
            Đóng
          </button>
        </div>

        {/* Safe post-rotation confirmation banner (no secret value in status text) */}
        {ephemeral?.source === 'rotate' && (
          <div role="status" className={OK_CLASS} data-testid="webhook-secret-rotate-success">
            <p className="font-semibold text-(--status-ok-text)">
              Đã xoay bí mật webhook sang phiên bản{' '}
              <span className="font-mono tabular-nums">{ephemeral.secret.signature_prefix}</span>.
            </p>
            <p className="text-(--text-secondary)">{formatOverlapSummary(ephemeral.secret)}</p>
            <p className="text-(--text-secondary)">
              Mã tra cứu: <span className="font-mono break-all">{ephemeral.correlationId}</span>
            </p>
          </div>
        )}

        {/* Secret panel: always masked until deliberate reveal, ephemeral in memory */}
        {!showRotate && (
          <section
            aria-label="Khóa bí mật webhook hiện tại"
            className="rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-4 space-y-3"
            data-testid="webhook-secret-panel"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-(--text-primary)">
                Giá trị khóa ký (Hex 64 ký tự / 32 byte)
              </span>
              {ephemeral ? (
                <span className="badge-ok font-mono tabular-nums">
                  Phiên bản {ephemeral.secret.signature_prefix}
                </span>
              ) : (
                <span className="badge-info">Đang ẩn</span>
              )}
            </div>

            <div
              className="rounded-lg border border-(--border-subtle) bg-(--bg-card) p-3"
              data-testid="webhook-secret-value-box"
            >
              {ephemeral?.visible ? (
                <code
                  className="block font-mono text-xs break-all select-all text-(--text-primary)"
                  data-testid="webhook-secret-revealed-value"
                >
                  {ephemeral.secret.secret}
                </code>
              ) : (
                <p
                  className="font-mono text-xs tracking-wider break-all text-(--text-secondary)"
                  data-testid="webhook-secret-masked-value"
                >
                  {MASKED_SECRET_PLACEHOLDER}
                </p>
              )}
            </div>

            {ephemeral ? (
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-sm text-(--text-secondary)">
                <div>
                  <dt className="text-(--text-secondary) font-medium">Tiền tố chữ ký</dt>
                  <dd className="font-mono text-(--text-primary) tabular-nums">
                    {ephemeral.secret.signature_prefix}=&lt;hmac_sha256_hex&gt;
                  </dd>
                </div>
                <div>
                  <dt className="text-(--text-secondary) font-medium">Lần xoay gần nhất</dt>
                  <dd className="tabular-nums text-(--text-primary)">
                    {formatRotatedAt(ephemeral.secret.rotated_at)}
                  </dd>
                </div>
                {ephemeral.source === 'reveal' && (
                  <>
                    <div className="sm:col-span-2">
                      <dt className="text-(--text-secondary) font-medium">Chuyển tiếp khóa cũ</dt>
                      <dd className="text-(--text-primary)">
                        {formatOverlapSummary(ephemeral.secret)}
                      </dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-(--text-secondary) font-medium">Mã tra cứu</dt>
                      <dd className="font-mono text-(--text-primary) break-all">
                        {ephemeral.correlationId}
                      </dd>
                    </div>
                  </>
                )}
              </dl>
            ) : (
              <p className="text-sm text-(--text-secondary)">
                Khóa chỉ hiện khi bạn chọn xem. Đóng hộp thoại hoặc đổi phiên sẽ xóa khóa khỏi màn
                hình.
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              {!ephemeral ? (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy !== null || authorizationBlocked}
                  aria-busy={busy === 'reveal'}
                  data-testid="webhook-secret-reveal-btn"
                  onClick={() => void handleReveal()}
                >
                  <Eye className="h-4 w-4" aria-hidden="true" />
                  <span>{busy === 'reveal' ? 'Đang lấy bí mật…' : 'Hiện bí mật hiện tại'}</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy !== null}
                    data-testid="webhook-secret-toggle-visibility-btn"
                    onClick={toggleVisible}
                  >
                    {ephemeral.visible ? (
                      <>
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                        <span>Ẩn giá trị bí mật</span>
                      </>
                    ) : (
                      <>
                        <Eye className="h-4 w-4" aria-hidden="true" />
                        <span>Hiện giá trị bí mật</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy !== null}
                    data-testid="webhook-secret-copy-btn"
                    onClick={() => void handleCopy()}
                  >
                    <Copy className="h-4 w-4" aria-hidden="true" />
                    <span>Sao chép bí mật</span>
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy !== null}
                    data-testid="webhook-secret-clear-btn"
                    onClick={clearEphemeral}
                  >
                    Xóa khỏi màn hình
                  </button>
                </>
              )}
              {!showRotate && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy !== null || authorizationBlocked}
                  data-testid="webhook-secret-open-rotate-btn"
                  onClick={() => {
                    setShowRotate(true);
                    clearEphemeral();
                    setFailureRaw(null);
                  }}
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  <span>Xoay bí mật webhook</span>
                </button>
              )}
            </div>

            {copyStatus === 'copied' && (
              <p
                role="status"
                className="text-sm font-medium text-(--status-ok-text)"
                data-testid="webhook-secret-copy-status"
              >
                Đã sao chép bí mật webhook vào khay nhớ tạm.
              </p>
            )}
            {copyStatus === 'failed' && (
              <p
                role="status"
                className="text-sm text-(--status-warn-text)"
                data-testid="webhook-secret-copy-status"
              >
                Không thể sao chép tự động vào khay nhớ tạm. Hãy bấm Hiện giá trị bí mật để chọn thủ
                công.
              </p>
            )}
          </section>
        )}

        {/* Rotation confirmation form with bounded overlap */}
        {showRotate && (
          <form
            noValidate
            onSubmit={handleRotateSubmit}
            className="rounded-lg border border-(--border-strong) bg-(--bg-card) p-4 space-y-4"
            data-testid="webhook-secret-rotate-form"
          >
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-(--text-primary)">
                Xác nhận xoay bí mật webhook
              </h3>
              <p className="text-sm text-(--text-secondary)">
                Khóa mới có hiệu lực ngay cho <strong className="break-words">{titleName}</strong>.{' '}
                Chọn thời gian giữ khóa cũ từ <span className="font-mono tabular-nums">0</span> đến{' '}
                <span className="font-mono tabular-nums">
                  {MAX_OVERLAP_SECONDS.toLocaleString('vi-VN')}
                </span>{' '}
                giây.
              </p>
            </div>

            <div className="space-y-2">
              <span className="block text-sm font-semibold text-(--text-primary)">
                Chọn nhanh thời gian chuyển tiếp
              </span>
              <div className="flex flex-wrap gap-2">
                {OVERLAP_PRESETS.map((preset) => {
                  const selected =
                    parsedOverlap.ok && parsedOverlap.seconds === preset.seconds && !overlapError;
                  return (
                    <button
                      key={preset.seconds}
                      type="button"
                      disabled={rotateLocked}
                      aria-pressed={selected}
                      className={selected ? 'btn-primary' : 'btn-secondary'}
                      onClick={() => {
                        setOverlapText(String(preset.seconds));
                        setOverlapError(null);
                      }}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="webhook-overlap-seconds"
                className="block text-sm font-semibold text-(--text-primary)"
              >
                Thời gian chuyển tiếp khóa cũ (giây)
              </label>
              <input
                id="webhook-overlap-seconds"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                className="modern-input font-mono tabular-nums"
                value={frozen ? String(frozen.overlapSeconds) : overlapText}
                readOnly={rotateLocked}
                aria-invalid={Boolean(overlapError)}
                aria-describedby={
                  overlapError ? 'webhook-overlap-error' : 'webhook-overlap-preview'
                }
                onChange={(event) => {
                  if (rotateLocked) return;
                  setOverlapText(event.target.value);
                  setOverlapError(null);
                }}
              />
              {overlapError ? (
                <p
                  id="webhook-overlap-error"
                  role="alert"
                  className="text-sm text-(--status-risk-text)"
                >
                  {overlapError}
                </p>
              ) : (
                <p id="webhook-overlap-preview" className="text-sm text-(--text-secondary)">
                  {frozen
                    ? `Đang giữ nguyên yêu cầu xoay với thời gian chuyển tiếp ${formatOverlapDuration(frozen.overlapSeconds)} để gửi lại an toàn.`
                    : parsedOverlap.ok
                      ? `Hiệu lực chuyển tiếp: ${formatOverlapDuration(parsedOverlap.seconds)}.`
                      : `Nhập số nguyên giây từ 0 đến ${MAX_OVERLAP_SECONDS.toLocaleString('vi-VN')}.`}
                </p>
              )}
            </div>

            <label className="flex min-h-10 items-start gap-2.5 text-sm text-(--text-primary)">
              <input
                type="checkbox"
                className="mt-1 h-4 w-4 shrink-0"
                checked={frozen !== null || acknowledged}
                disabled={rotateLocked}
                data-testid="webhook-secret-rotate-ack"
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              <span>Tôi hiểu khóa cũ sẽ hết hiệu lực sau thời gian đã chọn.</span>
            </label>

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn-secondary"
                disabled={rotateLocked}
                onClick={() => {
                  setShowRotate(false);
                  setFrozenRaw(null);
                  setOverlapError(null);
                  setAcknowledged(false);
                  if (failure?.operation === 'rotate') setFailureRaw(null);
                }}
              >
                Huỷ xoay
              </button>
              <button
                type="submit"
                className="btn-primary"
                disabled={
                  busy !== null ||
                  authorizationBlocked ||
                  failure?.afterUnknown ||
                  (!frozen && !acknowledged)
                }
                aria-busy={busy === 'rotate'}
                data-testid="webhook-secret-rotate-submit"
              >
                {busy === 'rotate'
                  ? 'Đang xoay bí mật…'
                  : frozen
                    ? 'Gửi lại yêu cầu xoay'
                    : 'Xác nhận xoay bí mật'}
              </button>
            </div>
          </form>
        )}

        {/* Canonical failure / MFA step-up / uncertain retry alert */}
        {failure && (
          <div
            role="alert"
            className={failure.kind === 'unknown' ? WARN_CLASS : ALERT_CLASS}
            data-testid={`webhook-secret-error-${failure.kind}`}
          >
            <p className="flex items-start gap-2 font-medium text-(--text-primary)">
              <ShieldAlert
                className="mt-0.5 h-4 w-4 shrink-0 text-(--status-risk-text)"
                aria-hidden="true"
              />
              <span>{failureText(failure.operation, failure.kind, failure.afterUnknown)}</span>
            </p>
            <p className="text-(--text-secondary)">
              Mã tra cứu: <span className="font-mono break-all">{failure.correlationId}</span>
            </p>
            {needsSignIn && (
              <div className="flex flex-wrap gap-2 pt-1">
                <Link
                  href="/"
                  className="btn-secondary"
                  onClick={() => {
                    clearEphemeral();
                    setFrozenRaw(null);
                    if (currentSession()) onSignIn();
                  }}
                >
                  {needsMfaStepUp ? 'Đăng nhập lại với xác thực hai yếu tố' : 'Đăng nhập lại'}
                </Link>
                {needsMfaStepUp && (
                  <Link href="/settings/security" className="btn-secondary" onClick={dismiss}>
                    Cài đặt bảo mật MFA
                  </Link>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
