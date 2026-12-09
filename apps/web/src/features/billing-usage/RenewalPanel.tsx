'use client';

import Image from 'next/image';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { PrepaidOffer, RenewalIntent, RenewalOverview } from '@shipde/contracts';
import { beginLedgerSession } from '@/features/cod-ledger/session-end';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { formatVnd } from '@/features/finding-cases/case-labels';

const base = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001') + '/api/v1/billing/';
const vnDate = (iso: string) =>
  new Date(iso).toLocaleString('vi-VN', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Asia/Ho_Chi_Minh',
  });
const states = {
  ACTIVE: 'Đang hoạt động',
  GRACE: 'Đang trong thời gian ân hạn. Hãy gia hạn gói.',
  EXPIRED: 'Gói đã hết hạn. Hãy chọn kỳ mới.',
};
const checkingText =
  'Đã đến hạn chuyển khoản. Đang kiểm tra kết quả giao dịch. Nếu bạn đã chuyển khoản, đừng chuyển lại; vui lòng chờ.';
const outcomes = {
  PENDING: 'Đang chờ thanh toán',
  CHECKING: checkingText,
  PAID: 'Đã nhận thanh toán và gia hạn gói.',
  MISMATCH: 'Số tiền chưa khớp. Vui lòng liên hệ bộ phận thanh toán.',
  EXPIRED: 'Yêu cầu đã hết hạn. Hãy tạo yêu cầu mới.',
  REVIEW:
    'Đã nhận khoản chuyển khoản cho yêu cầu này. Bộ phận thanh toán đang đối soát để gia hạn gói hoặc hoàn tiền; đừng chuyển lại.',
};

/** A billing request that failed, with the canonical error code when the API sent one. */
export class BillingRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null
  ) {
    super('billing');
  }
}

/** D13: an open intent, or one whose on-time transfer may still be notified, keeps the page polling. */
export function watchesIntent(status: RenewalIntent['status'] | undefined) {
  return status === 'PENDING' || status === 'CHECKING';
}

/** D12/D22: RENEWAL_NOT_ACTIVE from any endpoint closes the checkout. */
export function isClosure(err: unknown) {
  return err instanceof BillingRequestError && err.code === 'RENEWAL_NOT_ACTIVE';
}

const failureNotice =
  'Chưa xác nhận được trạng thái thanh toán. Thông tin chuyển khoản đã được ẩn; vui lòng bấm Tải lại để xem trạng thái mới nhất.';

/** D20: an answer never reopens the checkout of an intent the page already showed as settled. */
export function keepSettled(prev: RenewalIntent | null, next: RenewalIntent | null) {
  return prev &&
    next &&
    prev.id === next.id &&
    !watchesIntent(prev.status) &&
    watchesIntent(next.status)
    ? prev
    : next;
}

/**
 * D19: apply a poll result at once, so a PAID (or otherwise closed) intent drops the QR and bank
 * details immediately. The overview is refreshed afterwards; its failure never undoes the result.
 */
export function settlePoll(
  result: RenewalIntent,
  show: (intent: RenewalIntent) => void,
  refresh: () => Promise<unknown>
) {
  show(result);
  if (!watchesIntent(result.status)) refresh().catch(() => undefined);
}

/**
 * D22/D23: what the page shows. Every request takes a ticket when it starts, and every answer is
 * applied with `at`, a ticket taken when it arrives. D23 (monotonic safety): an answer that reduces
 * payability (PAID, REVIEW, MISMATCH, EXPIRED, CHECKING, bank null, `pending: null`, an error or
 * RENEWAL_NOT_ACTIVE) is always applied, whatever its ticket, and marks the intent unpayable (or the
 * page closed). An answer that would show bank details or a QR is applied only if it is the newest
 * and started after the last unpayable event for that intent. Only the answer of an explicit
 * "Tải lại" clears the marks observed before it started.
 */
