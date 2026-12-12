'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { ChangedCarrierQuote, QuoteSnapshotCaptureRequest } from '@shipde/contracts';
import { Button } from '@/components/ui/button';
import { sessionFetch } from '@/lib/session-transport';
import { formatVnd } from '../finding-cases/case-labels';
import { quoteServiceLabel } from '../live-quotes/quote-service-label';
import {
  decodeSelectedQuote,
  decodeChangedQuote,
  type DecodedQuoteSnapshot,
} from '../quote-snapshots/quote-snapshots-api';
import { formatDateTime, isDateTime } from '../shipment-drafts/date-time';
import type { ShipmentDraft } from '../shipment-drafts/draft-api';
import { comparedPrice, priceKey, type ComparisonChoice } from './comparison-choice';
import { newCreateKey } from './create-api';

type Choice = Extract<ComparisonChoice, { kind: 'selected' }>;
type Price = Pick<ChangedCarrierQuote, 'total_fee_vnd' | 'fetched_at'>;
const missing = 'Chưa có dữ liệu';
function priorPrice(choice: Choice): Price | null {
  const at = choice.comparedAt;
  if (!isDateTime(at)) return null;
  try {
    const total_fee_vnd = comparedPrice(
      sessionStorage.getItem(priceKey(choice.account, choice.service, at))
    );
    return total_fee_vnd === null ? null : { total_fee_vnd, fetched_at: at };
  } catch {
    return null;
  }
}

export function DraftQuote({
  token,
  draft,
  choice,
  carrier,
  ready,
  onExpired,
  sending,
  book,
}: {
  token: string;
  draft: ShipmentDraft;
  choice: Choice;
  carrier: string;
  ready: boolean;
  onExpired: () => void;
  sending: boolean;
  book: (id: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<DecodedQuoteSnapshot | null>(null);
  const [price, setPrice] = useState(() => priorPrice(choice));
  const [change, setChange] = useState<{ previous: Price; current: ChangedCarrierQuote } | null>(
    null
  );
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const busy = useRef<AbortController | null>(null);
  const key = useRef<string | null>(null);
  useEffect(() => () => busy.current?.abort(), []);
  useEffect(() => {
    if (!snapshot) return;
    const timer = setTimeout(
      () => {
        setSnapshot(null);
        setMessage('Báo giá đã hết hạn. Hãy xác nhận báo giá mới.');
      },
      Math.max(0, Date.parse(snapshot.expires_at) - Date.now())
    );
    return () => clearTimeout(timer);
  }, [snapshot]);
  const locked = !ready || sending || pending || forbidden;
  async function capture(displayed: Price) {
    if (locked || busy.current) return;
    const controller = new AbortController();
    busy.current = controller;
    setPending(true);
    setSnapshot(null);
    setMessage('');
    key.current ??= newCreateKey();
    try {
      const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
      const res = await sessionFetch(
        base + '/api/v1/orders/' + encodeURIComponent(draft.source_order_id) + '/quote-snapshots',
        {
          method: 'POST',
          cache: 'no-store',
          signal: controller.signal,
          headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
            'Idempotency-Key': key.current,
          },
          body: JSON.stringify({
            draft_id: draft.id,
            version: draft.version,
            carrier_account_id: choice.account,
            service_code: choice.service,
            total_fee_vnd: displayed.total_fee_vnd,
          } satisfies QuoteSnapshotCaptureRequest),
        }
      );
      if (res.status === 401) {
        onExpired();
        return;
      }
      if (res.status === 403) {
        setForbidden(true);
        setMessage('Bạn không có quyền xác nhận báo giá cho đơn này.');
        return;
      }
      const json = await res.json();
      controller.signal.throwIfAborted();
      if (!res.ok) {
        if (res.status < 500) key.current = null;
        if (res.status === 409) {
          const current = decodeChangedQuote(
            json,
            carrier,
            choice.service,
            displayed.total_fee_vnd
          );
          if (current) {
            setChange({ previous: displayed, current });
            return;
          }
        }
        setMessage(
          res.status === 422 && typeof json.error?.message === 'string'
            ? json.error.message
            : res.status === 409
              ? 'Bản nháp hoặc báo giá đã thay đổi. Hãy tải lại bản nháp.'
              : 'Chưa xác minh được báo giá. Hãy thử lại.'
        );
        return;
      }
      const quote = decodeSelectedQuote(
        json.data,
        draft.source_order_id,
        choice.account,
        carrier,
        choice.service,
        displayed.total_fee_vnd
      );
      key.current = null;
      if (Date.parse(quote.expires_at) <= Date.now()) {
        setMessage('Báo giá đã hết hạn. Hãy xác nhận báo giá mới.');
        return;
      }
      setPrice({ total_fee_vnd: quote.total_payable_vnd, fetched_at: quote.received_at });
      setChange(null);
      setSnapshot(quote);
    } catch {
      if (!controller.signal.aborted) setMessage('Chưa xác minh được báo giá. Hãy thử lại.');
    } finally {
      busy.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  const sla = snapshot?.normalized.sla as { estimated_delivery_at?: unknown } | null;
  const eta = formatDateTime(sla?.estimated_delivery_at);
  const etaAt = formatDateTime(snapshot?.leadtime_received_at);
  return (
    <div className="space-y-2">
      <p>
        Đã chọn: {carrier} {quoteServiceLabel(choice.service)} ·{' '}
        {
          { any: 'Tất cả cách bàn giao', pickup: 'Hãng tới lấy', dropoff: 'Tự mang ra bưu cục' }[
            choice.handoff
          ]
        }
      </p>
      <div aria-live="polite">
        {message && (
          <p role="alert">
            {missing} · {message}
          </p>
        )}
        {change ? (
          <div role="status">
            <p className="tabular-nums">
              Giá hãng vừa thay đổi · {formatVnd(change.previous.total_fee_vnd)} →{' '}
              {formatVnd(change.current.total_fee_vnd)}
            </p>
            <p>
              Giá trước · {carrier} · {formatDateTime(change.previous.fetched_at)}
            </p>
            <p>
              Giá mới · {change.current.source} · {formatDateTime(change.current.fetched_at)}
            </p>
          </div>
        ) : price ? (
          <>
            <p className="tabular-nums">Giá hãng báo · {formatVnd(price.total_fee_vnd)}</p>
            <p>
              Nguồn giá · {carrier} · {formatDateTime(price.fetched_at)}
            </p>
            {snapshot && (
              <p>Giao dự kiến · {eta && etaAt ? eta + ' · ' + carrier + ' · ' + etaAt : missing}</p>
            )}
          </>
        ) : (
          <p role="status">Giá đã chọn không còn trong phiên này. Hãy so sánh và chọn lại.</p>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {price && !snapshot && (
          <Button
            variant="outline"
            className="min-h-11"
            disabled={locked}
            onClick={() => void capture(change?.current ?? price)}
          >
            {pending ? 'Đang lấy báo giá…' : change ? 'Xác nhận giá mới' : 'Xác nhận báo giá'}
          </Button>
        )}
        {(change || !price) && (
          <Button asChild variant="outline" className="min-h-11">
            <a href={'/shipping-options/compare?' + new URLSearchParams({ draft_id: draft.id })}>
              Chọn lại
            </a>
          </Button>
        )}
      </div>
      <Button
        type="button"
        className="min-h-11"
        data-testid="create-send"
        disabled={locked || !snapshot}
        onClick={() => {
          if (snapshot && Date.parse(snapshot.expires_at) > Date.now()) book(snapshot.id);
        }}
      >
        Gửi tạo vận đơn (phiên bản {draft.version})
      </Button>
    </div>
  );
}
