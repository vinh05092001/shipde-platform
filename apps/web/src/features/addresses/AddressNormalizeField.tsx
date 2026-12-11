'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, SearchX } from 'lucide-react';
import type { AddressNormalizeResult } from '@shipde/contracts';
import { TechnicalDetails } from '@/components/notifications/StatePanels';
import { isAddressRequestError, previewAddress, type AddressRequestError } from './api';
import {
  ADDRESS_FIELDS,
  EMPTY_DRAFT,
  FIELD_LABEL,
  LEVEL_FIELD,
  candidateCodes,
  candidateLabel,
  missingLevelsNote,
  notFoundMessage,
  resolutionOf,
  toPreviewBody,
  validateDraft,
  type AddressCandidate,
  type AddressDraft,
  type AddressField,
  type AddressResolution,
  type FieldErrors,
} from './address-state';
import { AddressCandidateList } from './AddressCandidateList';
import { AddressRequestProblem } from './AddressRequestProblem';

export interface AddressNormalizeFieldProps {
  /** Prefix for test ids (e.g. "recipient"). Element ids come from useId, unique per instance. */
  idPrefix?: string;
  legend?: string;
  initialDraft?: AddressDraft;
  requireAllLevels?: boolean;
  /**
   * Levels the host requires when it saves (labelled "*" rather than "(không bắt buộc)"). The check
   * itself still needs only the province; e.g. a warehouse must save a district (FEAT-WH-01).
   */
  requiredFields?: readonly AddressField[];
  saveErrors?: FieldErrors;
  preview?: typeof previewAddress;
  onCheckingChange?: (checking: boolean) => void;
  /** Called whenever the usable outcome changes; hosts save only a CONFIRMED resolution. */
  onResolutionChange?: (resolution: AddressResolution, draft: AddressDraft) => void;
}

/**
 * FEAT-ADR-01 Slice B: structured address entry with canonical normalization. It renders no
 * <form>, so an order or warehouse form can embed it; Enter in a field runs the check.
 */