export type CheckoutState = {
  applied: number;
  overviewAt: number;
  gen: number;
  overview: RenewalOverview | null;
  offers: PrepaidOffer[];
  intent: RenewalIntent | null;
  qr: { id: string; gen: number; src: string } | null;
  unpayable: Record<string, number>;
  notice: string;
  noticeAt: number;
  closed: boolean;
  closedAt: number;
  reloadAt: number;
};
export const initialCheckout: CheckoutState = {
  applied: 0,
  overviewAt: 0,
  gen: 0,
  overview: null,
  offers: [],
  intent: null,
  qr: null,
  unpayable: {},
  notice: '',
  noticeAt: 0,
  closed: false,
  closedAt: 0,
  reloadAt: 0,
};
export type CheckoutAction =
  | { type: 'reload'; ticket: number }
  | {
      type: 'loaded';
      ticket: number;
      at: number;
      offers: PrepaidOffer[];
      overview: RenewalOverview;
    }
  | { type: 'overview'; ticket: number; at: number; overview: RenewalOverview }
  | { type: 'intent'; ticket: number; at: number; intent: RenewalIntent }
  | { type: 'qr'; ticket: number; id: string; gen: number; src: string }
  | { type: 'failed'; at: number; closure: boolean; notice?: string };

const closedNotice = 'Chưa thể gia hạn gói lúc này. Bấm Tải lại để kiểm tra lại.';
const payable = (
  intent: RenewalIntent | null | undefined
): intent is RenewalIntent & { bank: NonNullable<RenewalIntent['bank']> } =>
  intent?.status === 'PENDING' && !!intent.bank;
const mark = (marks: Record<string, number>, id: string | undefined, at: number) =>
  id ? { ...marks, [id]: Math.max(marks[id] ?? 0, at) } : marks;

export function checkoutReducer(state: CheckoutState, action: CheckoutAction): CheckoutState {
  switch (action.type) {
    case 'reload':
      return { ...state, reloadAt: action.ticket };
    case 'failed':
      // Any error hides the bank details until an explicit reload; a closure also closes renewal.
      return action.closure
        ? {
            ...state,
            closed: true,
            closedAt: action.at,
            intent: null,
            qr: null,
            notice: action.notice ?? closedNotice,
            noticeAt: action.at,
          }
        : {
            ...state,
            notice: action.notice ?? failureNotice,
            noticeAt: action.at,
            qr: null,
            unpayable: mark(state.unpayable, state.intent?.id, action.at),
          };
    case 'qr':
      return state.closed ||
        state.notice ||
        action.gen !== state.gen ||
        state.intent?.id !== action.id ||
        action.ticket <= state.closedAt ||
        action.ticket <= (state.unpayable[action.id] ?? 0)
        ? state
        : { ...state, qr: { id: action.id, gen: action.gen, src: action.src } };
    case 'intent': {
      const answer = action.intent;
      if (!payable(answer)) {
        const same = !state.intent || state.intent.id === answer.id;
        return {
          ...state,
          unpayable: mark(state.unpayable, answer.id, action.at),
          intent: same ? keepSettled(state.intent, answer) : state.intent,
          qr: same ? null : state.qr,
        };
      }
      if (
        action.ticket <= state.applied ||
        action.ticket <= state.closedAt ||
        action.ticket <= (state.unpayable[answer.id] ?? 0)
      )
        return state;
      return {
        ...state,
        applied: action.ticket,
        intent: keepSettled(state.intent, answer),
        qr: state.qr?.id === answer.id ? state.qr : null,
      };
    }
    default: {
      let next = state;
      if (action.type === 'loaded' && action.ticket === state.reloadAt) {
        // The answer of the shop's own "Tải lại": marks observed before it started are cleared.
        next = {
          ...next,
          unpayable: Object.fromEntries(
            Object.entries(next.unpayable).filter(([, at]) => at > action.ticket)
          ),
          ...(next.noticeAt < action.ticket && { notice: '' }),
          ...(next.closedAt < action.ticket && { closed: false }),
        };
      }
      if (action.ticket > next.overviewAt || !next.overview)
        next = {
          ...next,
          overview: action.overview,
          overviewAt: Math.max(next.overviewAt, action.ticket),
          ...(action.type === 'loaded' && { offers: action.offers }),
        };
      const pending = action.overview.pending;
      if (!payable(pending)) {
        // No checkout, or one without bank details (held, checking, paid): always applied.
        let unpayable = next.unpayable;
        const shown = next.intent;
        if (shown && watchesIntent(shown.status) && shown.id !== pending?.id)
          unpayable = mark(unpayable, shown.id, action.at);
        if (pending) unpayable = mark(unpayable, pending.id, action.at);
        const intent = pending
          ? keepSettled(shown, pending)
          : shown && watchesIntent(shown.status)
            ? null
            : shown;
        return { ...next, unpayable, intent, qr: null };
      }
      if (
        action.type === 'overview' ||
        action.ticket <= next.applied ||
        action.ticket <= next.closedAt ||
        action.ticket <= (next.unpayable[pending.id] ?? 0)
      )
        return next;
      return {
        ...next,
        applied: action.ticket,
        gen: action.ticket,
        intent: keepSettled(next.intent, pending),
        qr: null,
      };
    }
  }
}

