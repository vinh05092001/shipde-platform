'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { components } from '@shipde/contracts';
import { Button } from '@/components/ui/button';
import { readBrowserSession, sessionFetch as fetch } from '@/lib/session-transport';
import {
  DecisionDialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

type Receipt = components['schemas']['SepayReceipt'];
const root = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001') + '/api/v1/admin/billing';
const vnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });
const pageSize = 50;
const unavailable = 'Chưa tải được giao dịch. Vui lòng tải lại.';
const denied = 'Bạn không có quyền xử lý giao dịch gia hạn.';
const current = (token: string) => readBrowserSession() === token;

export function RenewalRefundQueue({ token }: { token: string }) {
  const [page, setPage] = useState(1);
  const [version, reload] = useState(0);
  const [rows, setRows] = useState<Receipt[] | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [selected, select] = useState<Receipt | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const refresh = () => reload((v) => v + 1);

  useEffect(() => {
    const abort = new AbortController();
    const live = () => !abort.signal.aborted && current(token);
    void (async () => {
      try {
        const response = await fetch(root + '/unmatched?page=' + page, {
          headers: { Authorization: 'Bearer ' + token },
          cache: 'no-store',
          signal: abort.signal,
        });
        if (!live()) return;
        if (response.status === 401 || response.status === 403) {
          setError(denied);
          return;
        }
        if (!response.ok) throw new Error();
        const body = await response.json();
        if (!Array.isArray(body.data)) throw new Error();
        if (live()) setRows(body.data);
      } catch {
        if (live()) setError(unavailable);
      }
    })();
    return () => abort.abort();
  }, [page, version, token]);

  function load(next = page) {
    setRows(null);
    setError('');
    setPage(next);
    refresh();
  }

  return (
    <section aria-labelledby="renewal-receipt-title" className="modern-card grid gap-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="renewal-receipt-title" ref={title} tabIndex={-1} className="text-lg font-semibold">
          Giao dịch gia hạn chờ xử lý
        </h2>
        <Button type="button" variant="outline" onClick={() => load()}>
          Tải lại giao dịch
        </Button>
      </div>
      {success && <p role="status">{success}</p>}
      {error ? (
        <p role="alert">{error}</p>
      ) : !rows ? (
        <p role="status">Đang tải giao dịch…</p>
      ) : rows.length === 0 ? (
        <p>Không có giao dịch ở trang này.</p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((row) => (
            <li
              key={row.sepay_id}
              className="flex flex-wrap items-center justify-between gap-2 py-3"
            >
              <span>
                SePay <strong>{row.sepay_id}</strong> · {vnd.format(row.amount_vnd)}
                {row.code && (
                  <>
                    {' '}
                    · Nội dung gia hạn: <code>{row.code}</code>
                  </>
                )}
                {row.reference && (
                  <>
                    {' '}
                    · Mã tham chiếu khoản đến: <code className="break-all">{row.reference}</code>
                  </>
                )}
              </span>
              {row.refund_eligible ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setSuccess('');
                    select(row);
                  }}
                >
                  Ghi nhận hoàn tiền
                </Button>
              ) : (
                <span className="text-sm text-muted-foreground">
                  Chưa đủ điều kiện ghi nhận hoàn tiền
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {rows && (
        <nav aria-label="Phân trang giao dịch gia hạn" className="flex items-center gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={page === 1}
            onClick={() => load(page - 1)}
          >
            Trang trước
          </Button>
          <span>Trang {page}</span>
          <Button
            type="button"
            variant="outline"
            disabled={rows.length < pageSize || page === 99999}
            onClick={() => load(page + 1)}
          >
            Trang sau
          </Button>
        </nav>
      )}
      {selected && (
        <RefundDialog
          row={selected}
          token={token}
          onCancel={() => select(null)}
          onDenied={() => {
            select(null);
            setRows(null);
            setError(denied);
          }}
          onSaved={() => {
            select(null);
            setSuccess('Đã ghi nhận khoản hoàn tiền ngoài hệ thống.');
            title.current?.focus();
            load();
          }}
        />
      )}
    </section>
  );
}

function RefundDialog({
  row,
  token,
  onCancel,
  onDenied,
  onSaved,
}: {
  row: Receipt;
  token: string;
  onCancel: () => void;
  onDenied: () => void;
  onSaved: () => void;
}) {
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !reference.trim() || !reason.trim() || !current(token)) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(
        root + '/transactions/' + encodeURIComponent(row.sepay_id) + '/refund-outside-system',
        {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ evidence_reference: reference.trim(), reason: reason.trim() }),
        }
      );
      const body = await response.json().catch(() => null);
      if (!current(token)) return;
      if (response.ok && body?.data?.refunded === true) {
        onSaved();
      } else if (response.status === 403 && body?.error?.code === 'MFA_FRESH_AUTH_REQUIRED') {
        setError('Hãy đăng nhập lại bằng xác thực hai yếu tố rồi thử lại.');
      } else if (response.status === 401 || response.status === 403) {
        onDenied();
      } else if (response.status === 404 || response.status === 409) {
        setError('Giao dịch đã thay đổi. Hãy đóng hộp thoại và tải lại danh sách.');
      } else if (response.status === 400) {
        setError('Kiểm tra mã chứng từ và lý do. Không nhập thông tin nhạy cảm.');
      } else {
        throw new Error();
      }
    } catch {
      if (current(token))
        setError('Chưa xác nhận được kết quả. Bạn có thể thử lại với cùng mã chứng từ và lý do.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <DecisionDialog busy={busy} onCancel={onCancel}>
      <DialogHeader>
        <DialogTitle>Ghi nhận đã hoàn tiền ngoài hệ thống</DialogTitle>
        <DialogDescription>
          SePay {row.sepay_id} · {vnd.format(row.amount_vnd)}. Chỉ xác nhận sau khi đã hoàn đủ khoản
          nhận này. Thao tác không chuyển tiền hoặc gia hạn gói.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={submit}>
        <DialogBody className="grid gap-3">
          <label className="grid gap-1">
            Mã tham chiếu chứng từ hoàn tiền
            <input
              className="rounded-md border border-input bg-background p-2"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              maxLength={128}
              required
              disabled={busy}
            />
          </label>
          <label className="grid gap-1">
            Lý do ghi nhận
            <input
              className="rounded-md border border-input bg-background p-2"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={240}
              required
              disabled={busy}
            />
          </label>
          {error && <p role="alert">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
            Hủy
          </Button>
          <Button type="submit" disabled={busy || !reference.trim() || !reason.trim()}>
            {busy ? 'Đang ghi nhận…' : 'Xác nhận đã hoàn tiền'}
          </Button>
        </DialogFooter>
      </form>
    </DecisionDialog>
  );
}
