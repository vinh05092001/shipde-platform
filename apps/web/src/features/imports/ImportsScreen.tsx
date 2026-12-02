'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ImportSummary } from '@shipde/contracts';
import {
  getBranchImportDetail,
  isImportRequestError,
  listBranchImports,
  toImportRequestError,
} from './api';
import {
  IMPORT_LIST_LIMIT,
  createStaleGuard,
  type ImportRequestError,
  type SafeImportDetail,
} from './import-state';
import { ForbiddenNotice, SessionExpiredNotice } from './ImportFeedback';
import { ImportUploadForm } from './ImportUploadForm';
import { ImportListSection } from './ImportListSection';
import { ImportDetailPanel } from './ImportDetailPanel';
import { ImportRowsTable } from './ImportRowsTable';

export function ImportsScreen() {
  const [forbiddenError, setForbiddenError] = useState<ImportRequestError | null>(null);
  const [unauthorizedError, setUnauthorizedError] = useState<ImportRequestError | null>(null);

  const [items, setItems] = useState<ImportSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<ImportRequestError | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SafeImportDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailRefreshing, setDetailRefreshing] = useState(false);
  const [detailError, setDetailError] = useState<ImportRequestError | null>(null);
  const [rowsRefreshToken, setRowsRefreshToken] = useState(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const listGuardRef = useRef(createStaleGuard());
  const detailGuardRef = useRef(createStaleGuard());

  const handleForbidden = useCallback((error: ImportRequestError) => {
    listGuardRef.current.invalidate();
    detailGuardRef.current.invalidate();
    setForbiddenError(error);
    setListLoading(false);
    setDetailLoading(false);
    setDetailRefreshing(false);
  }, []);

  const handleUnauthorized = useCallback((error: ImportRequestError) => {
    listGuardRef.current.invalidate();
    detailGuardRef.current.invalidate();
    setUnauthorizedError(error);
    setListLoading(false);
    setDetailLoading(false);
    setDetailRefreshing(false);
  }, []);

  const fetchList = useCallback(
    async (targetOffset: number) => {
      const seq = listGuardRef.current.next();
      setListLoading(true);
      setListError(null);
      try {
        const res = await listBranchImports({ limit: IMPORT_LIST_LIMIT, offset: targetOffset });
        if (!listGuardRef.current.isLatest(seq)) return;
        setItems(res.items);
        setTotal(res.total);
      } catch (err) {
        const problem = isImportRequestError(err) ? err : toImportRequestError(undefined, null);
        if (problem.status === 403) {
          handleForbidden(problem);
          return;
        }
        if (problem.status === 401) {
          handleUnauthorized(problem);
          return;
        }
        if (!listGuardRef.current.isLatest(seq)) return;
        setListError(problem);
      } finally {
        if (listGuardRef.current.isLatest(seq)) {
          setListLoading(false);
        }
      }
    },
    [handleForbidden, handleUnauthorized]
  );

  useEffect(() => {
    const guard = listGuardRef.current;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch paged branch imports list
    void fetchList(offset);
    return () => {
      guard.invalidate();
    };
  }, [offset, fetchList]);

  const loadDetail = useCallback(
    async (id: string, isRefresh = false) => {
      const seq = detailGuardRef.current.next();
      setSelectedId(id);
      setDetailError(null);
      if (isRefresh) {
        setDetailRefreshing(true);
      } else {
        setDetail((current) => (current?.import.id === id ? current : null));
        setDetailLoading(true);
      }
      try {
        const nextDetail = await getBranchImportDetail(id);
        if (!detailGuardRef.current.isLatest(seq)) return;
        setDetail(nextDetail);
        if (isRefresh) {
          setRowsRefreshToken((token) => token + 1);
          setItems((prev) =>
            prev.map((item) => (item.id === nextDetail.import.id ? nextDetail.import : item))
          );
        }
      } catch (err) {
        const problem = isImportRequestError(err) ? err : toImportRequestError(undefined, null);
        if (problem.status === 403) {
          handleForbidden(problem);
          return;
        }
        if (problem.status === 401) {
          handleUnauthorized(problem);
          return;
        }
        if (!detailGuardRef.current.isLatest(seq)) return;
        setDetailError(problem);
      } finally {
        if (detailGuardRef.current.isLatest(seq)) {
          setDetailLoading(false);
          setDetailRefreshing(false);
        }
      }
    },
    [handleForbidden, handleUnauthorized]
  );

  const handleUploaded = (uploadedDetail: SafeImportDetail) => {
    detailGuardRef.current.invalidate();
    const sameSelection = selectedId === uploadedDetail.import.id;
    setSelectedId(uploadedDetail.import.id);
    setDetail(uploadedDetail);
    setDetailError(null);
    setDetailLoading(false);
    if (sameSelection) {
      setRowsRefreshToken((token) => token + 1);
    }
    if (offset === 0) {
      void fetchList(0);
    } else {
      setOffset(0);
    }
  };

  const blockedByAuth = Boolean(forbiddenError || unauthorizedError);

  return (
    <div
      data-testid="imports-screen"
      className="min-h-screen bg-[var(--bg-app)] px-4 py-6 sm:px-6 lg:px-8"
    >
      <div className="mx-auto max-w-6xl space-y-6 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6">
        <header className="space-y-1 border-b border-[var(--border-subtle)] pb-4">
          <h1 className="text-xl font-bold text-[var(--text-primary)]">
            Nhập dữ liệu chi nhánh (SCR-IMPORT-01)
          </h1>
          <p className="text-sm text-[var(--text-secondary)]">
            Tải tệp mẫu CSV, tải lên danh sách chi nhánh và kiểm tra kết quả từng dòng trước khi áp
            dụng.
          </p>
        </header>

        {forbiddenError && <ForbiddenNotice correlationId={forbiddenError.correlationId} />}
        {!forbiddenError && unauthorizedError && (
          <SessionExpiredNotice correlationId={unauthorizedError.correlationId} />
        )}

        <ImportUploadForm
          forbidden={Boolean(forbiddenError)}
          unauthorized={Boolean(unauthorizedError)}
          onUploaded={handleUploaded}
          onForbidden={handleForbidden}
          onUnauthorized={handleUnauthorized}
          fileInputRef={fileInputRef}
        />

        {!blockedByAuth && (
          <ImportListSection
            items={items}
            total={total}
            offset={offset}
            loading={listLoading}
            error={listError}
            selectedId={selectedId}
            onRetry={() => void fetchList(offset)}
            onSelect={(id) => void loadDetail(id, false)}
            onPrevPage={() => setOffset((prev) => Math.max(0, prev - IMPORT_LIST_LIMIT))}
            onNextPage={() => setOffset((prev) => prev + IMPORT_LIST_LIMIT)}
            onFocusUpload={() => fileInputRef.current?.focus()}
          />
        )}

        {!blockedByAuth && selectedId && (
          <div className="space-y-6 border-t border-[var(--border-subtle)] pt-6">
            <ImportDetailPanel
              detail={detail}
              loading={detailLoading}
              refreshing={detailRefreshing}
              error={detailError}
              onRefresh={() => void loadDetail(selectedId, true)}
              onSelectRevision={(id) => void loadDetail(id, false)}
            />
            <ImportRowsTable
              key={selectedId}
              importId={selectedId}
              importStatus={detail?.import.status ?? ''}
              refreshToken={rowsRefreshToken}
              onForbidden={handleForbidden}
              onUnauthorized={handleUnauthorized}
            />
          </div>
        )}
      </div>
    </div>
  );
}
