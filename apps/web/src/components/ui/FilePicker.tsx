'use client';

import { useId, useRef, useState } from 'react';

export function FilePicker({
  label,
  accept,
  disabled,
  dropHint,
  onSelect,
}: {
  label: string;
  accept: string;
  disabled?: boolean;
  dropHint?: string;
  onSelect: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const statusId = useId();
  const [name, setName] = useState('');
  function select(file: File | undefined) {
    if (!file || disabled) return;
    setName(file.name);
    onSelect(file);
  }

  return (
    <div
      className={
        dropHint
          ? 'flex min-w-0 flex-wrap items-center gap-3 rounded-lg border border-dashed border-(--border-strong) bg-(--bg-stripe) p-4 text-sm focus-within:border-(--border-focus)'
          : 'flex min-w-0 flex-wrap items-center gap-2 text-sm'
      }
      onDragOver={dropHint ? (event) => event.preventDefault() : undefined}
      onDrop={
        dropHint
          ? (event) => {
              event.preventDefault();
              select(event.dataTransfer.files[0]);
            }
          : undefined
      }
    >
      {dropHint && <p className="w-full font-medium">{dropHint}</p>}
      <input
        hidden
        ref={input}
        type="file"
        accept={accept}
        disabled={disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          select(file);
        }}
      />
      <button
        type="button"
        className="btn-secondary"
        aria-describedby={statusId}
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        {label}
      </button>
      <span id={statusId} role="status" className="break-all text-(--text-secondary)">
        {name || 'Chưa chọn tệp'}
      </span>
    </div>
  );
}
