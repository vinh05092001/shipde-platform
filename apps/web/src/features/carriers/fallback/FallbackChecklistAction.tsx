'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CarrierFallbackItem, CarrierFallbackPlan } from '@shipde/contracts';
import { Sheet } from '@/components/ui/sheet';
import { UUID, getFallback, type FallbackFailure } from './api';
import {
  CAPABILITY_LABEL,
  CHANNEL_LABEL,
  REASON_LABEL,
  checklistSteps,
  stateLabel,
  type Tone,
} from './labels';
import { fillFallbackLock, lockFallback, useFallbackLock } from './lock-store';

export interface FallbackAccount {
  id: string;
  carrier_code?: unknown;
  alias?: unknown;
}

interface Props {
  account: FallbackAccount;
  token: string | null;
  /** Clears the local session before the sign-in link navigates. */
  onSignIn: () => void;
}

/** `owner` is the token a state belongs to; another token's answer is never shown. */
type State =
  | { phase: 'idle' }
  | { phase: 'loading'; owner: string | null }
  | { phase: 'ready'; owner: string | null; plan: CarrierFallbackPlan; correlationId: string }
  | { phase: 'failed'; owner: string | null; failure: FallbackFailure };

const TONE: Record<Tone, string> = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};

const MESSAGE: Record<FallbackFailure['kind'], string> = {
  forbidden: 'Bạn không có quyền xem phương án thủ công của tài khoản hãng.',
  expired: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để xem phương án thủ công.',
  not_found: 'Không tìm thấy tài khoản hãng này trong phạm vi của bạn.',
  unavailable: 'Hệ thống tạm thời quá tải nên chưa tải được phương án. Thử lại sau ít phút.',
  error: 'Chưa tải được phương án thủ công. Không có dữ liệu nào thay đổi; hãy thử lại.',
};

const EVIDENCE_DATE = (iso: string) => iso.split('-').reverse().join('/');

