'use client';

import React from 'react';
import Link from 'next/link';
import type { CodDashboard } from '@shipde/contracts';
import { Money } from '@/components/ui/OperationalComponents';
import { CARRIER_LABEL, STATE_BADGE } from '@/features/cod-ledger/labels';
import { ledgerHref } from './cod-dashboard-api';

/** `YYYY-MM-DD` shown as `DD/MM/YYYY`, the Vietnamese day order. */
export const viDay = (day: string) => day.split('-').reverse().join('/');

function BankEvidence({
  amount,
  received,
  total,
}: {
  amount: number | null;
  received: number;
  total: number;
}) {
  if (amount === null) return <span>Chưa có chứng từ ngân hàng</span>;
  return (
    <div>
      <Money amount={amount} />
      <p className="text-sm text-(--text-secondary)">
        {received === total ? 'Đã đối chiếu đủ' : 'Đã đối chiếu một phần'} ({received}/{total} vận
        đơn)
      </p>
    </div>
  );
}

function SignedDifference({ amount }: { amount: number }) {
  return (
    <Money
      amount={amount}
      showSign
      className={amount < 0 ? 'text-(--status-risk-text)!' : undefined}
    />
  );
}

function Tile({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="modern-card console-card-pad min-w-0">
      <dt className="console-label text-(--text-secondary)">{label}</dt>
      <dd className="console-kpi mt-1 break-words">{children}</dd>
    </div>
  );
}

/**
 * The dashboard's figures (D11): the carrier leg (expected, carrier-reported, signed difference,
 * awaiting) and, apart from it, the confirmed bank evidence (DEC-009). Carrier and batch rows drill into the COD ledger (D12).
 */
export function CodDashboardFigures({ dashboard }: { dashboard: CodDashboard }) {
  const t = dashboard.totals;
  return (
    <div className="console-stack">
      <section aria-labelledby="carrier-leg" className="space-y-3">
        <h2 id="carrier-leg" className="console-card-title">
          Hãng báo so với COD dự kiến
        </h2>
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="totals">
          <Tile label={`COD dự kiến (${t.shipment_count} vận đơn)`}>
            <Money amount={t.expected_cod_vnd} />
          </Tile>
          <Tile label="COD hãng báo (vận đơn có đúng một bảng kê)">
            <Money amount={t.carrier_reported_cod_vnd} />
          </Tile>
          <Tile label="Chênh lệch hãng báo">
            <SignedDifference amount={t.difference_vnd} />
          </Tile>
          <Tile label="Chờ hãng báo">
            <span className="tabular-nums">{t.awaiting_report_count} vận đơn</span>
          </Tile>
        </dl>
      </section>

      <section
        aria-labelledby="bank-leg"
        className="modern-card console-card-pad space-y-1"
        data-testid="bank"
      >
        <h2 id="bank-leg" className="console-card-title">
          Tiền về ngân hàng
        </h2>
        <BankEvidence
          amount={dashboard.bank.received_cod_vnd}
          received={dashboard.bank.received_count}
          total={t.shipment_count}
        />
        <p className="text-sm text-(--text-secondary)">
          Số hãng báo chưa phải tiền đã nhận. Tiền chỉ được tính là đã về khi có giao dịch ngân hàng
          được đối chiếu.
        </p>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <table className="modern-table" data-testid="states">
          <caption className="text-left console-card-title">Theo trạng thái đối soát</caption>
          <thead>
            <tr>
              <th scope="col">Trạng thái</th>
              <th scope="col" className="text-right">
                Vận đơn
              </th>
              <th scope="col" className="text-right">
                COD dự kiến
              </th>
            </tr>
          </thead>
          <tbody>
            {dashboard.states.map((s) => (
              <tr key={s.state}>
                <td>
                  <span className={`rounded px-2 py-0.5 ${STATE_BADGE[s.state].className}`}>
                    {STATE_BADGE[s.state].label}
                  </span>
                </td>
                <td className="text-right tabular-nums">{s.shipment_count}</td>
                <td className="text-right">
                  <Money amount={s.expected_cod_vnd} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <table className="modern-table" data-testid="carriers">
          <caption className="text-left console-card-title">Theo hãng vận chuyển</caption>
          <thead>
            <tr>
              <th scope="col">Hãng</th>
              <th scope="col" className="text-right">
                COD dự kiến
              </th>
              <th scope="col" className="text-right">
                Chênh lệch
              </th>
              <th scope="col">Sổ COD</th>
            </tr>
          </thead>
          <tbody>
            {dashboard.carriers.map((c) => (
              <tr key={c.carrier_code} data-testid={`carrier-${c.carrier_code}`}>
                <td>
                  {CARRIER_LABEL[c.carrier_code]}{' '}
                  <span className="text-sm text-(--text-secondary)">
                    ({c.shipment_count} vận đơn, {c.awaiting_report_count} chờ báo)
                  </span>
                </td>
                <td className="text-right">
                  <Money amount={c.expected_cod_vnd} />
                </td>
                <td className="text-right">
                  <SignedDifference amount={c.difference_vnd} />
                </td>
                <td>
                  <Link href={ledgerHref(c.carrier_code)} className="underline">
                    Xem sổ COD
                    <span className="sr-only">{` của ${CARRIER_LABEL[c.carrier_code]}`}</span>
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="relative overflow-x-auto rounded-xl border border-(--border-subtle) bg-(--bg-card)">
        <table className="modern-table" data-testid="batches">
          <caption className="p-3 text-left console-card-title">
            Bảng kê của hãng (đợt chuyển tiền)
            {dashboard.batch_count > dashboard.batches.length && (
              <span className="ml-2 text-sm font-normal text-(--text-secondary)">
                {`${dashboard.batches.length} bảng kê gần nhất trong ${dashboard.batch_count}`}
              </span>
            )}
          </caption>
          <thead>
            <tr>
              <th scope="col">Hãng</th>
              <th scope="col">Kỳ bảng kê</th>
              <th scope="col">Trạng thái bảng kê</th>
              <th scope="col" className="text-right">
                Vận đơn
              </th>
              <th scope="col" className="text-right">
                COD hãng báo
              </th>
              <th scope="col">Ngân hàng</th>
              <th scope="col">Sổ COD</th>
            </tr>
          </thead>
          <tbody>
            {dashboard.batches.length === 0 && (
              <tr>
                <td colSpan={7} className="text-center text-(--text-secondary)">
                  Chưa có bảng kê nào báo vận đơn trong khoảng này.
                </td>
              </tr>
            )}
            {dashboard.batches.map((b) => (
              <tr key={b.statement_id} data-testid={`batch-${b.statement_id}`}>
                <td>{CARRIER_LABEL[b.carrier_code]}</td>
                <td className="tabular-nums">
                  {viDay(b.period_start)} – {viDay(b.period_end)}
                </td>
                <td className="font-mono">{b.statement_status}</td>
                <td className="text-right tabular-nums">{b.shipment_count}</td>
                <td className="text-right">
                  <Money amount={b.carrier_reported_cod_vnd} />
                </td>
                <td>
                  <BankEvidence
                    amount={b.bank_received_vnd}
                    received={b.bank_received_count}
                    total={b.shipment_count}
                  />
                </td>
                <td>
                  <Link href={ledgerHref(b.carrier_code)} className="underline">
                    Xem sổ COD
                    <span className="sr-only">{` của ${CARRIER_LABEL[b.carrier_code]}`}</span>
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
