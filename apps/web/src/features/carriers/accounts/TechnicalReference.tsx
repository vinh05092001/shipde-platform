import React from 'react';

export function TechnicalReference({ id }: { id: string | null }) {
  return id ? (
    <details className="text-sm text-(--text-muted)">
      <summary className="cursor-pointer py-1">Chi tiết kỹ thuật</summary>
      <p>
        Mã tra cứu: <span className="break-all font-mono">{id}</span>
      </p>
    </details>
  ) : null;
}
