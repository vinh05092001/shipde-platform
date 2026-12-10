'use client';

import React, { useId, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { screenOwner } from '@/features/claim-policies/session-request';
import { versionIdOf } from './rate-versions-api';
import { RateVersionView } from './RateVersionView';

/** The id in the page URL (`?id=`), so a link opens the same version (D10). */
function idInUrl(): string | null {
  if (typeof window === 'undefined') return null;
  return versionIdOf(new URLSearchParams(window.location.search).get('id') ?? '');
}

/** SCR-RATE-01 rate version tab: open one version by id, then review it (FEAT-RATE-03 B1). */
export function RateVersionTab({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: (correlationId: string) => void;
}) {
  const [owner] = useState(() => screenOwner(token));
  const [opened, setOpened] = useState<string | null>(idInUrl);
  const [input, setInput] = useState(() => opened ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  const open = (event: React.FormEvent) => {
    event.preventDefault();
    const id = versionIdOf(input);
    setProblem(id ? null : 'Mã phiên bản gồm 36 ký tự dạng xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx.');
    if (!id) {
      inputRef.current?.focus();
      return;
    }
    setOpened(id);
    const url = new URL(window.location.href);
    url.searchParams.set('id', id);
    window.history.replaceState(window.history.state, '', url);
  };

  return (
    <div className="space-y-4">
      <SectionCard>
        <FilterBar
          idPrefix="rate-version-lookup"
          label="Mở phiên bản biểu giá"
          fields={[]}
          onChange={() => undefined}
          onClear={() => undefined}
          onSubmit={open}
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex min-w-0 flex-wrap items-end gap-2">
              <div className="flex w-full min-w-0 max-w-sm flex-col gap-1">
                <label htmlFor={inputId} className="text-sm font-semibold">
                  Mã phiên bản biểu giá
                </label>
                <input
                  ref={inputRef}
                  id={inputId}
                  className="modern-input w-full min-w-0 font-mono"
                  value={input}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={problem !== null}
                  aria-describedby={problem ? `${inputId}-problem` : undefined}
                  onChange={(event) => {
                    setInput(event.target.value);
                    setProblem(null);
                  }}
                />
              </div>
              <button type="submit" className={opened ? 'btn-secondary' : 'btn-primary'}>
                <Search size={16} aria-hidden="true" />
                Mở phiên bản
              </button>
            </div>
            {problem && (
              <p id={`${inputId}-problem`} role="alert" className="w-full text-sm">
                {problem}
              </p>
            )}
          </div>
        </FilterBar>
      </SectionCard>
      {opened ? (
        <RateVersionView
          key={opened}
          owner={owner}
          id={opened}
          onSessionInvalid={onSessionInvalid}
        />
      ) : (
        <EmptyState
          testId="state-not-opened"
          title="Chưa mở phiên bản nào"
          description="Nhập mã của một phiên bản biểu giá để xem nguồn hợp đồng, người soạn, người duyệt và gửi duyệt, duyệt hoặc từ chối phiên bản đó."
        />
      )}
    </div>
  );
}
