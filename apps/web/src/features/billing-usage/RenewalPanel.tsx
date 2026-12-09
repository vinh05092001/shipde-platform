'use client';

import Image from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';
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

/** D12: a poll that answers RENEWAL_NOT_ACTIVE closes the checkout instead of retrying. */
export function pollFailure(err: unknown): 'closed' | 'retry' {
  return err instanceof BillingRequestError && err.code === 'RENEWAL_NOT_ACTIVE'
    ? 'closed'
    : 'retry';
}

/**
 * D18: how the page answers a failed QR request. RENEWAL_NOT_ACTIVE closes the checkout. Any other
 * 4xx means the checkout is no longer open (paid, checking, held for review) and the page refreshes it.
 * Only a network or server/image failure keeps the manual-transfer fallback for a PENDING intent.
 */
export function qrFailure(err: unknown): 'closed' | 'refresh' | 'fallback' {
  if (!(err instanceof BillingRequestError) || err.status >= 500) return 'fallback';
  return err.code === 'RENEWAL_NOT_ACTIVE' ? 'closed' : err.status >= 400 ? 'refresh' : 'fallback';
}

/**
 * D20: orders the answers that change the checkout. A ticket is taken when a request starts and its
 * answer is applied only if no answer from a later request was applied first.
 */
export function createSequence() {
  let issued = 0;
  let applied = 0;
  return {
    next: () => ++issued,
    accept(ticket: number) {
      if (ticket <= applied) return false;
      applied = ticket;
      return true;
    },
    /** D21: a closure is applied now; every answer to a request started before it is dropped. */
    close() {
      applied = ++issued;
    },
  };
}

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
 * The status of the current request and, only while it is confirmed PENDING before its deadline,
 * the QR and bank details. `qr` is the image data URL, '' while loading, 'failed' after a
 * network or image failure (manual-transfer fallback) or 'refused' after a 4xx (D18).
 */