export function AddressNormalizeField({
  idPrefix = 'address',
  legend = 'Địa chỉ hành chính',
  initialDraft = EMPTY_DRAFT,
  requireAllLevels = false,
  requiredFields,
  saveErrors,
  preview = previewAddress,
  onCheckingChange,
  onResolutionChange,
}: AddressNormalizeFieldProps) {
  const [draft, setDraft] = useState<AddressDraft>(initialDraft);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<AddressNormalizeResult | null>(null);
  const [confirmed, setConfirmed] = useState<AddressCandidate | null>(null);
  const [requestError, setRequestError] = useState<AddressRequestError | null>(null);
  // 403 is about the user, not the text: once forbidden, checking stays off (D8.5, D9.2).
  const [forbidden, setForbidden] = useState(false);
  const domId = useId();
  const sequence = useRef(0);
  const inputs = useRef<Partial<Record<AddressField, HTMLInputElement | null>>>({});
  const notify = useRef(onResolutionChange);
  useEffect(() => {
    notify.current = onResolutionChange;
  });

  useEffect(() => {
    notify.current?.(resolutionOf(result, confirmed), draft);
  }, [result, confirmed, draft]);

  useEffect(() => {
    onCheckingChange?.(loading);
  }, [onCheckingChange, loading]);

  const unmatchedField =
    result?.status === 'NOT_FOUND' ? LEVEL_FIELD[result.unmatched_level ?? 'PROVINCE'] : null;

  useEffect(() => {
    if (unmatchedField) inputs.current[unmatchedField]?.focus();
  }, [unmatchedField]);

  const edit = (field: AddressField, value: string) => {
    // A late response for the old text must not land on the new text.
    sequence.current += 1;
    setDraft((current) => ({ ...current, [field]: value }));
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    setLoading(false);
    setResult(null);
    setConfirmed(null);
    setRequestError((current) => (current?.status === 403 ? current : null));
  };

  const check = async () => {
    // Enter while a preview is pending must not send a second one (the button is disabled too).
    if (forbidden || loading) return;
    const errors = validateDraft(draft);
    setFieldErrors(errors);
    setResult(null);
    setConfirmed(null);
    setRequestError(null);
    const firstInvalid = ADDRESS_FIELDS.find((field) => errors[field]);
    if (firstInvalid) {
      inputs.current[firstInvalid]?.focus();
      return;
    }
    const current = ++sequence.current;
    setLoading(true);
    try {
      const data = await preview(toPreviewBody(draft));
      if (current === sequence.current) setResult(data);
    } catch (error) {
      const problem = isAddressRequestError(error) ? error : { fields: {} };
      if (problem.status === 403) {
        // Locks even when the text changed meanwhile: the permission is the user's (D9.2, D10.1).
        sequence.current += 1;
        setLoading(false);
        setResult(null);
        setConfirmed(null);
        setForbidden(true);
        setRequestError(problem);
        return;
      }
      if (current !== sequence.current) return;
      setRequestError(problem);
      setFieldErrors(problem.fields);
    } finally {
      if (current === sequence.current) setLoading(false);
    }
  };

  const isRequired = (field: AddressField) =>
    requireAllLevels || field === 'province' || Boolean(requiredFields?.includes(field));
  const errorFor = (field: AddressField) => fieldErrors[field] || saveErrors?.[field];
  const describedBy = (field: AddressField) =>
    errorFor(field)
      ? `${domId}-${field}-error`
      : unmatchedField === field
        ? `${domId}-not-found`
        : undefined;

  return (
    <fieldset data-testid={`${idPrefix}-normalize`} className="min-w-0 space-y-3">
      <legend className="text-sm font-semibold text-[var(--text-primary)]">{legend}</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        {ADDRESS_FIELDS.map((field) => (
          <div key={field} className="space-y-1">
            <label
              htmlFor={`${domId}-${field}`}
              className="block text-sm font-medium text-[var(--text-secondary)]"
            >
              {FIELD_LABEL[field]}
              {isRequired(field) ? ' *' : ' (không bắt buộc)'}
            </label>
            <input
              id={`${domId}-${field}`}
              ref={(element) => {
                inputs.current[field] = element;
              }}
              className="modern-input"
              value={draft[field]}
              autoComplete="off"
              aria-required={isRequired(field)}
              aria-invalid={Boolean(errorFor(field)) || unmatchedField === field}
              aria-describedby={describedBy(field)}
              onChange={(event) => edit(field, event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                void check();
              }}
            />
            {errorFor(field) && (
              <p id={`${domId}-${field}-error`} className="text-sm text-[var(--status-risk-text)]">
                {errorFor(field)}
              </p>
            )}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="btn-secondary"
          disabled={loading || forbidden}
          onClick={check}
        >
          {loading ? 'Đang kiểm tra…' : 'Kiểm tra địa chỉ'}
        </button>
        {!result && !loading && !requestError && !forbidden && (
          <p className="text-sm text-[var(--text-muted)]">
            {requireAllLevels
              ? 'Kiểm tra để đối chiếu địa chỉ đã nhập với danh mục hành chính.'
              : 'Nhập ít nhất tỉnh/thành phố rồi kiểm tra để lấy địa chỉ chuẩn trước khi lưu.'}
          </p>
        )}
      </div>
      <div aria-live="polite" data-testid={`${idPrefix}-outcome`}>
        {loading && (
          <p role="status" aria-busy="true" className="text-sm text-[var(--text-muted)]">
            Đang đối chiếu với danh mục hành chính…
          </p>
        )}
        {requestError && (
          <AddressRequestProblem error={requestError} onRetry={() => void check()} />
        )}
        {result?.status === 'NOT_FOUND' && unmatchedField && (
          <p
            id={`${domId}-not-found`}
            role="alert"
            className="flex items-start gap-2 text-sm text-[var(--status-risk-text)]"
          >
            <SearchX aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            {notFoundMessage(result.unmatched_level ?? 'PROVINCE')}
            {requireAllLevels && ' Nếu địa chỉ đã nhập đúng, bạn vẫn có thể lưu theo nội dung này.'}
          </p>
        )}
        {result?.status === 'AMBIGUOUS' && !confirmed && (
          <AddressCandidateList
            idPrefix={idPrefix}
            domId={domId}
            addressLabel={legend}
            candidates={result.candidates}
            onConfirm={setConfirmed}
          />
        )}
        {result && result.status !== 'NOT_FOUND' && (confirmed ?? result.status === 'MATCHED') && (
          <ConfirmedAddress
            testId={`${idPrefix}-confirmed`}
            candidate={confirmed ?? result.candidates[0]}
            referenceVersion={result.reference_version}
            onChoose={confirmed ? () => setConfirmed(null) : undefined}
          />
        )}
      </div>
    </fieldset>
  );
}

function ConfirmedAddress({
  testId,
  candidate,
  referenceVersion,
  onChoose,
}: {
  testId: string;
  candidate: AddressCandidate;
  referenceVersion: string;
  onChoose?: () => void;
}) {
  const missing = missingLevelsNote(candidate);
  return (
    <div data-testid={testId} className="flex flex-wrap items-start gap-3 text-sm">
      <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 text-[var(--status-ok-text)]" />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-[var(--status-ok-text)]">Đã xác nhận địa chỉ chuẩn</p>
        <p className="text-[var(--text-primary)]">{candidateLabel(candidate)}</p>
        {missing && <p className="text-[var(--text-secondary)]">{missing}</p>}
        <TechnicalDetails>
          <p className="break-all font-mono text-xs text-[var(--text-muted)]">
            {candidateCodes(candidate)} · {referenceVersion}
          </p>
        </TechnicalDetails>
      </div>
      {onChoose && (
        <button type="button" className="btn-secondary" onClick={onChoose}>
          Chọn lại
        </button>
      )}
    </div>
  );
}
