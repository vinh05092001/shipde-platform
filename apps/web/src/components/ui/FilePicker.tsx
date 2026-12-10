'use client';

import { useId, useRef, useState } from 'react';

export function FilePicker({
  label,
  accept,
  disabled,
  onSelect,
}: {
  label: string;
  accept: string;
  disabled?: boolean;
  onSelect: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const statusId = useId();
  const [name, setName] = useState('');

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      <input
        hidden
        ref={input}
        type="file"
        accept={accept}
        disabled={disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (!file) return;
          event.currentTarget.value = '';
          setName(file.name);
          onSelect(file);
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
