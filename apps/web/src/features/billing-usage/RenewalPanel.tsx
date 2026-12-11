'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import Image from 'next/image';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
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
    readonly code: string | null,
    /** The API's own message (canonical error envelope), when it sent one. */
    readonly serverMessage: string | null = null
  ) {
    super('billing');
  }
}

/**
 * QA 09/12: a create the API definitely refused, as opposed to one whose outcome is unknown. The API
 * answers every create refusal with its canonical error envelope from inside the create transaction,
 * which rolls back, so a 4xx (other than 408) or a 503 SERVICE_UNAVAILABLE carrying an error code
 * and message means the request reached the API and no new checkout was committed. Network loss, a
 * timeout, any other 5xx, or an answer without the envelope (a proxy page) stays "unknown". Either
 * way the failed step hides bank details and the QR (D22/D24); the API still allows at most one open
 * intent per shop (D20), so this only changes the words, never what can be paid.
 */
export function createRefusal(err: unknown): string | null {
  if (!(err instanceof BillingRequestError) || !err.code || !err.serverMessage) return null;
  const definite =
    (err.status >= 400 && err.status < 500 && err.status !== 408) ||
    (err.status === 503 && err.code === 'SERVICE_UNAVAILABLE');
  if (!definite) return null;
  const reason = err.serverMessage.trim().replace(/[.。]+$/, '');
  return `Không tạo được yêu cầu thanh toán: ${reason}. Bạn chưa cần chuyển khoản; vui lòng thử lại sau hoặc liên hệ bộ phận thanh toán.`;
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

const heldForReview = (status: RenewalIntent['status'] | undefined) =>
  status === 'REVIEW' || status === 'MISMATCH';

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
 * D24: what the page shows. The panel runs at most one request at a time (RenewalController), so
 * answers arrive in the order they were requested. D23's unpayable marks stay as defence in depth:
 * an answer that reduces payability (PAID, REVIEW, MISMATCH, EXPIRED, CHECKING, bank details null,
 * nothing pending or another (held) intent pending, an error, RENEWAL_NOT_ACTIVE) marks the intent,
 * and a marked intent never shows bank details again until the shop's own "Tải lại".
 */
export type CheckoutState = {
  overview: RenewalOverview | null;
  offers: PrepaidOffer[];
  intent: RenewalIntent | null;
  qr: { id: string; src: string } | null;
  unpayable: string[];
  notice: string;
  closed: boolean;
};
export const initialCheckout: CheckoutState = {
  overview: null,
  offers: [],
  intent: null,
  qr: null,
  unpayable: [],
  notice: '',
  closed: false,
};
export type CheckoutAction =
  | { type: 'loaded'; explicit: boolean; offers: PrepaidOffer[] | null; overview: RenewalOverview }
  | { type: 'overview'; overview: RenewalOverview }
  | { type: 'intent'; intent: RenewalIntent }
  | { type: 'qr'; id: string; src: string }
  | { type: 'failed'; closure: boolean; notice?: string };

const closedNotice = 'Chưa thể gia hạn gói lúc này. Bấm Tải lại để kiểm tra lại.';
const payable = (
  intent: RenewalIntent | null | undefined
): intent is RenewalIntent & { bank: NonNullable<RenewalIntent['bank']> } =>
  intent?.status === 'PENDING' && !!intent.bank;
const mark = (marks: string[], id: string | undefined) =>
  id && !marks.includes(id) ? [...marks, id] : marks;

/** Applies an intent seen in an answer: a payable one only if it carries no mark. */
function see(state: CheckoutState, answer: RenewalIntent | null): CheckoutState {
  const shown = state.intent;
  if (payable(answer)) {
    if (state.unpayable.includes(answer.id)) return state;
    return {
      ...state,
      intent: keepSettled(shown, answer),
      qr: state.qr?.id === answer.id ? state.qr : null,
    };
  }
  let unpayable = state.unpayable;
  if (shown && watchesIntent(shown.status) && shown.id !== answer?.id)
    unpayable = mark(unpayable, shown.id);
  unpayable = mark(unpayable, answer?.id);
  const intent = answer
    ? keepSettled(shown, answer)
    : shown && watchesIntent(shown.status)
      ? null
      : shown;
  return { ...state, unpayable, intent, qr: null };
}

export function checkoutReducer(state: CheckoutState, action: CheckoutAction): CheckoutState {
  switch (action.type) {
    case 'failed':
      // Any error hides the bank details until the shop's own reload; a closure also closes renewal.
      return {
        ...state,
        notice: action.notice ?? (action.closure ? closedNotice : failureNotice),
        qr: null,
        unpayable: mark(state.unpayable, state.intent?.id),
        ...(action.closure && { closed: true, intent: null }),
      };
    case 'qr':
      return payableBank(state) && state.intent?.id === action.id
        ? { ...state, qr: { id: action.id, src: action.src } }
        : state;
    case 'intent':
      return see(state, action.intent);
    case 'overview':
      return see({ ...state, overview: action.overview }, action.overview.pending);
    default: {
      const base: CheckoutState = action.explicit
        ? {
            ...state,
            ...(heldForReview(state.intent?.status) &&
              !action.overview.pending && { intent: null }),
            unpayable: [],
            notice: '',
            closed: false,
          }
        : state;
      const next = { ...base, overview: action.overview };
      if (action.offers === null)
        return {
          ...next,
          closed: true,
          intent: null,
          qr: null,
          notice: next.notice || closedNotice,
        };
      return see({ ...next, offers: action.offers }, action.overview.pending);
    }
  }
}

/** D22/D23: bank details only for a payable intent with no mark, renewal open and no notice. */
export function payableBank(state: CheckoutState, deadlinePassed = false) {
  const intent = state.intent;
  return !state.closed &&
    !state.notice &&
    payable(intent) &&
    !state.unpayable.includes(intent.id) &&
    !deadlinePassed
    ? intent.bank
    : null;
}
/** The QR fetched for the shown payable intent, or ''. */
export function shownQr(state: CheckoutState) {
  return payableBank(state) && state.qr && state.qr.id === state.intent?.id ? state.qr.src : '';
}

type Request = <T>(path: string, price?: string) => Promise<T>;

/** A create POST the API definitely refused; its message is the notice shown. */
class CreateRefused extends Error {}

/**
 * D24: the panel's only way to reach the API. One step runs at a time: a step (load, create, poll)
 * makes its requests one after the other and applies each result before the next request starts.
 * While a step runs, starting another one is refused (buttons are disabled, a poll tick is skipped).
 * After an error no further step runs except the shop's own reload or a create.
 */
export class RenewalController {
  private current: CheckoutState = initialCheckout;
  private running = false;
  private disposed = false;
  private readonly listeners = new Set<() => void>();
  snapshot = { state: this.current, busy: false };
  constructor(private readonly request: Request) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  /** Mounted (again, e.g. under React StrictMode): results are applied. */
  attach() {
    this.disposed = false;
  }
  /** Unmounted: results that still arrive are ignored. */
  dispose() {
    this.disposed = true;
  }
  private publish() {
    this.snapshot = { state: this.current, busy: this.running };
    for (const listener of this.listeners) listener();
  }
  private apply(action: CheckoutAction) {
    if (this.disposed) return;
    this.current = checkoutReducer(this.current, action);
    this.publish();
  }
  /** Runs one step if none is running. Returns false when refused. */
  private async step(
    work: () => Promise<void>,
    notice?: string,
    refusal?: (err: unknown) => string | null
  ) {
    if (this.running || this.disposed) return false;
    this.running = true;
    this.publish();
    try {
      await work();
    } catch (err) {
      const closure = isClosure(err);
      const refused = closure ? null : (refusal?.(err) ?? null);
      this.apply({ type: 'failed', closure, notice: refused ?? notice });
    } finally {
      this.running = false;
      if (!this.disposed) this.publish();
    }
    return true;
  }
  /** Fetches the QR of the shown checkout when it is payable (part of the same step). */
  private async qr() {
    const id = payableBank(this.current) ? this.current.intent?.id : undefined;
    if (!id) return;
    const src = await this.request<string>('payment-intents/' + id + '/qr');
    this.apply({ type: 'qr', id, src });
  }
  /** The full overview: /subscription, then /plans, applied once. */
  load(explicit = false) {
    return this.step(async () => {
      const overview = await this.request<RenewalOverview>('subscription');
      const offers = await this.request<PrepaidOffer[]>('plans').catch((err: unknown) => {
        if (isClosure(err)) return null;
        throw err;
      });
      this.apply({ type: 'loaded', explicit, offers, overview });
      await this.qr();
    }, 'Chưa tải được gói và lịch sử thanh toán. Vui lòng bấm Tải lại.');
  }
  /** Creates (or resumes) a checkout. PAYMENT_IN_PROGRESS shows the request in progress instead. */
  create(priceId: string) {
    return this.step(
      async () => {
        try {
          this.apply({
            type: 'intent',
            intent: await this.request<RenewalIntent>('payment-intents', priceId),
          });
        } catch (err) {
          if (!(err instanceof BillingRequestError && err.code === 'PAYMENT_IN_PROGRESS')) {
            // Only the POST's own definite refusal is worded as one; a later QR failure is not.
            const refused = isClosure(err) ? null : createRefusal(err);
            throw refused ? new CreateRefused(refused) : err;
          }
          const overview = await this.request<RenewalOverview>('subscription');
          this.apply({ type: 'overview', overview });
          return;
        }
        await this.qr();
      },
      // Unknown outcome (network loss, timeout, other 5xx): the request may have been created.
      'Chưa xác định được yêu cầu thanh toán. Bấm Tải lại để kiểm tra trước khi tạo yêu cầu khác.',
      (err) => (err instanceof CreateRefused ? err.message : null)
    );
  }
  /**
   * One poll tick: skipped while a step runs, after an error or when nothing is being watched.
   * D19: a final answer (PAID, REVIEW…) is applied at once, then the overview is refreshed.
   */
  poll() {
    const { intent, notice, closed } = this.current;
    if (
      !intent ||
      notice ||
      closed ||
      !(watchesIntent(intent.status) || heldForReview(intent.status))
    )
      return Promise.resolve(false);
    return this.step(async () => {
      const answer = await this.request<RenewalIntent>('payment-intents/' + intent.id);
      this.apply({ type: 'intent', intent: answer });
      if (watchesIntent(answer.status) || heldForReview(answer.status)) return;
      this.apply({
        type: 'overview',
        overview: await this.request<RenewalOverview>('subscription'),
      });
    });
  }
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
      {intent.refunded
        ? 'Khoản chuyển khoản đã được hoàn. Bạn có thể tạo yêu cầu mới.'
        : deadlinePassed && intent.status === 'PENDING'
          ? checkingText
          : outcomes[intent.status]}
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
      typeof failure?.error?.code === 'string' ? failure.error.code : null,
      typeof failure?.error?.message === 'string' ? failure.error.message : null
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
  const [denied, setDenied] = useState(false);
  const [elapsedIntentId, setElapsedIntentId] = useState<string | null>(null);
  const [choice, setChoice] = useState('');
  const [copy, setCopy] = useState('');
  const controller = useMemo(
    () =>
      new RenewalController(<T,>(path: string, price?: string) => {
        const session = beginLedgerSession(token);
        return requestBilling<T>(path, token, undefined, price, (status, correlation) => {
          if (status === 401) onSessionInvalid(session, correlation);
          if (status === 403) setDenied(true);
        });
      }),
    [token, onSessionInvalid]
  );
  const { state, busy } = useSyncExternalStore(
    controller.subscribe,
    () => controller.snapshot,
    () => controller.snapshot
  );
  useEffect(() => {
    controller.attach();
    void controller.load();
    // D13/D24: a poll tick runs only when the panel is idle and something is being watched.
    const timer = setInterval(() => void controller.poll(), 5000);
    return () => {
      clearInterval(timer);
      controller.dispose();
    };
  }, [controller]);

  const { intent, overview, offers, closed, notice } = state;
  const live = !denied && !closed;
  const watchId = live && intent && watchesIntent(intent.status) ? intent.id : null;
  const expiresAt = intent?.expires_at;
  useEffect(() => {
    if (!watchId || !expiresAt) return;
    // Hide transfer instructions at the deadline. A receipt may already have settled the intent.
    const timer = setTimeout(
      () => setElapsedIntentId(watchId),
      Math.max(0, Date.parse(expiresAt) - Date.now())
    );
    return () => clearTimeout(timer);
  }, [watchId, expiresAt]);

  const price = offers.find((p) => p.id === choice) ?? offers[0];
  const checkingDeadline =
    intent?.status === 'PENDING' && elapsedIntentId === intent.id && intent.id === watchId;
  // D20: money held for review (REVIEW, legacy MISMATCH) is shown instead of the plan picker.
  const held = heldForReview(intent?.status);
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
                disabled={busy}
                onClick={() => void controller.load(true)}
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
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy}
                    onClick={() => {
                      setCopy('');
                      void controller.create(price.id);
                    }}
                  >
                    {busy ? 'Đang xử lý…' : 'Thanh toán'}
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
