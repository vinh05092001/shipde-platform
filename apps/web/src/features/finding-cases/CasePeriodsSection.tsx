'use client';

import React, { useCallback, useState } from 'react';
import type { FindingCase } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { useAuth } from '@/context/AuthContext';
import { formatVietnamTime } from '../exceptions/timestamp';
import type { PeriodsOutcome, Refusal } from './case-periods-api';
import { carryUnsettled, defaultChoice, periodChoices } from './case-periods';
import { handOffSessionCode } from './session-handoff';
import { useCasePeriods } from './useCasePeriods';

type Tone = 'ok' | 'warn' | 'risk';
const TONE: Record<Tone, string> = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};

const REFUSAL_TEXT: Record<Refusal, string> = {
  NOT_AFTER_ORIGIN: 'Kỳ chuyển tới phải sau kỳ mở hồ sơ.',
  TOO_FAR_AHEAD: 'Chỉ chuyển được tới tháng hiện tại hoặc tháng kế tiếp (giờ Việt Nam).',
  INVALID_FORMAT: 'Kỳ không đúng dạng tháng YYYY-MM.',
};

/** The notice of one outcome (D13): title, tone and detail. Server text is never shown. */
function notice(period: string, o: PeriodsOutcome): [string, Tone, string, string] {
  switch (o.kind) {
    case 'periods':
      return o.created
        ? ['carried', 'ok', `Đã chuyển hồ sơ sang kỳ ${period}`, 'Trạng thái hồ sơ không đổi.']
        : ['already', 'ok', `Hồ sơ đã ở kỳ ${period}`, 'Không có gì thay đổi.'];
    case 'rejected':
      return [
        'carry-rejected',
        'risk',
        `Không chuyển được sang kỳ ${period} (400)`,
        `${o.refusal ? REFUSAL_TEXT[o.refusal] : 'Yêu cầu không hợp lệ.'} Không có gì được ghi.`,
      ];
    default:
      return [
        'carry-unknown',
        'warn',
        `Chưa rõ kết quả chuyển sang kỳ ${period}`,
        'Hồ sơ có thể đã được chuyển. Thử lại là an toàn: mỗi kỳ chỉ được ghi một lần.',
      ];
  }
}

function Locked({ testId, title, o }: { testId: string; title: string; o: PeriodsOutcome }) {
  return (
    <div role="alert" data-testid={testId} className="space-y-1">
      <p className="font-semibold">{title}</p>
      <CorrelationId value={o.correlationId} />
    </div>
  );
}

function Periods({ token, findingCase }: { token: string; findingCase: FindingCase }) {
  const { logout } = useAuth();
  const findingId = findingCase.finding_id;
  // Like the panel: the lookup code crosses AppShell's remount in the handoff (FEAT-CAS-01 D11).
  const onSessionInvalid = useCallback(
    (correlationId: string) => {
      handOffSessionCode(findingId, token, correlationId);
      logout();
    },
    [findingId, token, logout]
  );
  const { state, reload, carry } = useCasePeriods(token, findingCase, onSessionInvalid);
  const [now] = useState(() => new Date());
  const [picked, setPicked] = useState<string | null>(null);
  const { list } = state;
  if (list === null) return <p role="status">Đang tải các kỳ của hồ sơ…</p>;
  switch (list.kind) {
    case 'forbidden':
      return (
        <Locked
          testId="periods-forbidden"
          title="Cần quyền xem xét kết quả kiểm toán đối soát để xem các kỳ (403)"
          o={list}
        />
      );
    case 'not-found':
      return (
        <Locked
          testId="periods-not-found"
          title="Không tìm thấy hồ sơ hoặc phát hiện (404)"
          o={list}
        />
      );
    case 'replaced':
      return (
        <Locked
          testId="periods-replaced"
          title="Phiên đăng nhập đã được thay bằng một lần đăng nhập khác. Tải lại trang."
          o={list}
        />
      );
    case 'session':
      return <></>; // The screen signs out and shows sign-in with this lookup code (D11).
    case 'periods':
      break;
    default:
      return (
        <div role="alert" data-testid="periods-error" className="space-y-2">
          <p className="font-semibold">Không tải được các kỳ của hồ sơ</p>
          <CorrelationId value={list.correlationId} />
          <button type="button" className="btn-secondary" onClick={reload}>
            Tải lại danh sách kỳ
          </button>
        </div>
      );
  }
  const periods = list.periods;
  if (!periods) return <></>;
  const choices = periodChoices(
    periods.origin_period,
    periods.periods.map((p) => p.period),
    now
  );
  const month = picked && choices.includes(picked) ? picked : defaultChoice(choices, now);
  const busy = state.carrying !== null;
  const last = state.carry;
  const shown = last && notice(last.period, last.outcome);
  return (
    <div className="space-y-3" data-testid="periods-ready">
      <p>
        Kỳ mở hồ sơ: <span data-testid="periods-origin">{periods.origin_period}</span>
      </p>
      {periods.periods.length === 0 ? (
        <p data-testid="periods-empty" className="text-(--text-secondary)">
          Hồ sơ chưa được chuyển sang kỳ nào.
        </p>
      ) : (
        <ol className="space-y-1" data-testid="periods-list">
          {periods.periods.map((p) => (
            <li key={p.period}>
              <span className="font-semibold">{p.period}</span> · chuyển bởi{' '}
              <span className="font-mono break-all">{p.carried_by}</span> lúc{' '}
              {formatVietnamTime(p.carried_at)}
            </li>
          ))}
        </ol>
      )}
      {busy && <p role="status">Đang chuyển sang kỳ {state.carrying}…</p>}
      {last && shown && (
        <div
          role={shown[1] === 'ok' ? 'status' : 'alert'}
          data-testid={`periods-${shown[0]}`}
          className={`space-y-1 rounded-lg border p-3 ${TONE[shown[1]]}`}
        >
          <p className="font-semibold">{shown[2]}</p>
          <p>{shown[3]}</p>
          <CorrelationId value={last.outcome.correlationId} />
          {carryUnsettled(state) && !busy && (
            <button type="button" className="btn-secondary" onClick={() => carry(last.period)}>
              Thử chuyển kỳ lại
            </button>
          )}
        </div>
      )}
      {month === null ? (
        <p data-testid="periods-none">
          Không còn kỳ nào để chuyển: hồ sơ đã ở mọi kỳ từ sau kỳ mở tới tháng kế tiếp.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="case-carry-period">Chuyển sang kỳ</label>
          <select
            id="case-carry-period"
            value={month}
            onChange={(e) => setPicked(e.target.value)}
            className="rounded border px-2 py-1"
          >
            {choices.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn-primary"
            aria-disabled={busy}
            onClick={() => !busy && carry(month)}
          >
            {busy ? 'Đang chuyển…' : 'Chuyển sang kỳ này'}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The "Kỳ đối soát" section of the case panel (FEAT-CAS-04 Slice B, D9): the origin period, every
 * period the case was carried into, and the carry action. Carrying never changes the case state
 * (BR-CAS-03). It reads only `findingCase` from the props, whatever else the panel passes.
 */
export function CasePeriodsSection({ findingCase }: { findingCase: FindingCase }) {
  const { token } = useAuth();
  if (!token) return <></>;
  return <Periods key={`${token}:${findingCase.id}`} token={token} findingCase={findingCase} />;
}