/** D22/D23: bank details only for a payable intent that no answer has marked unpayable. */
export function payableBank(state: CheckoutState, deadlinePassed = false) {
  const intent = state.intent;
  return !state.closed &&
    !state.notice &&
    intent &&
    payable(intent) &&
    !(intent.id in state.unpayable) &&
    !deadlinePassed
    ? intent.bank
    : null;
}
/** D22: the QR fetched for the latest accepted intent of the current full overview, or ''. */
export function shownQr(state: CheckoutState) {
  return payableBank(state) &&
    state.qr &&
    state.qr.id === state.intent?.id &&
    state.qr.gen === state.gen
    ? state.qr.src
    : '';
}

/** The outcome line of an intent. Never invites a new request while a payment is being checked. */
export function RenewalIntentStatus({
  intent,
  deadlinePassed = false,
}: {
  intent: RenewalIntent;
  deadlinePassed?: boolean;
}) {
  return (
    <p role="status" className="font-semibold">
      {deadlinePassed && intent.status === 'PENDING' ? checkingText : outcomes[intent.status]}
    </p>
  );
}

/** FEAT-BIL-03 D10: renewal is not open yet. No plan picker, no QR. */
export function RenewalClosed() {
  return (
    <p role="status">
      Chức năng gia hạn gói chưa mở. Bạn chưa cần chuyển khoản; vui lòng quay lại sau.
    </p>
  );
}

/**
 * The status of the current request and, only when `bank` is given (D22: the latest accepted
 * PENDING answer), the QR and bank details. There is no manual-transfer fallback.
 */
export function RenewalCheckout({
  intent,
  bank,
  qr,
  deadlinePassed,
  copy,
  onCopy,
}: {
  intent: RenewalIntent;
  bank: RenewalIntent['bank'];
  qr: string;
  deadlinePassed: boolean;
  copy: string;
  onCopy: () => void;
}) {
  return (
    <div className="space-y-2 border-t pt-3">
      <RenewalIntentStatus intent={intent} deadlinePassed={deadlinePassed} />
      {bank && (
        <>
          {qr ? (
            <Image
              unoptimized
              src={qr}
              width={260}
              height={260}
              alt="VietQR để thanh toán gói đã chọn"
              className="h-auto max-w-full"
            />
          ) : (
            <p>Đang tải VietQR…</p>
          )}
          <p>
            Ngân hàng (BIN) {bank.bin} · Số tài khoản <strong>{bank.account}</strong>
          </p>
          <p className="break-words">Chủ tài khoản {bank.name}</p>
          <p className="tabular-nums">
            Số tiền <strong>{formatVnd(intent.amount_vnd)}</strong>
          </p>
          <p>
            Nội dung chuyển khoản <code>{intent.payment_code}</code>
          </p>
          <button type="button" className="btn-secondary" onClick={onCopy}>
            Sao chép nội dung
          </button>
          <span role="status">{copy}</span>
          <p>Chuyển trước {vnDate(intent.expires_at)} (giờ Việt Nam).</p>
        </>
      )}
    </div>
  );
}

