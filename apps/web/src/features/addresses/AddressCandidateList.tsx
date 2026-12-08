'use client';

import React, { useState } from 'react';
import { candidateCodes, candidateLabel, type AddressCandidate } from './address-state';

/**
 * AMBIGUOUS outcome: lists every candidate as a radio option and requires an explicit
 * confirmation. Nothing is preselected (BR-ADR-01: Ship Dễ never guesses).
 */
export function AddressCandidateList({
  idPrefix,
  domId,
  addressLabel,
  candidates,
  onConfirm,
}: {
  idPrefix: string;
  /** Per-instance id base from the parent's useId, so two pickers never share element ids. */
  domId: string;
  /** The picker's own legend, e.g. "Địa chỉ kho", so the instruction names the right address. */
  addressLabel: string;
  candidates: AddressCandidate[];
  onConfirm: (candidate: AddressCandidate) => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const [missingChoice, setMissingChoice] = useState(false);
  const errorId = `${domId}-choice-error`;

  const confirm = () => {
    if (selected === null) {
      setMissingChoice(true);
      return;
    }
    onConfirm(candidates[selected]);
  };

  return (
    <fieldset
      data-testid={`${idPrefix}-candidates`}
      aria-describedby={missingChoice ? errorId : undefined}
      className="space-y-3 border-t border-[var(--border-subtle)] pt-3"
    >
      <legend className="text-sm font-semibold text-[var(--text-primary)]">
        Địa chỉ khớp với {candidates.length} đơn vị hành chính. Chọn đúng{' '}
        {addressLabel.charAt(0).toLowerCase() + addressLabel.slice(1)}.
      </legend>
      <ul className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-lg">
        {candidates.map((candidate, index) => {
          const id = `${domId}-candidate-${index}`;
          return (
            <li key={candidateCodes(candidate)}>
              <label
                htmlFor={id}
                className="flex min-h-10 cursor-pointer items-start gap-3 px-3 py-2 text-sm hover:bg-[var(--bg-hover)]"
              >
                <input
                  id={id}
                  type="radio"
                  name={`${domId}-candidate`}
                  checked={selected === index}
                  onChange={() => {
                    setSelected(index);
                    setMissingChoice(false);
                  }}
                  className="mt-1 accent-[var(--primary)]"
                />
                <span>
                  <span className="block text-[var(--text-primary)]">
                    {candidateLabel(candidate)}
                  </span>
                  <span className="block font-mono text-xs text-[var(--text-secondary)]">
                    {candidateCodes(candidate)}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {missingChoice && (
        <p id={errorId} role="alert" className="text-sm text-[var(--status-risk-text)]">
          Chọn một địa chỉ trong danh sách trước khi xác nhận.
        </p>
      )}
      <button type="button" className="btn-primary" onClick={confirm}>
        Xác nhận địa chỉ
      </button>
    </fieldset>
  );
}