export function RenewalCheckout({
  intent,
  qr,
  deadlinePassed,
  copy,
  onCopy,
  onReload,
}: {
  intent: RenewalIntent;
  qr: string;
  deadlinePassed: boolean;
  copy: string;
  onCopy: () => void;
  onReload: () => void;
}) {
  const open = intent.status === 'PENDING' && !deadlinePassed;
  const bank = open && qr !== 'refused' ? intent.bank : null;
  return (
    <div className="space-y-2 border-t pt-3">
      <RenewalIntentStatus intent={intent} deadlinePassed={deadlinePassed} />
      {open && qr === 'refused' && (
        <p>
          Yêu cầu thanh toán vừa thay đổi. Đang cập nhật trạng thái; vui lòng chưa chuyển khoản.{' '}
          <button type="button" className="btn-secondary" onClick={onReload}>
            Tải lại thông tin
          </button>
        </p>
      )}
      {bank && (
        <>
          {qr && qr !== 'failed' ? (
            <Image
              unoptimized
              src={qr}
              width={260}
              height={260}
              alt="VietQR để thanh toán gói đã chọn"
              className="h-auto max-w-full"
            />
          ) : (
            <p>
              {qr === 'failed'
                ? 'Chưa tải được VietQR. Bạn có thể chuyển khoản theo thông tin bên dưới.'
                : 'Đang tải VietQR…'}
            </p>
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
  const [offers, setOffers] = useState<PrepaidOffer[]>([]);
  const [overview, setOverview] = useState<RenewalOverview | null>(null);
  const [intent, setIntent] = useState<RenewalIntent | null>(null);
  const [elapsedIntentId, setElapsedIntentId] = useState<string | null>(null);
  const [choice, setChoice] = useState('');
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  // The QR answer is kept per intent, so a reload or a new request never shows another intent's image.
  const [qrFor, setQrFor] = useState({ id: '', src: '' });
  const [copy, setCopy] = useState('');
  const [reload, setReload] = useState(0);
  const sending = useRef(false);
  const sequence = useRef(createSequence());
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

  useEffect(() => {
    const ctrl = new AbortController();
    const ticket = sequence.current.next();
    Promise.all([
      call<PrepaidOffer[]>('plans', ctrl.signal).catch((err: unknown) => {
        if (err instanceof BillingRequestError && err.code === 'RENEWAL_NOT_ACTIVE') return null;
        throw err;
      }),
      call<RenewalOverview>('subscription', ctrl.signal),
    ])
      .then(([prices, summary]) => {
        if (ctrl.signal.aborted) return;
        setOffers(prices ?? []);
        setError('');
        // D20/D21: an answer overtaken by a later poll, reload or closure is dropped, and never
        // reopens a checkout the page already showed as settled or closed.
        if (!sequence.current.accept(ticket)) return;
        setClosed(prices === null);
        setOverview(summary);
        setIntent((prev) => keepSettled(prev, summary.pending));
        setCopy('');
      })
      .catch(() => {
        if (!ctrl.signal.aborted)
          setError('Chưa tải được gói và lịch sử thanh toán. Vui lòng tải lại.');
      });
    return () => ctrl.abort();
  }, [call, reload]);

  const live = !denied && !closed;
  const pendingId = live && intent?.status === 'PENDING' ? intent.id : null;
  const qr = qrFor.id === pendingId ? qrFor.src : '';
  // D13: keep polling while the payment is being checked after the deadline.
  const watchId = live && intent && watchesIntent(intent.status) ? intent.id : null;
  const expiresAt = intent?.expires_at;
  useEffect(() => {
    if (!pendingId) return;
    const ctrl = new AbortController();
    call<string>('payment-intents/' + pendingId + '/qr', ctrl.signal)
      .then((src) => {
        if (!ctrl.signal.aborted) setQrFor({ id: pendingId, src });
      })
      .catch((err: unknown) => {
        if (ctrl.signal.aborted) return;
        const outcome = qrFailure(err);
        if (outcome === 'closed') {
          // D12/D18: renewal was closed. Show the closed notice, never a manual-transfer prompt.
          sequence.current.close();
          setClosed(true);
          setIntent(null);
          setQrFor({ id: '', src: '' });
          return;
        }
        // D18: a 4xx means this checkout is no longer open. Hide the bank details; the poll below
        // (or a reload) shows the new state. Only a network or image failure keeps the fallback.
        setQrFor({ id: pendingId, src: outcome === 'refresh' ? 'refused' : 'failed' });
      });
    return () => ctrl.abort();
  }, [pendingId, call, reload]);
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
    // D20: the overview refresh after a final poll outlives this effect (no abort signal), so the
    // history and paid-through date update even though polling stops.
    const refresh = () => {
      const ticket = sequence.current.next();
      return call<RenewalOverview>('subscription').then((updated) => {
        if (sequence.current.accept(ticket)) setOverview(updated);
      });
    };
    async function poll() {
      try {
        const ticket = sequence.current.next();
        const result = await call<RenewalIntent>(path, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (!sequence.current.accept(ticket)) {
          timer = setTimeout(poll, 5000);
          return;
        }
        // D19: PAID (or SUPERSEDED, REVIEW) removes the QR and bank details now; the overview
        // refresh follows and its failure never brings them back.
        settlePoll(
          result,
          (shown) => {
            setIntent(shown);
            setError('');
            if (shown.status !== 'PENDING') {
              setQrFor({ id: '', src: '' });
              setCopy('');
            }
          },
          refresh
        );
        if (!watchesIntent(result.status)) return;
      } catch (err) {
        if (ctrl.signal.aborted) return;
        if (pollFailure(err) === 'closed') {
          // D12: renewal was closed. Drop the QR and bank details now and stop polling.
          sequence.current.close();
          setClosed(true);
          setIntent(null);
          setQrFor({ id: '', src: '' });
          refresh().catch(() => undefined);
          return;
        }
        setError('Chưa kiểm tra được giao dịch. Hệ thống sẽ thử lại. Nếu đã chuyển, vui lòng chờ.');
      }
      timer = setTimeout(poll, 5000);
    }
    timer = setTimeout(poll, 5000);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
      clearTimeout(expiryTimer);
    };
  }, [watchId, expiresAt, call]);

  const price = offers.find((p) => p.id === choice) ?? offers[0];
  async function pay() {
    if (!price || sending.current || denied || closed) return;
    sending.current = true;
    setBusy(true);
    try {
      const ticket = sequence.current.next();
      const result = await call<RenewalIntent>('payment-intents', undefined, price.id);
      if (!sequence.current.accept(ticket)) return;
      setQrFor({ id: '', src: '' });
      setCopy('');
      setIntent(result);
      setError('');
    } catch (err) {
      if (err instanceof BillingRequestError && err.code === 'RENEWAL_NOT_ACTIVE') {
        sequence.current.close();
        setClosed(true);
        setIntent(null);
        return;
      }
      if (err instanceof BillingRequestError && err.code === 'PAYMENT_IN_PROGRESS') {
        // D13: an earlier request is still open or being checked. Show it instead of a new one.
        setReload((n) => n + 1);
        return;
      }
      setOverview(null);
      setError(
        'Chưa xác định được yêu cầu thanh toán. Tải lại để kiểm tra trước khi tạo yêu cầu khác.'
      );
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const checkingDeadline = pendingId !== null && elapsedIntentId === pendingId;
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
          {error && (
            <div role="alert">
              {error}{' '}
              {!watchId && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setReload((n) => n + 1)}
                >
                  Tải lại thông tin
                </button>
              )}
            </div>
          )}
          {!overview && !error && <p role="status">Đang tải thông tin gói…</p>}
          {overview && (
            <>
              <RenewalSummary overview={overview} />
              {closed ? (
                <RenewalClosed />
              ) : price && !watchId && !held ? (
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
                !price && !held && <p>Chưa có gói mở bán.</p>
              )}
              {intent && !closed && (
                <RenewalCheckout
                  intent={intent}
                  qr={qr}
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
                  onReload={() => setReload((n) => n + 1)}
                />
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