/** FEAT-CAR-09 Slice B: per-capability API or manual/file fallback and its checklist (SCR-CAR-01). */
export function FallbackChecklistAction({ account, token, onSignIn }: Props) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ phase: 'idle' });
  const [selected, setSelected] = useState<CarrierFallbackItem['capability'] | null>(null);
  const live = useRef({
    request: 0,
    token,
    abort: null as AbortController | null,
    // A read already in flight for this token: a repeated activation never starts a second one.
    pending: false,
  });
  const stepsHeading = useRef<HTMLHeadingElement>(null);
  const id = UUID.test(account.id) ? account.id : null;
  const carrier = typeof account.carrier_code === 'string' ? account.carrier_code : '';
  const alias = typeof account.alias === 'string' ? account.alias : '';
  // The 403 lock and its lookup code live in module memory keyed by (token, account), so closing
  // the sheet or switching carrier tabs (which unmounts this row) keeps them; auth changes clear it.
  const lock = useFallbackLock(token, id);
  const locked = lock !== null;

  const load = useCallback(async () => {
    if (!id) return;
    const ref = live.current;
    if (ref.pending && ref.token === token) return;
    ref.pending = true;
    ref.abort?.abort();
    const abort = new AbortController();
    const request = ++ref.request;
    const owner = token;
    ref.abort = abort;
    setSelected(null);
    setState({ phase: 'loading', owner });
    const result = await getFallback(owner, id, abort.signal, (status, headerId) => {
      // A 403 locks as soon as its status arrives, with the header's lookup code, even for a
      // superseded request; another token's late 403 never touches this token's lock.
      if (status === 403 && ref.token === owner) lockFallback(owner, id, headerId);
    });
    // getFallback finishes a 403 body read even after close, so its code fills the same lock.
    if (result && !result.ok && result.kind === 'forbidden' && result.correlationId)
      fillFallbackLock(owner, id, result.correlationId);
    if (request === ref.request) ref.pending = false;
    if (!result || request !== ref.request || ref.token !== owner) return;
    setState(
      result.ok
        ? { phase: 'ready', owner, plan: result.plan, correlationId: result.correlationId }
        : { phase: 'failed', owner, failure: result }
    );
  }, [id, token]);

  useEffect(() => {
    const ref = live.current;
    ref.token = token;
    return () => {
      // A token change or unmount drops every answer still in flight.
      ref.request += 1;
      ref.pending = false;
      ref.abort?.abort();
    };
  }, [token]);

  useEffect(() => {
    if (selected) stepsHeading.current?.focus();
  }, [selected]);

  const close = () => {
    live.current.request += 1;
    live.current.pending = false;
    live.current.abort?.abort();
    setOpen(false);
    setState({ phase: 'idle' });
  };
  const show = () => {
    setOpen(true);
    if (!locked) void load();
  };

  const current = state.phase !== 'idle' && state.owner === token ? state : null;
  const stale = state.phase !== 'idle' && !current && !locked;
  const failure: FallbackFailure | null = locked
    ? { kind: 'forbidden', correlationId: lock.correlationId }
    : current?.phase === 'failed'
      ? current.failure
      : null;
  const plan = !locked && current?.phase === 'ready' ? current.plan : null;
  const item = plan?.capabilities.find((c) => c.capability === selected) ?? null;

  return (
    <div className="mt-3">
      <button
        type="button"
        className="btn-secondary"
        aria-haspopup="dialog"
        disabled={!id}
        onClick={show}
        data-testid={`fallback-open-${account.id}`}
      >
        Phương án thủ công
      </button>
      <Sheet
        open={open}
        onOpenChange={(next) => (next ? show() : close())}
        title={`Phương án thủ công · ${carrier} ${alias}`.trim()}
      >
        <div className="space-y-4 p-4 text-sm" aria-busy={current?.phase === 'loading'}>
          {stale && (
            <button type="button" className="btn-secondary" onClick={() => void load()}>
              Tải lại phương án
            </button>
          )}
          {!locked && current?.phase === 'loading' && (
            <p role="status" className="text-(--text-muted)" data-testid="fallback-loading">
              Đang tải phương án của từng năng lực…
            </p>
          )}
          {failure && (
            <div
              role="alert"
              className="space-y-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-4"
              data-testid={`fallback-${failure.kind}`}
            >
              <p className="text-(--status-risk-text)">{MESSAGE[failure.kind]}</p>
              {failure.correlationId && (
                <p className="text-(--text-secondary)">
                  Mã tra cứu: <span className="font-mono">{failure.correlationId}</span>
                </p>
              )}
              {failure.kind === 'expired' && (
                <Link href="/" className="btn-secondary" onClick={onSignIn}>
                  Đăng nhập lại
                </Link>
              )}
              {(failure.kind === 'unavailable' || failure.kind === 'error') && (
                <button type="button" className="btn-secondary" onClick={() => void load()}>
                  Thử lại
                </button>
              )}
            </div>
          )}
          {plan && (
            <>
              <p className="text-(--text-secondary)">
                Theo ma trận năng lực của hãng ngày {EVIDENCE_DATE(plan.evidence_date)} và tình
                trạng hiện tại của tài khoản. Mã tra cứu:{' '}
                <span className="font-mono">
                  {current?.phase === 'ready' && current.correlationId}
                </span>
              </p>
              <div className="overflow-x-auto">
                <table className="w-full text-left" data-testid="fallback-table">
                  <thead className="border-b border-(--border-subtle) text-(--text-muted)">
                    <tr>
                      <th scope="col" className="py-2 pr-3 font-medium">
                        Năng lực
                      </th>
                      <th scope="col" className="py-2 pr-3 font-medium">
                        Trạng thái
                      </th>
                      <th scope="col" className="py-2 pr-3 font-medium">
                        Cách làm
                      </th>
                      <th scope="col" className="py-2 font-medium">
                        <span className="sr-only">Hướng dẫn</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-(--border-subtle) text-(--text-secondary)">
                    {plan.capabilities.map((c) => {
                      const s = stateLabel(c);
                      return (
                        <tr key={c.capability} data-testid={`fallback-row-${c.capability}`}>
                          <th scope="row" className="py-2 pr-3 font-medium text-(--text-primary)">
                            {CAPABILITY_LABEL[c.capability]}
                          </th>
                          <td className="py-2 pr-3">
                            <span
                              className={`inline-block whitespace-nowrap rounded border px-2 py-0.5 ${TONE[s.tone]}`}
                            >
                              {s.text}
                            </span>
                          </td>
                          <td className="py-2 pr-3">{CHANNEL_LABEL[c.channel]}</td>
                          <td className="py-2">
                            {c.channel !== 'API' && (
                              <button
                                type="button"
                                className="btn-secondary"
                                aria-pressed={selected === c.capability}
                                onClick={() => setSelected(c.capability)}
                              >
                                Xem các bước
                                <span className="sr-only"> {CAPABILITY_LABEL[c.capability]}</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {item?.reason && (
                <section aria-labelledby="fallback-steps" data-testid="fallback-checklist">
                  <h3
                    id="fallback-steps"
                    ref={stepsHeading}
                    tabIndex={-1}
                    className="font-semibold text-(--text-primary)"
                  >
                    {CAPABILITY_LABEL[item.capability]}: {CHANNEL_LABEL[item.channel].toLowerCase()}
                  </h3>
                  <p className="mt-1 text-(--text-secondary)">
                    {stateLabel(item).text}. {REASON_LABEL[item.reason]}
                  </p>
                  <ol className="mt-2 list-decimal space-y-1 pl-5 text-(--text-secondary)">
                    {checklistSteps(item, plan.carrier_code).map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                </section>
              )}
            </>
          )}
        </div>
      </Sheet>
    </div>
  );
}
