'use client';

import React, { useRef, useState } from 'react';
import type { FindingCase } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { TONE } from './case-labels';
import {
  draftsOf,
  isClosed,
  moneyChange,
  moneyNotice,
  type FieldErrors,
  type MoneyDrafts,
  type MoneyLevels,
  type MoneyOutcome,
  type Recordable,
} from './case-money';

const FIELDS: [Recordable, string][] = [
  ['verified_vnd', 'Số tiền đã xác minh nội bộ (đ)'],
  ['accepted_vnd', 'Số tiền hãng chấp nhận (đ)'],
];

type Notice = { outcome: MoneyOutcome } | { unchanged: true } | null;

function SaveNotice({ notice }: { notice: Notice }) {
  if (!notice) return null;
  if ('unchanged' in notice)
    return (
      <p role="status" data-testid="money-unchanged" className="text-(--text-secondary)">
        Không có thay đổi nào để lưu.
      </p>
    );
  const shown = moneyNotice(notice.outcome);
  if (!shown) return null;
  const [id, tone, title, detail] = shown;
  return (
    <div
      role={tone === 'ok' ? 'status' : 'alert'}
      data-testid={id}
      className={`space-y-1 rounded-lg border p-3 ${TONE[tone]}`}
    >
      <p className="font-semibold">{title}</p>
      <p>{detail}</p>
      <CorrelationId value={notice.outcome.correlationId} />
    </div>
  );
}

/**
 * FEAT-CAS-02 Slice B: records the verified and accepted levels of the case (D10-D13). Only
 * changed levels are sent, as integers; a press while saving sends nothing.
 */
export function CaseMoneyForm({
  findingCase,
  recordMoney,
}: {
  findingCase: FindingCase;
  recordMoney: (levels: MoneyLevels) => Promise<MoneyOutcome>;
}) {
  const [drafts, setDrafts] = useState<MoneyDrafts>(() => draftsOf(findingCase));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [notice, setNotice] = useState<Notice>(null);
  const [saving, setSaving] = useState(false);
  // Checked and set synchronously, so a double click sends one PATCH before React re-renders.
  const inFlight = useRef(false);

  if (isClosed(findingCase))
    return (
      <p data-testid="money-closed-case" className="text-(--text-secondary)">
        Hồ sơ đã đóng nên số tiền không thể thay đổi.
      </p>
    );

  const save = async () => {
    if (inFlight.current) return;
    const change = moneyChange(drafts, findingCase);
    setErrors(change.kind === 'invalid' ? change.errors : {});
    if (change.kind !== 'send') {
      setNotice(change.kind === 'unchanged' ? { unchanged: true } : null);
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setNotice(null);
    try {
      const outcome = await recordMoney(change.levels);
      if (outcome.kind === 'case' && outcome.findingCase) setDrafts(draftsOf(outcome.findingCase));
      setNotice({ outcome });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <form
      noValidate
      aria-label="Ghi số tiền của hồ sơ"
      className="space-y-3 border-t border-(--border-subtle) pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {FIELDS.map(([level, label]) => (
          <div key={level} className="space-y-1">
            <label htmlFor={`money-${level}`} className="block font-semibold">
              {label}
            </label>
            <input
              id={`money-${level}`}
              className="modern-input w-full tabular-nums"
              inputMode="numeric"
              autoComplete="off"
              value={drafts[level]}
              aria-invalid={errors[level] ? true : undefined}
              aria-describedby={errors[level] ? `money-${level}-error` : undefined}
              onChange={(event) => setDrafts((d) => ({ ...d, [level]: event.target.value }))}
            />
            {errors[level] && (
              <p id={`money-${level}-error`} className="text-(--status-risk-text)">
                {errors[level]}
              </p>
            )}
          </div>
        ))}
      </div>
      <p className="text-(--text-secondary)">
        Số tiền đã nhận chỉ được ghi từ chứng từ ngân hàng hoặc thanh toán, không nhập tay.
      </p>
      <button type="submit" className="btn-primary" aria-disabled={saving}>
        {saving ? 'Đang lưu…' : 'Lưu số tiền'}
      </button>
      <SaveNotice notice={notice} />
    </form>
  );
}
