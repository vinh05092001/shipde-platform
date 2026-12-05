'use client';

import Link from 'next/link';
import React, { useEffect, useId, useRef, useState } from 'react';
import { setPermissionProfile, type Profile, type ProfileOutcome } from './api';
import {
  FAILURE_TEXT,
  PROFILE_LABEL,
  listLine,
  locks,
  refetches,
  verificationNote,
} from './labels';

export interface ProfileAccount {
  id: string;
  carrier_code: string;
  alias: string;
  permission_profile: Profile;
  status: string;
}

interface Props {
  account: ProfileAccount;
  token: string | null;
  /** Clears the local session before the sign-in link navigates. */
  onSignIn: () => void;
  /** Re-reads the account list; resolves false when it could not be read (rows are kept). */
  onRefetch: () => Promise<boolean>;
}

type Phase =
  | { step: 'idle' }
  | { step: 'confirm' }
  | { step: 'saving' }
  | { step: 'reloading'; outcome: ProfileOutcome }
  | { step: 'done'; outcome: ProfileOutcome; fresh: boolean };

const TONE = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};

/** FEAT-CAR-03 Slice B: the permission-profile control of one SCR-CAR-01 account row. */
export function PermissionProfileControl({ account, token, onSignIn, onRefetch }: Props) {
  const [phase, setPhase] = useState<Phase>({ step: 'idle' });
  const trigger = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const live = useRef({ token, mounted: true, busy: false, abort: new AbortController() });
  const uid = useId();

  useEffect(() => {
    const state = live.current;
    state.token = token;
    state.mounted = true;
    return () => {
      state.mounted = false;
      state.abort.abort();
      state.abort = new AbortController();
    };
  }, [token]);
  useEffect(() => {
    if (phase.step === 'confirm') confirmButton.current?.focus();
  }, [phase.step]);

  const current = account.permission_profile;
  const target: Profile = current === 'ACTION' ? 'OBSERVE' : 'ACTION';
  const outcome = phase.step === 'reloading' || phase.step === 'done' ? phase.outcome : null;
  const stale = phase.step === 'done' && !phase.fresh;
  const canChange = (phase.step === 'idle' || phase.step === 'done') && !stale && !locks(outcome);
  const name = `${account.carrier_code} ${account.alias}`;

  async function reread(result: ProfileOutcome) {
    setPhase({ step: 'reloading', outcome: result });
    const fresh = await onRefetch();
    if (live.current.mounted) setPhase({ step: 'done', outcome: result, fresh });
  }

  async function save(to: Profile) {
    if (live.current.busy) return;
    const owner = token;
    live.current.busy = true;
    setPhase({ step: 'saving' });
    trigger.current?.focus();
    const result = await setPermissionProfile(owner, account.id, to, live.current.abort.signal);
    live.current.busy = false;
    // An answer for an unmounted row or another session is dropped.
    if (!live.current.mounted) return;
    if (live.current.token !== owner) return setPhase({ step: 'idle' });
    if (refetches(result)) await reread(result);
    else setPhase({ step: 'done', outcome: result, fresh: true });
  }

  function cancel() {
    setPhase({ step: 'idle' });
    trigger.current?.focus();
  }

  const label =
    phase.step === 'saving'
      ? 'Đang lưu quyền…'
      : target === 'ACTION'
        ? 'Cho phép thao tác'
        : 'Chuyển về chỉ theo dõi';
  const resultId = `${uid}-result`;

  return (
    <div
      className="mt-3 space-y-2 border-t border-(--border-subtle) pt-3 text-sm"
      data-testid={`permission-profile-${account.id}`}
    >
      <p className="text-(--text-secondary)" data-testid={`verification-note-${account.id}`}>
        {verificationNote(current, account.status)}
      </p>
      <button
        ref={trigger}
        type="button"
        className="btn-secondary"
        aria-label={`${label} — ${name}`}
        aria-disabled={!canChange}
        aria-describedby={resultId}
        onClick={() => {
          if (!canChange) return;
          if (target === 'ACTION') setPhase({ step: 'confirm' });
          else save('OBSERVE');
        }}
      >
        {label}
      </button>
      {phase.step === 'confirm' && (
        <div
          role="group"
          aria-labelledby={`${uid}-confirm`}
          className={`space-y-2 rounded border p-3 ${TONE.warn}`}
          onKeyDown={(e) => {
            if (e.key === 'Escape') cancel();
          }}
        >
          <p id={`${uid}-confirm`} className="font-semibold">
            Cho phép thao tác trên tài khoản {name}?
          </p>
          <p>
            ShipDe sẽ được gửi lệnh tạo, cập nhật và huỷ vận đơn qua tài khoản này. Quyết định này
            không xác minh kết nối: mỗi lệnh vẫn cần kết nối đã kiểm tra và năng lực được hãng hỗ
            trợ.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              ref={confirmButton}
              type="button"
              className="btn-primary"
              onClick={() => save('ACTION')}
            >
              Xác nhận cho phép thao tác
            </button>
            <button type="button" className="btn-secondary" onClick={cancel}>
              Huỷ
            </button>
          </div>
        </div>
      )}
      <div id={resultId}>
        {phase.step === 'reloading' && (
          <p role="status" className="text-(--text-secondary)">
            Đang tải lại danh sách để hiển thị quyền đang lưu…
          </p>
        )}
        {phase.step === 'done' && (
          <Outcome
            outcome={phase.outcome}
            fresh={phase.fresh}
            onReload={() => reread(phase.outcome)}
            onSignIn={onSignIn}
          />
        )}
      </div>
    </div>
  );
}

function Outcome(props: {
  outcome: ProfileOutcome;
  fresh: boolean;
  onReload: () => void;
  onSignIn: () => void;
}) {
  const { outcome, fresh, onReload, onSignIn } = props;
  const after = listLine(outcome, fresh);
  const saved = outcome.kind === 'saved';
  const failure = outcome.kind === 'failure' ? outcome.failure : null;
  return (
    <div
      role={saved && fresh ? 'status' : 'alert'}
      className={`space-y-1 rounded border p-3 ${saved ? (fresh ? TONE.ok : TONE.warn) : TONE.risk}`}
    >
      {outcome.kind === 'saved' && <p>Đã lưu quyền: {PROFILE_LABEL[outcome.profile]}.</p>}
      {failure && <p>{FAILURE_TEXT[failure]}</p>}
      {after && <p>{after}</p>}
      {outcome.correlationId && (
        <p className="text-(--text-secondary)">
          Mã tra cứu: <span className="font-mono">{outcome.correlationId}</span>
        </p>
      )}
      {!fresh && (
        <button type="button" className="btn-secondary" onClick={onReload}>
          Tải lại
        </button>
      )}
      {(failure === 'expired' || failure === 'mfa_required') && (
        <Link href="/" className="btn-secondary" onClick={onSignIn}>
          Đăng nhập lại
        </Link>
      )}
    </div>
  );
}
