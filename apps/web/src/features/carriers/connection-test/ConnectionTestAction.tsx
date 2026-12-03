'use client';

import Link from 'next/link';
import React, { useEffect, useRef, useState } from 'react';
import { COOLDOWN_SECONDS, UUID, testConnection, type TestOutcome } from './api';
import {
  CAPABILITY_LABEL,
  ERROR_LABEL,
  FAILURE_LABEL,
  TESTABLE_STATUSES,
  accountStatusLabel,
  checkedAtLabel,
} from './labels';

export interface ConnectionTestAccount {
  id: string;
  carrier_code?: unknown;
  alias?: unknown;
  status?: unknown;
}

interface Props {
  account: ConnectionTestAccount;
  token: string | null;
  /** True once any test answered 403 for this token; every row then stays locked. */
  locked: boolean;
  onForbidden: (token: string | null) => void;
  /** Clears the local session before the sign-in link navigates. */
  onSignIn: () => void;
  /** Re-reads the account list without unmounting the rows, so the state change shows. */
  onSettled: () => void;
}

const TONE = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};

/** 128 random bits; getRandomValues also works outside a secure context, unlike randomUUID. */
function newKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `car-test-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** FEAT-CAR-04 Slice B: "Kiểm tra kết nối" for one carrier account on SCR-CAR-01. */
export function ConnectionTestAction(props: Props) {
  const { account, token, locked, onForbidden, onSignIn, onSettled } = props;
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<TestOutcome | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const busy = useRef(false);
  // The frozen Idempotency-Key, bound to the token that created it; a retry replays that test.
  const frozen = useRef<{ key: string; token: string | null } | null>(null);
  const current = useRef({ token, mounted: true, abort: new AbortController() });

  useEffect(() => {
    const state = current.current;
    state.token = token;
    state.mounted = true;
    return () => {
      state.mounted = false;
      state.abort.abort();
      state.abort = new AbortController();
    };
  }, [token]);

  const remaining = Math.max(0, Math.ceil((cooldownUntil - now) / 1000));
  useEffect(() => {
    if (remaining <= 0) return;
    // Each tick re-reads the clock; a late or early timer never ends the cooldown by itself.
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [remaining]);

  const id = UUID.test(account.id) ? account.id : null;
  const carrier = typeof account.carrier_code === 'string' ? account.carrier_code : '';
  const alias = typeof account.alias === 'string' ? account.alias : '';
  const status = typeof account.status === 'string' ? account.status : '';
  const testable = id !== null && carrier === 'GHN' && TESTABLE_STATUSES.includes(status);
  const retry = outcome?.kind === 'failure' && !outcome.settled && outcome.failure !== 'forbidden';

  async function run() {
    if (busy.current || locked || remaining > 0 || id === null) return;
    const owner = token;
    if (frozen.current?.token !== owner) frozen.current = { key: newKey(), token: owner };
    busy.current = true;
    setPending(true);
    const result = await testConnection(
      owner,
      id,
      frozen.current.key,
      () => onForbidden(owner),
      current.current.abort.signal
    );
    // A stale answer (unmounted row or another sign-in) is dropped; a 403 has already locked.
    if (!current.current.mounted) return;
    busy.current = false;
    setPending(false);
    if (current.current.token !== owner) return;
    if (result.kind !== 'failure' || result.settled) frozen.current = null;
    setOutcome(result);
    const wait =
      result.kind === 'failure'
        ? result.failure === 'rate_limited'
          ? (result.retryAfter ?? COOLDOWN_SECONDS)
          : 0
        : COOLDOWN_SECONDS;
    const at = Date.now();
    setNow(at);
    setCooldownUntil(wait > 0 ? at + wait * 1000 : 0);
    const refresh =
      result.kind !== 'failure' ||
      result.failure === 'not_found' ||
      result.failure === 'state_conflict';
    if (refresh) onSettled();
  }

  const label = pending
    ? 'Đang kiểm tra…'
    : remaining > 0
      ? `Kiểm tra lại sau ${remaining} giây`
      : retry
        ? 'Thử lại'
        : 'Kiểm tra kết nối';
  const resultId = `connection-test-result-${account.id}`;

  return (
    <div
      className="mt-3 space-y-2 border-t border-(--border-subtle) pt-3 text-sm"
      data-testid={`connection-test-${account.id}`}
    >
      {locked ? (
        <p className="text-(--text-muted)">Bạn không có quyền kiểm tra kết nối tài khoản hãng.</p>
      ) : testable || retry ? (
        <button
          type="button"
          className="btn-secondary"
          aria-label={`${label} — ${carrier} ${alias}`.trim()}
          aria-disabled={pending || remaining > 0}
          aria-describedby={resultId}
          onClick={run}
        >
          {label}
        </button>
      ) : (
        <p className="text-(--text-muted)">
          {carrier !== 'GHN'
            ? 'Kiểm tra kết nối hiện chỉ hỗ trợ tài khoản GHN.'
            : status === 'INVALID'
              ? 'Tài khoản không hợp lệ: cần cập nhật thông tin xác thực trước khi kiểm tra lại.'
              : 'Trạng thái hiện tại của tài khoản không cho phép kiểm tra kết nối.'}
        </p>
      )}
      <div id={resultId}>
        {pending && (
          <p role="status" className="text-(--text-secondary)">
            Đang gọi hãng để kiểm tra thông tin xác thực đã lưu…
          </p>
        )}
        {!pending && outcome && (
          <Outcome outcome={outcome} remaining={remaining} onSignIn={onSignIn} />
        )}
      </div>
    </div>
  );
}

function Outcome(props: { outcome: TestOutcome; remaining: number; onSignIn: () => void }) {
  const { outcome, remaining, onSignIn } = props;
  if (outcome.kind === 'failure') {
    return (
      <div role="alert" className={`space-y-1 rounded border p-3 ${TONE.risk}`}>
        <p>{FAILURE_LABEL[outcome.failure]}</p>
        {outcome.failure === 'rate_limited' && remaining > 0 && (
          <p className="tabular-nums">Có thể kiểm tra lại sau {remaining} giây.</p>
        )}
        <Correlation id={outcome.correlationId} />
        {outcome.failure === 'expired' && (
          <Link href="/" className="btn-secondary" onClick={onSignIn}>
            Đăng nhập lại
          </Link>
        )}
      </div>
    );
  }
  if (outcome.kind === 'pending') {
    return (
      <div role="status" className={`space-y-1 rounded border p-3 ${TONE.warn}`}>
        <p>Lần kiểm tra này chưa ghi nhận được kết quả. Trạng thái tài khoản không đổi.</p>
        <Correlation id={outcome.correlationId} />
      </div>
    );
  }
  const { result } = outcome;
  const ok = outcome.status === 'SUCCEEDED';
  const tone = ok ? TONE.ok : result.account_status === 'INVALID' ? TONE.risk : TONE.warn;
  const at = checkedAtLabel(result.checked_at);
  return (
    <div role="status" className={`space-y-1 rounded border p-3 ${tone}`}>
      <p className="font-semibold">
        {ok ? 'Kết nối thành công.' : 'Kiểm tra kết nối không thành công.'}
      </p>
      {result.error_code && <p>{ERROR_LABEL[result.error_code]}</p>}
      <p>
        Đã kiểm chứng:{' '}
        {result.capabilities.length
          ? result.capabilities.map((c) => CAPABILITY_LABEL[c]).join(', ')
          : 'chưa có năng lực nào'}
      </p>
      <p>Trạng thái tài khoản sau kiểm tra: {accountStatusLabel(result.account_status)}</p>
      {(at || result.latency_ms !== null) && (
        <p className="tabular-nums">
          {at && <>Kiểm tra lúc {at}</>}
          {at && result.latency_ms !== null && ' · '}
          {result.latency_ms !== null && <>Độ trễ {result.latency_ms} ms</>}
        </p>
      )}
      {remaining > 0 && <p className="tabular-nums">Có thể kiểm tra lại sau {remaining} giây.</p>}
      <Correlation id={outcome.correlationId} />
    </div>
  );
}

function Correlation({ id }: { id: string | null }) {
  if (!id) return null;
  return (
    <p className="text-(--text-secondary)">
      Mã tra cứu: <span className="font-mono">{id}</span>
    </p>
  );
}