export function RenewalSummary({ overview }: { overview: RenewalOverview }) {
  const current = overview.current;
  return (
    <>
      {current ? (
        <div>
          <strong>{current.plan_name}</strong>
          <p>
            {vnDate(current.period_start)} – {vnDate(current.period_end)}
          </p>
          {current.paid_through !== current.period_end && (
            <p>Đã thanh toán đến {vnDate(current.paid_through)}</p>
          )}
          <p
            role="status"
            className={current.status !== 'ACTIVE' ? 'font-semibold text-(--status-warn-text)' : ''}
          >
            {states[current.status]}
          </p>
        </div>
      ) : (
        <p>Chưa có gói trả trước. Chọn gói và kỳ hạn bên dưới.</p>
      )}
      <details>
        <summary className="cursor-pointer font-medium">
          Lịch sử thanh toán ({overview.history.length} gần nhất)
        </summary>
        {overview.history.length ? (
          <ul className="divide-y">
            {overview.history.map((p) => (
              <li key={p.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span>
                  {vnDate(p.paid_at)} · <code>{p.payment_code}</code>
                </span>
                <span className="tabular-nums">{formatVnd(p.amount_vnd)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p>Chưa ghi nhận khoản thanh toán.</p>
        )}
      </details>
    </>
  );
}

export async function requestBilling<T>(
  path: string,
  token: string,
  signal: AbortSignal | undefined,
  price: string | undefined,
  onStatus: (status: number, correlation: string | null) => void
): Promise<T> {
  const res = await fetch(base + path, {
    method: price ? 'POST' : 'GET',
    cache: 'no-store',
    signal,
    headers: {
      Authorization: 'Bearer ' + token,
      ...(price && { 'Content-Type': 'application/json' }),
    },
    ...(price && { body: JSON.stringify({ price_id: price }) }),
  });
  let correlation = res.headers.get('x-correlation-id');
  const failure = res.ok ? null : await res.json().catch(() => null);
  if (res.status === 401 && !correlation)
    correlation =
      typeof failure?.meta?.correlation_id === 'string' ? failure.meta.correlation_id : null;
  onStatus(res.status, correlation);
  if (!res.ok)
    throw new BillingRequestError(
      res.status,
      typeof failure?.error?.code === 'string' ? failure.error.code : null
    );
  return (await res.json()).data;
}

export function RenewalPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [state, dispatch] = useReducer(checkoutReducer, initialCheckout);
  const [elapsedIntentId, setElapsedIntentId] = useState<string | null>(null);
  const [choice, setChoice] = useState('');
  const [denied, setDenied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copy, setCopy] = useState('');
  const [reload, setReload] = useState(0);
  const sending = useRef(false);
  const issued = useRef(0);
  const explicit = useRef(false);
  const ticket = useCallback(() => ++issued.current, []);
  const call = useCallback(
    async <T,>(path: string, signal?: AbortSignal, price?: string): Promise<T> => {
      const session = beginLedgerSession(token);
      return requestBilling<T>(path, token, signal, price, (status, correlation) => {
        if (status === 401) onSessionInvalid(session, correlation);
        if (status === 403) setDenied(true);
      });
    },
    [token, onSessionInvalid]
  );
  const fail = useCallback(
    (err: unknown, notice?: string) =>
      dispatch({ type: 'failed', at: ticket(), closure: isClosure(err), notice }),
    [ticket]
  );

  useEffect(() => {
    const ctrl = new AbortController();
    const started = ticket();
    // D23: only the shop's own "Tải lại" may make a checkout payable again.
    if (explicit.current) {
      explicit.current = false;
      dispatch({ type: 'reload', ticket: started });
    }
    Promise.all([
      call<PrepaidOffer[]>('plans', ctrl.signal).catch((err: unknown) => {
        // D22: a closure from /plans applies now, not after the overview answers.
        if (isClosure(err)) {
          if (!ctrl.signal.aborted) fail(err);
          return [];
        }
        throw err;
      }),
      call<RenewalOverview>('subscription', ctrl.signal),
    ])
      .then(([offers, overview]) => {
        if (!ctrl.signal.aborted)
          dispatch({ type: 'loaded', ticket: started, at: ticket(), offers, overview });
      })
      .catch((err: unknown) => {
        if (!ctrl.signal.aborted)
          fail(err, 'Chưa tải được gói và lịch sử thanh toán. Vui lòng bấm Tải lại.');
      });
    return () => ctrl.abort();
  }, [call, fail, ticket, reload]);

  const { intent, overview, offers, closed, notice, gen } = state;
  const live = !denied && !closed;
  const bankAvailable = !!payableBank(state);
  const pendingId = live && bankAvailable && intent ? intent.id : null;
  // D13: keep polling while the payment is being checked after the deadline.
  const watchId = live && intent && watchesIntent(intent.status) ? intent.id : null;
  const expiresAt = intent?.expires_at;
  useEffect(() => {
    if (!pendingId) return;
    const ctrl = new AbortController();
    const started = ticket();
    call<string>('payment-intents/' + pendingId + '/qr', ctrl.signal)
      .then((src) => {
        if (!ctrl.signal.aborted)
          dispatch({ type: 'qr', ticket: started, id: pendingId, gen, src });
      })
      .catch((err: unknown) => {
        // D22: any QR error hides the bank details; there is no manual-transfer fallback.
        if (!ctrl.signal.aborted) fail(err);
      });
    return () => ctrl.abort();
  }, [pendingId, gen, call, fail, ticket]);
  useEffect(() => {
    if (!watchId || !expiresAt) return;
    const ctrl = new AbortController();
    const path = 'payment-intents/' + watchId;
    let timer: ReturnType<typeof setTimeout>;
    // Hide transfer instructions at the deadline. A receipt may already have settled the intent.
    const expiryTimer = setTimeout(
      () => setElapsedIntentId(watchId),
      Math.max(0, Date.parse(expiresAt) - Date.now())
    );
    // D20: the overview refresh after a final poll outlives this effect (no abort signal).
    const refresh = () => {
      const started = ticket();
      return call<RenewalOverview>('subscription').then((updated) =>
        dispatch({ type: 'overview', ticket: started, at: ticket(), overview: updated })
      );
    };
    async function poll() {
      const started = ticket();
      try {
        const result = await call<RenewalIntent>(path, ctrl.signal);
        if (ctrl.signal.aborted) return;
        // D19: PAID (or REVIEW) removes the QR and bank details now; the refresh follows.
        settlePoll(
          result,
          (shown) => {
            dispatch({ type: 'intent', ticket: started, at: ticket(), intent: shown });
            if (shown.status !== 'PENDING') setCopy('');
          },
          refresh
        );
        if (!watchesIntent(result.status)) return;
      } catch (err) {
        if (ctrl.signal.aborted) return;
        fail(err);
        // D12: renewal was closed. Stop polling.
        if (isClosure(err)) return;
      }
      timer = setTimeout(poll, 5000);
    }
    timer = setTimeout(poll, 5000);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
      clearTimeout(expiryTimer);
    };
  }, [watchId, expiresAt, call, fail, ticket]);

  const price = offers.find((p) => p.id === choice) ?? offers[0];
  async function pay() {
    if (!price || sending.current || denied || closed) return;
    sending.current = true;
    setBusy(true);
    const started = ticket();
    try {
      const result = await call<RenewalIntent>('payment-intents', undefined, price.id);
      setCopy('');
      dispatch({ type: 'intent', ticket: started, at: ticket(), intent: result });
    } catch (err) {
      if (err instanceof BillingRequestError && err.code === 'PAYMENT_IN_PROGRESS') {
        // D13: an earlier request is still open or being checked. Show it instead of a new one.
        setReload((n) => n + 1);
        return;
      }
      fail(
        err,
        'Chưa xác định được yêu cầu thanh toán. Bấm Tải lại để kiểm tra trước khi tạo yêu cầu khác.'
      );
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const checkingDeadline =
    intent?.status === 'PENDING' && elapsedIntentId === intent.id && intent.id === watchId;
  // D20: money held for review (REVIEW, legacy MISMATCH) is shown instead of the plan picker.
  const held = intent?.status === 'REVIEW' || intent?.status === 'MISMATCH';
  return (
    <section aria-labelledby="renewal-title" className="modern-card min-w-0 space-y-4 p-4 sm:p-6">
      <h2 id="renewal-title" className="text-xl font-semibold">
        Gói cước và gia hạn
      </h2>
      {denied ? (
        <p role="alert">Bạn cần quyền thanh toán trên toàn cửa hàng để xem và gia hạn gói.</p>
      ) : (
        <>
          {notice && (
            <div role="alert">
              {notice}{' '}
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  explicit.current = true;
                  setReload((n) => n + 1);
                }}
              >
                Tải lại
              </button>
            </div>
          )}
          {!overview && !notice && <p role="status">Đang tải thông tin gói…</p>}
          {overview && (
            <>
              <RenewalSummary overview={overview} />
              {closed ? (
                <RenewalClosed />
              ) : price && !watchId && !held && !notice ? (
                <div className="space-y-2">
                  <label htmlFor="renewal-price" className="block font-medium">
                    Gói và kỳ hạn
                  </label>
                  <select
                    id="renewal-price"
                    className="w-full max-w-md rounded border p-2"
                    value={price.id}
                    disabled={busy}
                    onChange={(e) => setChoice(e.target.value)}
                  >
                    {offers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.plan_name} · {p.term_months} tháng
                      </option>
                    ))}
                  </select>
                  <p className="tabular-nums">
                    Giá gói {formatVnd(price.net_vnd)} ·{' '}
                    {price.vat_treatment === 'KCT'
                      ? 'Không chịu thuế GTGT'
                      : 'VAT ' + price.vat_treatment.slice(3) + '%'}{' '}
                    · Tiền thuế {formatVnd(price.amount_vnd - price.net_vnd)}
                  </p>
                  <p className="font-semibold tabular-nums">
                    Tổng thanh toán {formatVnd(price.amount_vnd)}
                  </p>
                  <button type="button" className="btn-primary" disabled={busy} onClick={pay}>
                    {busy ? 'Đang tạo yêu cầu…' : 'Thanh toán'}
                  </button>
                </div>
              ) : (
                !price && !held && !notice && <p>Chưa có gói mở bán.</p>
              )}
              {intent && !closed && (
                <RenewalCheckout
                  intent={intent}
                  bank={live ? payableBank(state, checkingDeadline) : null}
                  qr={shownQr(state)}
                  deadlinePassed={checkingDeadline}
                  copy={copy}
                  onCopy={async () => {
                    try {
                      await navigator.clipboard.writeText(intent.payment_code);
                      setCopy('Đã sao chép nội dung.');
                    } catch {
                      setCopy('Hãy chọn và sao chép mã hiển thị ở trên.');
                    }
                  }}
                />
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
