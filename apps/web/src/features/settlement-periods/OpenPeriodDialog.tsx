'use client';

import type { AuditPeriodInput } from '@shipde/contracts';
import React, { useEffect, useId, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { Button } from '@/components/ui/button';
import {
  DecisionDialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  CarrierAccountField,
  useCarrierAccountOptions,
} from '@/features/carriers/accounts/CarrierAccountPicker';
import {
  createPeriod,
  type FailureKind,
  type HeldKey,
  keepsKey,
  newKey,
  PeriodError,
} from './period-api';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
const dates = [
  ['period_start', 'Ngày bắt đầu'],
  ['period_end', 'Ngày kết thúc'],
] as const;

function monthRange() {
  const [year, month] = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
  })
    .format(new Date())
    .split('-');
  const first = `${year}-${month}-01`;
  const last = new Date(Date.UTC(Number(year), Number(month), 0)).toISOString().slice(0, 10);
  return { period_start: first, period_end: last };
}

const day = (s: string) => {
  const d = new Date(s + 'T00:00:00Z');
  return DATE.test(s) && Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s
    ? d.getTime()
    : NaN;
};

type Problem = { field: keyof AuditPeriodInput; text: string };

function validate(input: AuditPeriodInput, accountKnown: boolean): Problem | null {
  if (!accountKnown) return { field: 'carrier_account_id', text: 'Chọn tài khoản hãng.' };
  const start = day(input.period_start);
  const end = day(input.period_end);
  if (!Number.isFinite(start)) return { field: 'period_start', text: 'Chọn ngày bắt đầu hợp lệ.' };
  if (!Number.isFinite(end)) return { field: 'period_end', text: 'Chọn ngày kết thúc hợp lệ.' };
  if (end < start)
    return { field: 'period_end', text: 'Ngày kết thúc không được trước ngày bắt đầu.' };
  if ((end - start) / DAY_MS + 1 > 365)
    return { field: 'period_end', text: 'Kỳ đối soát không được quá 365 ngày.' };
  return null;
}

const FAILURE: Partial<Record<FailureKind, string>> = {
  overlap: 'Kỳ này trùng với một kỳ đã có của tài khoản hãng.',
  invalid: 'Yêu cầu không hợp lệ. Kiểm tra tài khoản và khoảng ngày.',
  forbidden: 'Bạn không có quyền mở kỳ đối soát.',
  'not-found': 'Không tìm thấy tài khoản hãng trong phạm vi của bạn.',
  unavailable: 'Chưa xác nhận được kết quả. Kiểm tra lại danh sách trước khi thử lại.',
};

export function OpenPeriodDialog({
  token,
  onSession,
  onClose,
  onRefresh,
  onDone,
}: {
  token: string;
  onSession: () => void;
  onClose: () => void;
  onRefresh: () => void;
  onDone: (correlationId: string | null) => void;
}) {
  const id = useId();
  const [input, setInput] = useState<AuditPeriodInput>(() => ({
    carrier_account_id: '',
    ...monthRange(),
  }));
  const [problem, setProblem] = useState<Problem | null>(null);
  const [failure, setFailure] = useState<PeriodError | null>(null);
  const [busy, setBusy] = useState(false);
  const options = useCarrierAccountOptions(token, onSession);
  const account = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const held = useRef<HeldKey | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  function update(field: keyof AuditPeriodInput, value: string) {
    setInput((current) => ({ ...current, [field]: value }));
    setFailure(null);
    setProblem(null);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || options.kind !== 'ok') return;
    const invalid = validate(
      input,
      options.options.some((opt) => opt.id === input.carrier_account_id)
    );
    setProblem(invalid);
    if (invalid) {
      const control =
        invalid.field === 'carrier_account_id'
          ? account.current
          : event.currentTarget.elements.namedItem(invalid.field);
      if (control instanceof HTMLElement) control.focus();
      return;
    }
    const command = JSON.stringify(input);
    if (held.current?.command !== command) held.current = { key: newKey(), command };
    const abort = new AbortController();
    pending.current = abort;
    setBusy(true);
    setFailure(null);
    try {
      const answer = await createPeriod(token, input, held.current.key, abort.signal);
      if (!abort.signal.aborted) onDone(answer.correlationId);
    } catch (error) {
      if (abort.signal.aborted) return;
      const rejected = error instanceof PeriodError ? error : new PeriodError('unavailable', null);
      if (!keepsKey(rejected.kind)) held.current = null;
      if (rejected.kind === 'session') return onSession();
      if (rejected.kind === 'overlap' || keepsKey(rejected.kind)) onRefresh();
      setFailure(rejected);
    } finally {
      if (!abort.signal.aborted) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  function close() {
    if (held.current) onRefresh();
    onClose();
  }

  const errorId = id + '-problem';
  return (
    <DecisionDialog busy={busy} onCancel={close}>
      <DialogHeader>
        <DialogTitle>Mở kỳ đối soát</DialogTitle>
        <DialogDescription>Chọn tài khoản hãng và khoảng ngày cần đối soát.</DialogDescription>
      </DialogHeader>
      <form onSubmit={(event) => void submit(event)} noValidate>
        <DialogBody className="space-y-3">
          {options.kind === 'ok' || options.kind === 'loading' ? (
            <CarrierAccountField
              state={options}
              label="Tài khoản hãng"
              value={input.carrier_account_id}
              onChange={(value) => update('carrier_account_id', value)}
              disabled={busy}
              controlRef={account}
              invalid={problem?.field === 'carrier_account_id'}
              describedBy={problem?.field === 'carrier_account_id' ? errorId : undefined}
              required
            />
          ) : (
            <p role="alert">Không tải được danh sách tài khoản hãng. Đóng và mở lại để thử lại.</p>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {dates.map(([field, label]) => (
              <label key={field} className="block min-w-0 text-sm font-medium">
                {label}
                <input
                  type="date"
                  name={field}
                  required
                  disabled={busy}
                  value={input[field]}
                  className="modern-input mt-1 block w-full min-w-0"
                  aria-invalid={problem?.field === field || undefined}
                  aria-describedby={problem?.field === field ? errorId : undefined}
                  onChange={(event) => update(field, event.target.value)}
                />
              </label>
            ))}
          </div>
          {problem && (
            <p id={errorId} role="alert" className="text-sm text-(--status-risk-text)">
              {problem.text}
            </p>
          )}
          {failure && (
            <div role="alert" className="space-y-1 text-sm">
              <p>{FAILURE[failure.kind] ?? FAILURE.unavailable}</p>
              <CorrelationId value={failure.correlationId} disclosure />
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={busy} onClick={close}>
            Quay lại
          </Button>
          <Button type="submit" disabled={busy || options.kind !== 'ok' || !options.options.length}>
            {busy ? 'Đang mở kỳ…' : failure?.kind === 'unavailable' ? 'Thử lại' : 'Mở kỳ'}
          </Button>
        </DialogFooter>
      </form>
    </DecisionDialog>
  );
}
