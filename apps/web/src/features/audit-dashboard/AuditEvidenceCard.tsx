import type { AuditFinding } from '@shipde/contracts';
import { formatTime } from '@/features/tracking/labels';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { FEE_COMPONENT_LABELS } from '@/features/live-quotes/normalized-quote';
import {
  formatAmount,
  formatFigure,
  METRIC_LABEL,
  observedSource,
  STATUS_BADGE,
} from '@/features/audit-findings/labels';

const TONES: Record<AuditFinding['status'], StatusTone> = {
  OPEN: 'warn',
  CONFIRMED: 'risk',
  DISPUTED: 'info',
  WAIVED: 'neutral',
  CARRIED_FORWARD: 'info',
  RESOLVED: 'ok',
};

export const findingTone = (status: AuditFinding['status']) => TONES[status];
export const maskedReference = (value: string) => `…${value.slice(-6)}`;

export function AuditFee({ code }: { code: string }) {
  if (Object.hasOwn(FEE_COMPONENT_LABELS, code))
    return FEE_COMPONENT_LABELS[code as keyof typeof FEE_COMPONENT_LABELS];
  return (
    <span className="break-words text-(--text-muted)">
      {/^[A-Z][A-Z0-9_]{0,39}$/.test(code) ? code : 'Loại phí khác'}
    </span>
  );
}

/**
 * One finding (D7–D10): the rule that raised it, its status and recorded difference, and the
 * figures that explain it. Server and tenant text is rendered as text only.
 */
export function AuditEvidenceCard({ finding }: { finding: AuditFinding }) {
  const { rule, evidence } = finding;
  const badge = STATUS_BADGE[finding.status];
  const row = evidence.statement_row;
  return (
    <li
      data-testid="finding"
      data-rule={rule.code}
      className="space-y-3 rounded-lg border border-(--border-subtle) p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h3 className="font-semibold text-(--text-primary)">{rule.title}</h3>
          <p className="text-sm text-(--text-secondary)">{rule.description}</p>
        </div>
        <StatusBadge
          testId="finding-status"
          status={finding.status}
          label={badge.label}
          tone={findingTone(finding.status)}
        />
      </div>
      <dl className="grid gap-3 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-xs text-(--text-muted)">Chênh lệch ghi nhận</dt>
          <dd data-testid="finding-amount" className="text-right font-semibold tabular-nums">
            {formatAmount(finding.amount_vnd)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-muted)">
            Theo vận đơn · {METRIC_LABEL[evidence.metric]}
          </dt>
          <dd data-testid="finding-expected" className="text-right tabular-nums">
            {formatFigure(evidence.metric, evidence.expected)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-muted)">Hãng ghi nhận</dt>
          <dd data-testid="finding-observed" className="text-right tabular-nums">
            {formatFigure(evidence.metric, evidence.observed)}
          </dd>
          <dd data-testid="finding-source" className="text-xs text-(--text-secondary)">
            {observedSource(evidence)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-(--text-muted)">Ghi nhận lúc</dt>
          <dd className="tabular-nums">{formatTime(finding.created_at)}</dd>
          {finding.resolved_at && (
            <dd className="text-xs text-(--text-secondary)">
              Xử lý lúc <span className="tabular-nums">{formatTime(finding.resolved_at)}</span>
            </dd>
          )}
        </div>
      </dl>
      {row && (
        <p data-testid="finding-row" className="text-xs text-(--text-secondary)">
          Dòng đối soát: số {row.line_number} · loại phí <AuditFee code={row.fee_type} /> · bảng đối
          soát <span className="text-(--text-muted)">{maskedReference(row.statement_id)}</span>
        </p>
      )}
    </li>
  );
}
