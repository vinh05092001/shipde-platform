import React from 'react';
import { OK, WARN } from '../shipment-drafts/DraftOutcome';
import { formatDateTime } from '../shipment-drafts/date-time';
import { LATE_OUTCOMES, type LateCheckOutcome } from './api';
import { formatMinutes, OUTCOME_TEXT, SUSPICION_NOTICE } from './labels';

const TH = 'px-3 py-2 text-left font-medium';
const TD = 'px-3 py-2 align-top';
const at = (v: string) => formatDateTime(v) ?? v;

export function Lookup({ id }: { id: string | null }) {
  return id ? (
    <p className="text-xs">
      Mã tra cứu: <span className="font-mono break-all">{id}</span>
    </p>
  ) : null;
}

/** The stored result of one import and reference (D14): suspicion first, then the numbers. */
export function LateCheckResult({ outcome }: { outcome: LateCheckOutcome }) {
  const { check, created, correlationId } = outcome;
  const late = check.counts.LATE_SUSPECTED;
  const hidden = late - check.findings.length;
  return (
    <section aria-labelledby="late-result-heading" className="space-y-3" data-testid="late-result">
      <div role="status" className={OK}>
        <h2 id="late-result-heading" className="font-semibold">
          {created ? 'Đã kiểm tra giao trễ' : 'Kết quả đã lưu cho mốc này'}
        </h2>
        <p data-testid="late-when">
          {created
            ? `Vừa kiểm tra ${check.line_count} dòng với mốc ${check.reference_hours} giờ lúc ${at(check.checked_at)}.`
            : `Mốc ${check.reference_hours} giờ đã được kiểm tra lúc ${at(check.checked_at)}; hệ thống không tính lại.`}
        </p>
        <Lookup id={correlationId} />
      </div>
      <p className={WARN} data-testid="late-suspicion">
        {SUSPICION_NOTICE}
      </p>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="modern-card p-4" data-testid="late-count-LINES">
          <dt className="text-sm text-[var(--text-secondary)]">Số dòng bảng kê</dt>
          <dd className="text-2xl font-semibold">{check.line_count}</dd>
        </div>
        {LATE_OUTCOMES.map((o) => (
          <div key={o} className="modern-card p-4" data-testid={`late-count-${o}`}>
            <dt className="text-sm text-[var(--text-secondary)]">{OUTCOME_TEXT[o].label}</dt>
            <dd className="text-2xl font-semibold">{check.counts[o]}</dd>
            <dd className="text-xs text-[var(--text-secondary)]">{OUTCOME_TEXT[o].hint}</dd>
          </div>
        ))}
      </dl>
      {late === 0 ? (
        <p className="text-sm" data-testid="late-none">
          Không dòng nào giao chậm hơn mốc {check.reference_hours} giờ theo hành trình đã ghi nhận.
        </p>
      ) : (
        // Keyboard-focusable named scroll region (axe scrollable-region-focusable): at 390px the
        // table is wider than the screen, so the region, not the document, scrolls sideways.
        <div
          role="region"
          aria-label="Các dòng nghi giao trễ"
          tabIndex={0}
          className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-(--border-focus)"
          data-testid="late-findings-scroll"
        >
          <table className="min-w-full text-sm" data-testid="late-findings">
            <caption className="sr-only">Các dòng nghi giao trễ</caption>
            <thead>
              <tr>
                <th className={TH}>Dòng</th>
                <th className={TH}>Mã vận đơn</th>
                <th className={TH}>Lấy hàng</th>
                <th className={TH}>Giao hàng</th>
                <th className={TH}>Vận chuyển</th>
                <th className={TH}>Vượt mốc</th>
                <th className={TH}>Số lần đi giao</th>
              </tr>
            </thead>
            <tbody>
              {check.findings.map((f) => (
                <tr key={f.row_number} data-testid={`late-finding-${f.row_number}`}>
                  <td className={TD}>{f.row_number}</td>
                  <td className={`${TD} font-mono whitespace-nowrap`}>{f.waybill}</td>
                  <td className={TD}>{at(f.picked_up_at)}</td>
                  <td className={TD}>{at(f.delivered_at)}</td>
                  <td className={TD}>{formatMinutes(f.transit_minutes)}</td>
                  <td className={TD}>{formatMinutes(f.over_minutes)}</td>
                  <td className={TD}>
                    {f.delivery_attempts}
                    {f.delivery_attempts > 1 && (
                      <span className="block text-xs text-[var(--text-secondary)]">
                        Có thể là nguyên nhân, chưa xác minh
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {check.findings_truncated && (
        <p className="text-sm" data-testid="late-truncated">
          Chỉ hiện {check.findings.length} dòng đầu; còn {hidden} dòng nghi giao trễ chưa được liệt
          kê.
        </p>
      )}
    </section>
  );
}
