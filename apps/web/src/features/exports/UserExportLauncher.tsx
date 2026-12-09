'use client';

import React, { useCallback, useState } from 'react';
import { FileDown } from 'lucide-react';
import { useExportPermission } from './WarehouseExportLauncher';
import { UserExportDialog } from './UserExportDialog';

/**
 * FEAT-COM-05 B2a: the user export entry point on `/settings/users`, shown only when the
 * caller's role grants `iam:manage_users` (fails closed while loading or on any error). The API
 * remains the authoritative permission source on every export request and download.
 */
export function useManageUsersPermission() {
  return useExportPermission('iam:manage_users');
}

export function UserExportLauncher() {
  return useManageUsersPermission() ? <UserExportButton /> : null;
}

export function UserExportButton({
  onClose,
  onExported,
}: {
  onClose?: () => void;
  onExported?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => {
    setOpen(false);
    onClose?.();
  }, [onClose]);
  return (
    <div className="flex justify-end">
      <button
        type="button"
        className="btn-secondary inline-flex items-center gap-2"
        onClick={() => setOpen(true)}
      >
        <FileDown aria-hidden="true" className="h-4 w-4" />
        Xuất danh sách người dùng
      </button>
      {open && <UserExportDialog onClose={close} onExported={onExported} />}
    </div>
  );
}
