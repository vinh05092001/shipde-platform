'use client';

import { useState } from 'react';

export function FilePicker({
  id,
  label,
  accept,
  onSelect,
}: {
  id: string;
  label: string;
  accept: string;
  onSelect: (file: File) => void;
}) {
  const [name, setName] = useState('');
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <input
        id={id}
        type="file"
        accept={accept}
        className="peer sr-only"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          setName(file?.name ?? '');
          if (file) onSelect(file);
        }}
      />
      <label
        htmlFor={id}
        className="cursor-pointer rounded-lg border border-slate-300 px-3 py-2 font-medium peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-(--border-focus)"
      >
        {label}
      </label>
      <span className="break-all text-slate-600">{name || 'Chưa chọn tệp'}</span>
    </div>
  );
}
