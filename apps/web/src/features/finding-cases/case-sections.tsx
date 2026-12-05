import React from 'react';
import type { FindingCase } from '@shipde/contracts';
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
  Body: (props: CaseSectionProps) => React.ReactElement;
}

/** One row: label, text, optional test id, and whether the text is an id or code (monospace). */
type Row = [label: string, value: string, testId?: string, mono?: boolean];

function Rows({ rows }: { rows: Row[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
      {rows.map(([label, value, testId, mono]) => (
        <React.Fragment key={label}>
          <dt className="text-(--text-secondary)">{label}</dt>
          <dd className={mono ? 'font-mono break-all' : 'break-all'} data-testid={testId}>
            {value}
          </dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

function FindingBody({ findingCase }: { findingCase: FindingCase }) {
  const { finding } = findingCase;
  return (
    <Rows
      rows={[
        ['Loại phát hiện', FINDING_TYPE_LABEL[finding.type], 'case-finding-type'],
        ['Trạng thái phát hiện', FINDING_STATUS_LABEL[finding.status], 'case-finding-status'],
        ['Mã vận đơn', finding.tracking_code, 'case-waybill', true],
        ['Người mở hồ sơ', findingCase.opened_by, 'case-opened-by', true],
        ['Thời điểm mở', formatVietnamTime(findingCase.opened_at), 'case-opened-at'],
      ]}
    />
  );
}

/**
 * BR-CAS-02: the four levels stay separate; each is shown as stored, never derived. FEAT-CAS-02
 * Slice B adds the form that records the verified and accepted levels.
 */
function MoneyBody({ findingCase, actions }: CaseSectionProps) {
  return (
    <>
      <Rows
        rows={[
          ['Nghi ngờ', formatVnd(findingCase.suspected_vnd), 'case-suspected'],
          ['Đã xác minh nội bộ', formatVnd(findingCase.verified_vnd), 'case-verified'],
          ['Hãng chấp nhận', formatVnd(findingCase.accepted_vnd), 'case-accepted'],
          ['Đã nhận', formatVnd(findingCase.received_vnd), 'case-received'],
        ]}
      />
      <CaseMoneyForm findingCase={findingCase} recordMoney={actions.recordMoney} />
    </>
  );
}

export const CASE_SECTIONS: readonly CaseSection[] = [
  { id: 'finding', title: 'Phát hiện', Body: FindingBody },
  { id: 'money', title: 'Số tiền', Body: MoneyBody },
  { id: 'decision', title: 'Quyết định', Body: CaseDecisionSection },
  { id: 'periods', title: 'Kỳ đối soát', Body: CasePeriodsSection },
];
