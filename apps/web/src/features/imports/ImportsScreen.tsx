'use client';

import React, { useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { CapabilityOffPanel } from '@/features/shop-entitlements/capability-off';
import { FOCUS_RING, Notice } from './ImportFeedback';
import { ImportDetail } from './ImportDetail';
import { ImportHistory } from './ImportHistory';
import { ImportUploadForm } from './ImportUploadForm';
import { IMPORT_TEMPLATE_LABEL, type UploadOwner } from './import-state';
import { TemplateDownload } from './TemplateDownload';
import { selectImportTemplate, useUploadSnapshot } from './upload-store';

export function ImportsScreen() {
  const { lock, owner, templateType, reading, inFlight } = useUploadSnapshot();
  const label = IMPORT_TEMPLATE_LABEL[templateType];
  const { logout } = useAuth();
  // D-B1c-1: the open import is bound to the session that opened it.
  const [open, setOpen] = useState<{ id: string; owner: UploadOwner } | null>(null);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const openId = open && open.owner === owner ? open.id : null;

  return (
    <div data-testid="imports-screen" className="min-h-screen bg-[var(--bg-app)] px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-4xl space-y-6 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-[var(--text-primary)]">
        <div className="space-y-1 border-b border-[var(--border-subtle)] pb-4">
          <h1 className="text-xl font-bold">Nhập dữ liệu {label}</h1>
          <p className="text-sm text-[var(--text-secondary)]">
            Tải lên tệp CSV {label} và xem kết quả kiểm tra trước khi áp dụng.
          </p>
        </div>
        {lock?.kind === 'forbidden' && (
          <Notice
            testId="imports-forbidden"
            title={`Không có quyền nhập dữ liệu ${label}`}
            correlationId={lock.correlationId}
          >
            <p>
              Tài khoản cần quyền <span className="font-mono">iam:shop_config</span>. Không có dữ
              liệu nào bị thay đổi; hãy liên hệ chủ shop để được cấp quyền.
            </p>
          </Notice>
        )}
        {lock?.kind === 'capability_off' && (
          <CapabilityOffPanel
            capability={lock.capability}
            correlationId={lock.correlationId ?? null}
          />
        )}
        {lock?.kind === 'session' && (
          <Notice
            testId="imports-unauthorized"
            title="Phiên đăng nhập đã hết hạn"
            correlationId={lock.correlationId}
          >
            <p>Đăng nhập lại để tiếp tục. Không có dữ liệu nào bị thay đổi.</p>
            {/* Clears the rejected session, then a full page load starts sign-in from scratch. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/" onClick={logout} className={`btn-primary ${FOCUS_RING}`}>
              Đăng nhập lại
            </a>
          </Notice>
        )}
        {!lock && (
          <div className="max-w-xs space-y-1">
            <label htmlFor="import-template-type" className="block text-sm font-medium">
              Loại dữ liệu
            </label>
            <select
              id="import-template-type"
              className="modern-input min-h-10"
              value={templateType}
              disabled={reading || inFlight || !!openId}
              onChange={(event) => {
                const choice = event.currentTarget.value;
                if (choice !== 'branches' && choice !== 'warehouses') return;
                if (selectImportTemplate(choice)) setOpen(null);
              }}
            >
              <option value="branches">Chi nhánh</option>
              <option value="warehouses">Kho hàng</option>
            </select>
          </div>
        )}
        {!lock && <TemplateDownload key={`template-${templateType}`} templateType={templateType} />}
        <ImportUploadForm key={`upload-${templateType}`} templateType={templateType} />
        {!lock && (
          <ImportHistory
            key={`history-${templateType}`}
            templateType={templateType}
            onOpen={(id) => owner && setOpen({ id, owner })}
            refreshKey={historyRefresh}
          />
        )}
        {!lock && owner && openId && (
          <ImportDetail
            key={openId}
            id={openId}
            templateType={templateType}
            owner={owner}
            onClose={() => setOpen(null)}
            onMutated={() => setHistoryRefresh((n) => n + 1)}
          />
        )}
      </div>
    </div>
  );
}
