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
  const [qr, setQr] = useState('');
  const [copy, setCopy] = useState('');
  const [reload, setReload] = useState(0);
  const sending = useRef(false);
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
    Promise.all([
      call<PrepaidOffer[]>('plans', ctrl.signal).catch((err: unknown) => {
        if (err instanceof BillingRequestError && err.code === 'RENEWAL_NOT_ACTIVE') return null;
        throw err;
      }),
      call<RenewalOverview>('subscription', ctrl.signal),
    ])
      .then(([prices, summary]) => {
        if (ctrl.signal.aborted) return;
        setClosed(prices === null);
        setOffers(prices ?? []);
        setOverview(summary);
        setIntent(summary.pending);
        setQr('');
        setCopy('');
        setError('');
      })
      .catch(() => {
        if (!ctrl.signal.aborted)
          setError('Chưa tải được gói và lịch sử thanh toán. Vui lòng tải lại.');
      });
    return () => ctrl.abort();
  }, [call, reload]);

  const live = !denied && !closed;
  const pendingId = live && intent?.status === 'PENDING' ? intent.id : null;
  // D13: keep polling while the payment is being checked after the deadline.
  const watchId = live && intent && watchesIntent(intent.status) ? intent.id : null;
  const expiresAt = intent?.expires_at;
  useEffect(() => {
    if (!pendingId) return;
    const ctrl = new AbortController();
    call<string>('payment-intents/' + pendingId + '/qr', ctrl.signal)
      .then((src) => {
        if (!ctrl.signal.aborted) setQr(src);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setQr('failed');
      });
    return () => ctrl.abort();
  }, [pendingId, call]);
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
    async function poll() {
      try {
        const result = await call<RenewalIntent>(path, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (result.status === 'PAID') {
          const updated = await call<RenewalOverview>('subscription', ctrl.signal);
          if (ctrl.signal.aborted) return;
          setOverview(updated);
        }
        setIntent(result);
        setError('');
        if (!watchesIntent(result.status)) return;
      } catch (err) {
        if (ctrl.signal.aborted) return;
        if (pollFailure(err) === 'closed') {
          // D12: renewal was closed. Drop the QR and bank details now and stop polling.
          setClosed(true);
          setIntent(null);
          setQr('');
          call<RenewalOverview>('subscription', ctrl.signal)
            .then((updated) => {
              if (!ctrl.signal.aborted) setOverview(updated);
            })
            .catch(() => undefined);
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
      const result = await call<RenewalIntent>('payment-intents', undefined, price.id);
      setQr('');
      setCopy('');
      setIntent(result);
      setError('');
    } catch (err) {
      if (err instanceof BillingRequestError && err.code === 'RENEWAL_NOT_ACTIVE') {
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
  const bank = checkingDeadline || !pendingId ? null : intent?.bank;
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
              ) : price && !watchId ? (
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
                !price && <p>Chưa có gói mở bán.</p>
              )}
              {intent && !closed && (
                <div className="space-y-2 border-t pt-3">
                  <RenewalIntentStatus intent={intent} deadlinePassed={checkingDeadline} />
                  {pendingId && bank && (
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
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(intent.payment_code);
                            setCopy('Đã sao chép nội dung.');
                          } catch {
                            setCopy('Hãy chọn và sao chép mã hiển thị ở trên.');
                          }
                        }}
                      >
                        Sao chép nội dung
                      </button>
                      <span role="status">{copy}</span>
                      <p>Chuyển trước {vnDate(intent.expires_at)} (giờ Việt Nam).</p>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
