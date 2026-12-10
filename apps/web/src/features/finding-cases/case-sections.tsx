import React from 'react';
import type { FindingCase } from '@shipde/contracts';
import { Banknote, CalendarDays, FileSearch, ListChecks, type LucideIcon } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard, type StatCardTone } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { CaseDecisionSection } from './CaseDecisionSection';
import { formatVietnamTime } from '../exceptions/timestamp';
import { CasePeriodsSection } from './CasePeriodsSection';
import { FINDING_STATUS_LABEL, FINDING_TYPE_LABEL, formatVnd } from './case-labels';
import { CaseMoneyForm } from './CaseMoneyForm';
import type { MoneyLevels, MoneyOutcome } from './case-money';

/** What a section may do to the case through the panel (FEAT-CAS-02 Slice B, D10). */
export interface CaseActions {
  recordMoney: (levels: MoneyLevels) => Promise<MoneyOutcome>;
}

/** The props of a section body: the decoded case and the panel's actions. */
export interface CaseSectionProps {
  findingCase: FindingCase;
  actions: CaseActions;
}

/**
 * One section of the case panel (D10): a title and a body over the decoded case. Later slices
 * (FEAT-CAS-02/03/04 Slice B) add their sections to `CASE_SECTIONS`; the panel's states stay.
 */
export interface CaseSection {
  id: string;
  title: string;
  icon?: LucideIcon;
  standalone?: boolean;
  Body: (props: CaseSectionProps) => React.ReactElement;
}

function DetailRow({
  label,
  testId,
  children,
}: {
  label: string;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-w-0 gap-1 border-b border-(--border-subtle) py-2 last:border-0 sm:grid-cols-2">
      <dt className="text-(--text-secondary)">{label}</dt>
      <dd className="min-w-0" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}

function FindingBody({ findingCase }: { findingCase: FindingCase }) {
  const { finding } = findingCase;
  const findingTone =
    finding.status === 'CONFIRMED' || finding.status === 'RESOLVED'
      ? 'ok'
      : finding.status === 'DISPUTED' || finding.status === 'OPEN'
        ? 'warn'
        : 'neutral';
  return (
    <dl>
      <DetailRow label="Loại phát hiện" testId="case-finding-type">
        {FINDING_TYPE_LABEL[finding.type]}
      </DetailRow>
      <DetailRow label="Trạng thái phát hiện" testId="case-finding-status">
        <StatusBadge label={FINDING_STATUS_LABEL[finding.status]} tone={findingTone} />
      </DetailRow>
      <DetailRow label="Mã vận đơn" testId="case-waybill">
        <span className="block truncate font-mono" title={finding.tracking_code}>
          {finding.tracking_code}
        </span>
      </DetailRow>
      <DetailRow label="Người mở hồ sơ" testId="case-opened-by">
        <details className="text-xs text-(--text-secondary)">
          <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
          <code className="font-mono break-all text-(--text-muted)">{findingCase.opened_by}</code>
        </details>
      </DetailRow>
      <DetailRow label="Thời điểm mở" testId="case-opened-at">
        <time className="tabular-nums" dateTime={findingCase.opened_at}>
          {formatVietnamTime(findingCase.opened_at)}
        </time>
      </DetailRow>
    </dl>
  );
}

/**
 * BR-CAS-02: the four levels stay separate; each is shown as stored, never derived. FEAT-CAS-02
 * Slice B adds the form that records the verified and accepted levels.
 */
function MoneyBody({ findingCase, actions }: CaseSectionProps) {
  const headingId = React.useId();
  const amounts: [string, number | null, string, StatCardTone][] = [
    ['Nghi ngờ', findingCase.suspected_vnd, 'case-suspected', 'warn'],
    ['Đã xác minh nội bộ', findingCase.verified_vnd, 'case-verified', 'info'],
    ['Hãng chấp nhận', findingCase.accepted_vnd, 'case-accepted', 'brand'],
    ['Đã nhận', findingCase.received_vnd, 'case-received', 'ok'],
  ];
  return (
    <section aria-labelledby={headingId} className="grid min-w-0 gap-3">
      <h3 id={headingId} className="flex items-center gap-2 font-semibold">
        <Banknote size={18} aria-hidden="true" className="text-(--primary)" />
        Số tiền
      </h3>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {amounts.map(([label, amount, valueTestId, tone]) => (
          <StatCard
            key={valueTestId}
            label={label}
            value={formatVnd(amount)}
            valueText={formatVnd(amount)}
            valueTestId={valueTestId}
            tone={amount ? tone : 'neutral'}
          />
        ))}
      </div>
      <SectionCard>
        <CaseMoneyForm findingCase={findingCase} recordMoney={actions.recordMoney} />
      </SectionCard>
    </section>
  );
}

export const CASE_SECTIONS: readonly CaseSection[] = [
  { id: 'finding', title: 'Phát hiện', icon: FileSearch, Body: FindingBody },
  { id: 'money', title: 'Số tiền', standalone: true, Body: MoneyBody },
  { id: 'decision', title: 'Quyết định', icon: ListChecks, Body: CaseDecisionSection },
  { id: 'periods', title: 'Kỳ đối soát', icon: CalendarDays, Body: CasePeriodsSection },
];
