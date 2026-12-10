'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { FileDown } from 'lucide-react';
import { loadPermissionCodes } from './api';
import { useStoredSessionToken } from '@/features/branch-activity/useBranchActivity';
import { WarehouseExportDialog } from './WarehouseExportDialog';

/**
 * Resolves a single export capability from /me + /roles (fails closed while loading or on any
 * error). The API remains the permission source on every create, status check and download.
 */
export function useExportPermission(permission: string) {
  const token = useStoredSessionToken();
  const [grantedToken, setGrantedToken] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    loadPermissionCodes(abort.signal)
      .then((codes) => {
        if (!abort.signal.aborted) setGrantedToken(codes.includes(permission) ? token : null);
      })
      .catch(() => undefined);
    return () => abort.abort();
  }, [token, permission]);
  return !!token && token === grantedToken;
}

/**
 * FEAT-COM-05 B1: the export entry point, shown only when the caller's role grants
 * iam:shop_config (fails closed while loading or on any error). The API still enforces it.
 */
export function useShopConfigPermission() {
  return useExportPermission('iam:shop_config');
}

export function WarehouseExportLauncher() {
  return useShopConfigPermission() ? <WarehouseExportButton /> : null;
}

export function WarehouseExportButton({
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
      <WarehouseExportTrigger onOpen={() => setOpen(true)} />
      {open && <WarehouseExportDialog onClose={close} onExported={onExported} />}
    </div>
  );
}

export function WarehouseExportTrigger({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" className="btn-secondary inline-flex items-center gap-2" onClick={onOpen}>
      <FileDown aria-hidden="true" className="h-4 w-4" />
      Xuất danh sách kho
    </button>
  );
}
