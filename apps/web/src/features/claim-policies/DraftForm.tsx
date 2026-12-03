'use client';

import React, { useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { CARRIERS, CATEGORIES, EVIDENCE, TRIGGERS } from './claim-policies-api';
import type { CreateDraftError } from './create-draft-api';
import {
  EMPTY_DRAFT,
  FIELD_MESSAGE,
  FIELD_ORDER,
  SOURCE_MAX,
  createDraftCommand,
  fieldProblems,
  type DraftField,
  type DraftValues,
  type FieldProblems,
} from './draft-command';
import { CARRIER_LABEL, CATEGORY_LABEL, EVIDENCE_LABEL, TRIGGER_LABEL } from './labels';
import type { useCreateDraft } from './useCreateDraft';

const LABEL: Record<DraftField, string> = {
  carrier_code: 'Hãng vận chuyển',
  claim_category: 'Loại khiếu nại',
  trigger_event: 'Bắt đầu tính hạn từ',
  deadline_days: 'Số ngày khiếu nại',
  evidence_requirements: 'Bằng chứng bắt buộc',
  source_reference: 'Nguồn chính sách',
  effective_from: 'Hiệu lực từ ngày',
  effective_to: 'Hiệu lực đến ngày',
};

/** Fixed text per failure; the server message is never shown (D13, D22). */
function outcomeText(error: CreateDraftError, uncertain: boolean): string {
  if (error.kind === 'forbidden')
    return 'Vai trò của bạn chưa được cấp quyền soạn biểu giá và chính sách hợp đồng.';
  if (error.kind === 'replaced')
    return uncertain
      ? 'Phiên này đã được thay bằng một lần đăng nhập khác. Bản nháp có thể đã được tạo: tải lại trang rồi xem danh sách trước khi tạo lại.'
      : 'Phiên này đã được thay bằng một lần đăng nhập khác. Tải lại trang để tiếp tục.';
  if (error.kind === 'session') return 'Phiên đăng nhập không còn hiệu lực.';
  if (error.kind === 'conflict')
    return 'Một phiên bản khác của hãng và loại khiếu nại này vừa được tạo, nên bản nháp chưa được lưu. Danh sách đã được tải lại; bấm Lưu bản nháp để tạo phiên bản tiếp theo.';
  if (error.kind === 'rejected')
    return 'Máy chủ không nhận bản nháp này và chưa lưu gì. Kiểm tra các trường được đánh dấu rồi lưu lại.';
  return uncertain
    ? 'Chưa xác nhận được kết quả: bản nháp có thể đã được tạo, hãy xem danh sách. Thử lại sẽ gửi đúng nội dung này và có thể tạo thêm một phiên bản nháp.'
    : 'Chưa lưu được bản nháp.';
}

export function DraftForm({
  create,
  values,
  setValues,
}: {
  create: ReturnType<typeof useCreateDraft>;
  values: DraftValues;
  setValues: React.Dispatch<React.SetStateAction<DraftValues>>;
}) {
  const [local, setLocal] = useState<FieldProblems>({});
  const inputs = useRef<Partial<Record<DraftField, HTMLElement | null>>>({});
  const frozen = create.sending || create.uncertain || create.locked !== null;
  const { error } = create;
  // A lock (403 status line, replaced session) shows at once, even while its body is pending.
  const saving = create.sending && !create.locked;
  const outcome = create.locked ?? (create.sending ? null : error);
  const problems: FieldProblems = { ...local };
  if (error?.kind === 'rejected')
    for (const field of error.fields) problems[field] = FIELD_MESSAGE[field];
  const listed = FIELD_ORDER.filter((field) => problems[field]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (frozen) return;
    const found = fieldProblems(values);
    setLocal(found);
    const first = FIELD_ORDER.find((field) => found[field]);
    if (first) {
      inputs.current[first]?.focus();
      return;
    }
    const command = createDraftCommand(values);
    if (command) create.submit(command);
  };

  const edit = <K extends DraftField>(field: K, value: DraftValues[K]) => {
    if (frozen) return;
    setValues((prev) => ({ ...prev, [field]: value }));
    if (local[field]) setLocal((prev) => ({ ...prev, [field]: undefined }));
    if (error && !create.command) create.dismiss();
  };

  const describe = (field: DraftField) => ({
    'aria-invalid': Boolean(problems[field]),
    'aria-describedby': problems[field] ? `draft-${field}-error` : undefined,
  });
  const fieldError = (field: DraftField) =>
    problems[field] ? (
      <p id={`draft-${field}-error`} className="text-sm text-(--status-risk-text)">
        {problems[field]}
      </p>
    ) : null;
  const ref = (field: DraftField) => (element: HTMLElement | null) => {
    inputs.current[field] = element;
  };
  const select = (
    field: 'carrier_code' | 'claim_category' | 'trigger_event',
    codes: readonly string[],
    label: Record<string, string>
  ) => (
    <div className="space-y-1">
      <label htmlFor={`draft-${field}`} className="block text-sm font-semibold">
        {LABEL[field]} *
      </label>
      <select
        id={`draft-${field}`}
        ref={ref(field)}
        className="modern-input w-full"
        value={values[field]}
        aria-required
        {...describe(field)}
        onChange={(event) => edit(field, event.target.value as DraftValues[typeof field])}
      >
        <option value="">Chọn…</option>
        {codes.map((code) => (
          <option key={code} value={code}>
            {label[code]}
          </option>
        ))}
      </select>
      {fieldError(field)}
    </div>
  );

  return (
    <form noValidate onSubmit={submit} className="space-y-4 p-4" aria-busy={saving}>
      {listed.length > 0 && (
        <div
          role="alert"
          data-testid="draft-validation-summary"
          className="rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm text-(--status-risk-text)"
        >
          <p>Có {listed.length} trường cần sửa trước khi lưu:</p>
          <ul className="list-disc pl-5">
            {listed.map((field) => (
              <li key={field}>
                {LABEL[field]}: {problems[field]}
              </li>
            ))}
          </ul>
        </div>
      )}
      <fieldset disabled={frozen} className="space-y-4">
        <legend className="sr-only">Nội dung bản nháp</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          {select('carrier_code', CARRIERS, CARRIER_LABEL)}
          {select('claim_category', CATEGORIES, CATEGORY_LABEL)}
          {select('trigger_event', TRIGGERS, TRIGGER_LABEL)}
          <div className="space-y-1">
            <label htmlFor="draft-deadline_days" className="block text-sm font-semibold">
              {LABEL.deadline_days} *
            </label>
            <input
              id="draft-deadline_days"
              ref={ref('deadline_days')}
              className="modern-input w-full tabular-nums"
              inputMode="numeric"
              value={values.deadline_days}
              aria-required
              {...describe('deadline_days')}
              onChange={(event) => edit('deadline_days', event.target.value)}
            />
            {fieldError('deadline_days')}
          </div>
        </div>
        <fieldset
          className="space-y-2"
          aria-describedby={describe('evidence_requirements')['aria-describedby']}
        >
          <legend className="text-sm font-semibold">{LABEL.evidence_requirements} *</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {EVIDENCE.map((code, index) => (
              <label key={code} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  ref={index === 0 ? ref('evidence_requirements') : undefined}
                  checked={values.evidence_requirements.includes(code)}
                  onChange={(event) =>
                    edit(
                      'evidence_requirements',
                      event.target.checked
                        ? [...values.evidence_requirements, code]
                        : values.evidence_requirements.filter((c) => c !== code)
                    )
                  }
                />
                {EVIDENCE_LABEL[code]}
              </label>
            ))}
          </div>
          {fieldError('evidence_requirements')}
        </fieldset>
        <div className="space-y-1">
          <label htmlFor="draft-source_reference" className="block text-sm font-semibold">
            {LABEL.source_reference} *
          </label>
          <textarea
            id="draft-source_reference"
            ref={ref('source_reference')}
            className="modern-input w-full"
            rows={3}
            value={values.source_reference}
            aria-required
            {...describe('source_reference')}
            onChange={(event) => edit('source_reference', event.target.value)}
          />
          <p className="text-xs tabular-nums text-(--text-muted)">
            {[...values.source_reference.trim()].length}/{SOURCE_MAX} ký tự. Ví dụ: hợp đồng, phụ
            lục và điều khoản.
          </p>
          {fieldError('source_reference')}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {(['effective_from', 'effective_to'] as const).map((field) => (
            <div key={field} className="space-y-1">
              <label htmlFor={`draft-${field}`} className="block text-sm font-semibold">
                {LABEL[field]}
                {field === 'effective_from' ? ' *' : ' (để trống nếu chưa có ngày kết thúc)'}
              </label>
              <input
                id={`draft-${field}`}
                ref={ref(field)}
                type="date"
                className="modern-input w-full"
                value={values[field]}
                aria-required={field === 'effective_from'}
                {...describe(field)}
                onChange={(event) => edit(field, event.target.value)}
              />
              {fieldError(field)}
            </div>
          ))}
        </div>
      </fieldset>
      {saving && (
        <p role="status" className="text-sm text-(--text-secondary)">
          Đang lưu bản nháp…
        </p>
      )}
      {outcome && (
        <div
          role="alert"
          data-testid="draft-outcome"
          className="space-y-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm text-(--status-risk-text)"
        >
          <p>{outcomeText(outcome, create.uncertain)}</p>
          <CorrelationId value={outcome.correlationId} />
          {create.uncertain && !create.locked && (
            <button type="button" className="btn-secondary" onClick={create.retry}>
              Thử lại
            </button>
          )}
          {create.uncertain && !create.sending && create.locked?.kind !== 'replaced' && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                // Only after checking the list: the held command is dropped unsent.
                create.discard();
                setValues(EMPTY_DRAFT);
              }}
            >
              Bỏ qua, soạn bản nháp mới
            </button>
          )}
        </div>
      )}
      <p className="text-sm text-(--text-muted)">
        Bản nháp chưa dùng để tính hạn khiếu nại cho đến khi được duyệt.
      </p>
      <button type="submit" className="btn-primary" disabled={frozen}>
        {saving ? 'Đang lưu…' : 'Lưu bản nháp'}
      </button>
    </form>
  );
}
