'use client';

import { useId, type FormEvent } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { formatVnd } from '@/features/finding-cases/case-labels';
import { formatVietnamTime } from '../tracking/timestamp';
import {
  CATEGORIES,
  needsFinding,
  type Intake,
  type decodeIntakeFindings,
  type eligibleFindings,
} from './claim-intake-api';

export type ClaimIntakeError = { message: string; reference: string | null };
export type FindingAnswer = {
  attempt: number;
  data: ReturnType<typeof decodeIntakeFindings>;
  error?: ClaimIntakeError;
};

export function ClaimIntakeForm({
  category,
  setCategory,
  amount,
  setAmount,
  note,
  setNote,
  finding,
  setFinding,
  choices,
  answer,
  error,
  canReadFindings,
  busy,
  blocked,
  frozen,
  retryRead,
  submit,
}: {
  category: Intake['claim_type'] | null;
  setCategory: (value: Intake['claim_type']) => void;
  amount: string;
  setAmount: (value: string) => void;
  note: string;
  setNote: (value: string) => void;
  finding: string;
  setFinding: (value: string) => void;
  choices: ReturnType<typeof eligibleFindings>;
  answer: FindingAnswer | null;
  error: ClaimIntakeError | null;
  canReadFindings: boolean;
  busy: boolean;
  blocked: boolean;
  frozen: boolean;
  retryRead: () => void;
  submit: (event: FormEvent) => void;
}) {
  const id = useId();
  const categories = (Object.keys(CATEGORIES) as Intake['claim_type'][]).filter(
    (value) => !needsFinding(value) || canReadFindings || (frozen && category === value)
  );
  const financial = needsFinding(category) && canReadFindings;
  const locked = busy || frozen || blocked;
  const requiresChoice = !category || (needsFinding(category) && !finding);
  return (
    <form className="grid gap-4 p-5" onSubmit={submit} noValidate>
      <p className="text-sm text-(--text-secondary)">
        Lưu hồ sơ nháp. Chưa gửi yêu cầu cho hãng vận chuyển.
      </p>
      <fieldset disabled={locked} className="grid min-w-0 gap-2 sm:grid-cols-2">
        <legend className="mb-2 text-sm font-medium">Loại khiếu nại</legend>
        {categories.map((value) => (
          <label
            key={value}
            className="flex items-center gap-2 rounded-lg border border-border p-3"
          >
            <input
              type="radio"
              checked={category === value}
              required
              name={id + '-category'}
              value={value}
              onChange={() => {
                setCategory(value);
              }}
            />
            {CATEGORIES[value]}
          </label>
        ))}
      </fieldset>
      {!category && (
        <p className="text-sm text-(--text-secondary)">Chọn loại khiếu nại để tiếp tục.</p>
      )}
      {!canReadFindings && (
        <p className="text-sm text-(--text-secondary)">
          Cần quyền xem sai lệch để mở hồ sơ sai phí hoặc sai tiền thu hộ.
        </p>
      )}
      {needsFinding(category) && (
        <div className="grid min-w-0 gap-2">
          <label htmlFor={id + '-finding'} className="text-sm font-medium">
            Sai lệch của vận đơn
          </label>
          <select
            id={id + '-finding'}
            className="modern-input w-full min-w-0"
            required
            value={finding}
            disabled={locked || choices.length === 0}
            onChange={(event) => {
              setFinding(event.target.value);
            }}
          >
            <option value="">Chọn sai lệch</option>
            {choices.map(({ id: option, label, row }) => (
              <option key={option} value={option}>
                {label} · {formatVnd(row.amount_vnd)} · {formatVietnamTime(row.created_at)}
              </option>
            ))}
          </select>
          {financial && !answer && (
            <p role="status" className="text-sm">
              Đang tải sai lệch…
            </p>
          )}
          {answer?.error && (
            <div className="space-y-2">
              <p role="alert" className="text-sm">
                {answer.error.message}
              </p>
              <CorrelationId disclosure value={answer.error.reference} />
              <button type="button" className="btn-secondary" disabled={locked} onClick={retryRead}>
                Tải lại sai lệch
              </button>
            </div>
          )}
          {answer?.data && !choices.length && (
            <p role="status" className="text-sm">
              Không có sai lệch còn hiệu lực phù hợp trong danh sách.
            </p>
          )}
          {answer?.data?.findings.findings_truncated && (
            <p className="text-sm">Đang hiển thị tối đa 200 sai lệch.</p>
          )}
        </div>
      )}
      <label htmlFor={id + '-amount'} className="text-sm font-medium">
        Số tiền yêu cầu (đồng)
      </label>
      <input
        id={id + '-amount'}
        className="modern-input w-full"
        inputMode="numeric"
        required
        value={amount}
        disabled={locked}
        onChange={(event) => {
          setAmount(event.target.value);
        }}
      />
      <label htmlFor={id + '-note'} className="text-sm font-medium">
        Ghi chú (không bắt buộc)
      </label>
      <input
        id={id + '-note'}
        className="modern-input w-full"
        value={note}
        disabled={locked}
        onChange={(event) => {
          setNote(event.target.value);
        }}
      />
      {error && (
        <div className="space-y-1">
          <p role="alert" className="text-sm text-(--status-risk-text)">
            {error.message}
          </p>
          <CorrelationId disclosure value={error.reference} />
        </div>
      )}
      <button
        type="submit"
        className="btn-primary justify-self-start"
        aria-busy={busy}
        disabled={busy || blocked || (!frozen && requiresChoice)}
      >
        {busy ? 'Đang lưu…' : frozen ? 'Thử lại yêu cầu' : 'Lưu hồ sơ nháp'}
      </button>
    </form>
  );
}
