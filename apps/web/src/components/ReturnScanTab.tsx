'use client';

import React from 'react';
import Link from 'next/link';
import {
  ClipboardList,
  Ellipsis,
  FileWarning,
  ImagePlus,
  PackageOpen,
  ScanBarcode,
} from 'lucide-react';
import { PageHeader } from './ui/PageHeader';
import styles from './ReturnScanTab.module.css';
import { ShellTargets } from './shell/AppShell';
import { CollapseTechnicalReferences } from './notifications/StatePanels';
import { ReturnEvidencePanel } from '@/features/return-evidence/ReturnEvidencePanel';
import { ReturnEvidenceListPanel } from '@/features/return-evidence/ReturnEvidenceListPanel';
import { ReturnIssuePanel } from '@/features/return-issues/ReturnIssuePanel';

/**
 * `focusKey` changes on every console navigation (the URL query), so a link, palette choice or
 * history step that lands on this view moves focus to its heading even when the view was
 * already mounted (for example `/` defaulting to returns, then `/?view=returns`).
 */
export function ReturnScanTab({
  focusKey = '',
  secondaryActions,
}: {
  focusKey?: string;
  secondaryActions?: React.ReactNode;
}) {
  const [task, setTask] = React.useState('browse');
  const [toolsOpen, setToolsOpen] = React.useState(false);
  const canReceive = React.useContext(ShellTargets).some((target) => target.id === 'returns');
  const heading = React.useRef<HTMLHeadingElement>(null);
  React.useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [focusKey]);
  return (
    <CollapseTechnicalReferences.Provider value>
      <div className={`${styles.desk} min-w-0 space-y-4`}>
        <PageHeader
          headingRef={heading}
          icon={PackageOpen}
          title="Quản lý nhập hoàn"
          description="Theo dõi bằng chứng và ghi nhận kiện hoàn thiếu hoặc hư hỏng."
          secondaryActions={
            secondaryActions && (
              <button
                type="button"
                className="btn-secondary"
                aria-expanded={toolsOpen}
                aria-controls="returns-tools"
                onClick={() => setToolsOpen(!toolsOpen)}
              >
                <Ellipsis size={16} aria-hidden="true" /> Thao tác khác
              </button>
            )
          }
          primaryAction={
            canReceive && (
              <Link
                href="/returns/scan"
                className={task === 'browse' ? 'btn-primary' : 'btn-secondary'}
              >
                <ScanBarcode size={17} aria-hidden="true" />
                Quét hàng hoàn
              </Link>
            )
          }
        />
        {secondaryActions && (
          <div id="returns-tools" hidden={!toolsOpen}>
            {secondaryActions}
          </div>
        )}
        <div
          role="group"
          aria-label="Công việc nhập hoàn"
          className="grid grid-cols-3 gap-1 border-b border-(--border-subtle) sm:flex"
        >
          {(
            [
              ['browse', 'Bằng chứng đã lưu', 'Đã lưu', ClipboardList],
              ['upload', 'Thêm bằng chứng', 'Thêm', ImagePlus],
              ['issue', 'Hoàn thiếu hoặc hỏng', 'Thiếu hoặc hỏng', FileWarning],
            ] as const
          ).map(([id, label, shortLabel, Icon]) => (
            <button
              key={id}
              type="button"
              aria-pressed={task === id}
              aria-label={label}
              aria-controls={`returns-${id}`}
              className="flex min-h-11 items-center justify-center gap-1 rounded-t-md border-b-2 border-transparent px-1 text-sm font-medium text-(--text-secondary) hover:bg-(--bg-hover) aria-pressed:border-(--primary) aria-pressed:bg-(--surface-brand-strong) aria-pressed:text-(--surface-brand-text) sm:gap-2 sm:px-3"
              onClick={() => setTask(id)}
            >
              <Icon size={16} aria-hidden="true" />
              <span className="sm:hidden">{shortLabel}</span>
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </div>
        <div
          id="returns-browse"
          hidden={task !== 'browse'}
          className={canReceive ? styles.evidenceList : undefined}
        >
          <ReturnEvidenceListPanel compactActions />
        </div>
        <div id="returns-upload" hidden={task !== 'upload'}>
          <ReturnEvidencePanel />
        </div>
        <div id="returns-issue" hidden={task !== 'issue'}>
          <ReturnIssuePanel />
        </div>
      </div>
    </CollapseTechnicalReferences.Provider>
  );
}
