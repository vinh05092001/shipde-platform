import React from 'react';
import { OK, WARN } from '../shipment-drafts/DraftOutcome';
import { formatDateTime } from '../shipment-drafts/date-time';
import { FINDING_LIST, WEIGHT_OUTCOMES, type WeightCheckOutcome } from './api';
import { formatGrams, OUTCOME_TEXT } from './labels';

export function Lookup({ id }: { id: string | null }) {
  return id ? (
    <p className="text-xs">
      Mã tra cứu: <span className="font-mono break-all">{id}</span>
    </p>
  ) : null;
}

const CELL = 'px-3 py-2';
const NUM = `${CELL} text-right tabular-nums`;

/** The stored weight check of one statement: counts, then the suspected lines (D13, D14). */
export function WeightCheckResult({ outcome }: { outcome: WeightCheckOutcome }) {
  const { check, created, correlationId } = outcome;
  const at = formatDateTime(check.checked_at) ?? check.checked_at;
  const suspected = check.counts.WEIGHT_SUSPECTED;
  const unchecked = check.counts.NO_SHIPMENT + check.counts.UNVERIFIABLE;
  return (
    <section
      aria-labelledby="weight-result-heading"
      className="space-y-3"
      data-testid="weight-result"
    >
      <div role="status" className={OK}>
        <h2 id="weight-result-heading" className="font-semibold">
          {created
            ? 'Đã kiểm tra cân nặng của bảng kê'
            : 'Bảng kê đã được kiểm tra cân nặng trước đó'}
        </h2>
        <p data-testid="weight-when">
          {created
            ? `Vừa kiểm tra ${check.line_count} dòng lúc ${at}.`
            : `Kết quả đã lưu từ lần kiểm tra lúc ${at}; hệ thống không kiểm tra lại.`}
        </p>
        <Lookup id={correlationId} />
      </div>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-5">
        <div className="modern-card p-4" data-testid="weight-count-LINES">
          <dt className="text-sm text-[var(--text-secondary)]">Số dòng bảng kê</dt>
          <dd className="text-2xl font-semibold">{check.line_count}</dd>
        </div>
        {WEIGHT_OUTCOMES.map((o) => (
          <div key={o} className="modern-card p-4" data-testid={`weight-count-${o}`}>
            <dt className="text-sm text-[var(--text-secondary)]">{OUTCOME_TEXT[o].label}</dt>
            <dd className="text-2xl font-semibold">{check.counts[o]}</dd>
            <dd className="text-xs text-[var(--text-secondary)]">{OUTCOME_TEXT[o].hint}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-[var(--text-secondary)]" data-testid="weight-rule">
        Chỉ so cân nặng (gam): hãng tính lớn hơn cân nặng khai dù chỉ 1 g là nghi vấn, chưa phải
        khiếu nại đã xác minh. Phí tính theo cân nặng hãng là một phát hiện phí riêng, không cộng
        dồn vào đây.
      </p>
      {unchecked > 0 && (
        <p className={WARN} data-testid="weight-unchecked">
          {unchecked} dòng chưa kiểm tra được cân nặng (không tìm thấy vận đơn hoặc thiếu cân nặng).
        </p>
      )}
      {suspected === 0 ? (
        <p className={OK} data-testid="weight-none">
          Không dòng nào bị hãng tính cân nặng lớn hơn cân nặng shop khai.
        </p>
      ) : (
        <div className="modern-card overflow-x-auto">
          <table className="w-full text-sm" data-testid="weight-findings">
            <caption className="p-3 text-left font-semibold">
              Dòng nghi vấn cân nặng ({suspected})
            </caption>
            <thead className="text-[var(--text-secondary)]">
              <tr>
                <th scope="col" className={CELL}>
                  Dòng
                </th>
                <th scope="col" className={CELL}>
                  Mã vận đơn
                </th>
                <th scope="col" className={NUM}>
                  Shop khai
                </th>
                <th scope="col" className={NUM}>
                  Hãng tính
                </th>
                <th scope="col" className={NUM}>
                  Vượt
                </th>
              </tr>
            </thead>
            <tbody>
              {check.findings.map((f) => (
                <tr key={f.row_number} data-testid={`weight-row-${f.row_number}`}>
                  <td className={CELL}>{f.row_number}</td>
                  <td className={`${CELL} font-mono break-all`}>{f.waybill}</td>
                  <td className={NUM}>{formatGrams(f.declared_weight_g)}</td>
                  <td className={NUM}>{formatGrams(f.carrier_weight_g)}</td>
                  <td className={`${NUM} font-semibold`}>+{formatGrams(f.excess_weight_g)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {check.findings_truncated && (
        <p className={WARN} data-testid="weight-truncated">
          Chỉ hiện {FINDING_LIST} dòng nghi vấn đầu tiên theo thứ tự dòng trong tổng số {suspected}.
        </p>
      )}
    </section>
  );
}
