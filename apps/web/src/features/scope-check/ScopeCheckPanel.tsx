'use client';

import Link from 'next/link';
import React, { useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import {
  type CheckScopeResult,
  checkUserScope,
  ScopeCheckError,
  type ScopeCheckFailure,
  type ScopeCheckField,
  validateScopeCheckForm,
} from './scope-check-api';

const FAILURE_COPY: Record<ScopeCheckFailure, [string, string]> = {
  expired: ['Phiên đăng nhập đã hết hạn', 'Vui lòng đăng nhập lại trước khi kiểm tra phạm vi.'],
  forbidden: [
    'Không được phép truy cập phạm vi này (403)',
    'Tài khoản hiện tại không có quyền trên tài nguyên đã chọn hoặc tài khoản đang bị khóa.',
  ],
  validation: [
    'Thông tin kiểm tra chưa hợp lệ (400)',
    'Cần chỉ định ít nhất một mã chi nhánh, kho hàng hoặc tài khoản vận chuyển hợp lệ.',
  ],
  unavailable: [
    'Không thể kiểm tra phạm vi lúc này',
    'Máy chủ không phản hồi đúng hợp đồng dữ liệu. Vui lòng thử lại.',
  ],
};

function renderScopes(scopes: string[], emptyText: string) {
  if (scopes.length === 0) {
    return <span className="text-xs text-(--text-secondary)">{emptyText}</span>;
  }
  return (
    <ul className="flex flex-wrap gap-1.5">
      {scopes.map((scope) => (
        <li
          key={scope}
          className="rounded border border-(--border-subtle) px-2 py-0.5 font-mono text-xs"
        >
          {scope === '*' ? 'Toàn bộ (*)' : scope}
        </li>
      ))}
    </ul>
  );
}

/**
 * FEAT-RBAC-02 Slice B2: verifies current session scope authorization against
 * POST /api/v1/users/check-scope (BR-SCOPE-05).
 */
export function ScopeCheckPanel({
  token,
  onSignedOut,
}: {
  token: string;
  onSignedOut: () => void;
}) {
  const [storeId, setStoreId] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [carrierAccountId, setCarrierAccountId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<ScopeCheckField | null>(null);
  const fieldRefs = {
    storeId: useRef<HTMLInputElement>(null),
    warehouseId: useRef<HTMLInputElement>(null),
    carrierAccountId: useRef<HTMLInputElement>(null),
  };
  const invalidProps = (field: ScopeCheckField) =>
    errorField === field
      ? { 'aria-invalid': true as const, 'aria-describedby': 'scope-check-form-error' }
      : {};
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<CheckScopeResult | null>(null);
  const [failure, setFailure] = useState<{
    kind: ScopeCheckFailure;
    correlationId: string | null;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const validation = validateScopeCheckForm({ storeId, warehouseId, carrierAccountId });
    if (!validation.ok) {
      setFormError(validation.message);
      setErrorField(validation.field);
      fieldRefs[validation.field].current?.focus();
      setResult(null);
      setFailure(null);
      return;
    }
    setFormError(null);
    setErrorField(null);
    setFailure(null);
    setResult(null);
    setSubmitting(true);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await checkUserScope(
        token,
        validation.payload,
        onSignedOut,
        controller.signal
      );
      if (!controller.signal.aborted) {
        setResult(response);
      }
    } catch (error: unknown) {
      if (controller.signal.aborted) return;
      if (error instanceof ScopeCheckError) {
        setFailure({ kind: error.kind, correlationId: error.correlationId });
      } else {
        setFailure({ kind: 'unavailable', correlationId: null });
      }
    } finally {
      if (!controller.signal.aborted) {
        setSubmitting(false);
      }
    }
  }

  function handleReset() {
    abortRef.current?.abort();
    setStoreId('');
    setWarehouseId('');
    setCarrierAccountId('');
    setFormError(null);
    setErrorField(null);
    setResult(null);
    setFailure(null);
    setSubmitting(false);
  }

  return (
    <section aria-label="Kiểm tra phạm vi quyền hạn" className="space-y-4">
      <form
        onSubmit={handleSubmit}
        noValidate
        data-testid="scope-check-form"
        className="modern-card space-y-4 p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">Thông tin tài nguyên cần kiểm tra</h2>
            <p className="text-xs text-(--text-secondary)">
              Nhập ít nhất một mã chi nhánh, kho hàng hoặc tài khoản vận chuyển để kiểm tra quyền
              truy cập trực tiếp từ máy chủ.
            </p>
          </div>
          <Link href="/settings/users" className="btn-secondary text-xs">
            Quay lại quản lý người dùng
          </Link>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1">
            <label htmlFor="scope-store-id" className="block text-sm font-medium">
              Mã chi nhánh / cửa hàng
            </label>
            <input
              ref={fieldRefs.storeId}
              {...invalidProps('storeId')}
              id="scope-store-id"
              name="store_id"
              type="text"
              value={storeId}
              onChange={(e) => setStoreId(e.target.value)}
              placeholder="Ví dụ: store_hcm_01"
              className="w-full rounded border border-(--border-subtle) bg-transparent px-3 py-2 text-sm"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="scope-warehouse-id" className="block text-sm font-medium">
              Mã kho hàng
            </label>
            <input
              ref={fieldRefs.warehouseId}
              {...invalidProps('warehouseId')}
              id="scope-warehouse-id"
              name="warehouse_id"
              type="text"
              value={warehouseId}
              onChange={(e) => setWarehouseId(e.target.value)}
              placeholder="Ví dụ: wh_hn_01"
              className="w-full rounded border border-(--border-subtle) bg-transparent px-3 py-2 text-sm"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="scope-carrier-account-id" className="block text-sm font-medium">
              Mã tài khoản vận chuyển
            </label>
            <input
              ref={fieldRefs.carrierAccountId}
              {...invalidProps('carrierAccountId')}
              id="scope-carrier-account-id"
              name="carrier_account_id"
              type="text"
              value={carrierAccountId}
              onChange={(e) => setCarrierAccountId(e.target.value)}
              placeholder="Ví dụ: ca_ghn_01"
              className="w-full rounded border border-(--border-subtle) bg-transparent px-3 py-2 text-sm"
            />
          </div>
        </div>

        {formError && (
          <p
            id="scope-check-form-error"
            role="alert"
            data-testid="scope-check-form-error"
            className="rounded border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-sm text-(--status-warn-text)"
          >
            {formError}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={submitting}
            data-testid="scope-check-submit"
            className="btn-primary text-sm"
          >
            {submitting ? 'Đang kiểm tra...' : 'Kiểm tra phạm vi'}
          </button>
          <button
            type="button"
            onClick={handleReset}
            data-testid="scope-check-reset"
            className="btn-secondary text-sm"
          >
            Xóa bộ lọc
          </button>
        </div>
      </form>

      {failure && (
        <div
          role="alert"
          data-testid={`scope-check-error-${failure.kind}`}
          className="space-y-2 rounded border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm text-(--status-risk-text)"
        >
          <p className="font-semibold">{FAILURE_COPY[failure.kind][0]}</p>
          <p>{FAILURE_COPY[failure.kind][1]}</p>
          {failure.correlationId && <CorrelationId value={failure.correlationId} />}
        </div>
      )}

      {result && (
        <div
          role="status"
          data-testid="scope-check-result"
          className="modern-card space-y-4 border border-(--status-ok-border) p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-(--status-ok-text)">
              {result.data.authorized
                ? 'Hợp lệ — Tài khoản được phép truy cập phạm vi đã chọn'
                : 'Không hợp lệ — Phạm vi bị từ chối'}
            </h3>
            <span className="rounded border border-(--status-ok-border) bg-(--status-ok-bg) px-2 py-0.5 text-xs font-medium text-(--status-ok-text)">
              Vai trò: {result.data.role}
            </span>
          </div>

          <p className="text-xs text-(--text-secondary)">
            Mã người dùng:{' '}
            <code className="font-mono break-all" data-testid="scope-check-user-id">
              {result.data.user_id}
            </code>
          </p>

          {result.correlationId && <CorrelationId value={result.correlationId} />}

          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <div className="space-y-1">
              <dt className="text-xs font-medium text-(--text-secondary)">Phạm vi chi nhánh</dt>
              <dd data-testid="scope-check-stores">
                {renderScopes(result.data.store_scopes, 'Chưa cấp chi nhánh')}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-xs font-medium text-(--text-secondary)">Phạm vi kho hàng</dt>
              <dd data-testid="scope-check-warehouses">
                {renderScopes(result.data.warehouse_scopes, 'Chưa cấp kho hàng')}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-xs font-medium text-(--text-secondary)">
                Phạm vi tài khoản vận chuyển
              </dt>
              <dd data-testid="scope-check-carriers">
                {renderScopes(result.data.carrier_account_scopes, 'Chưa cấp tài khoản vận chuyển')}
              </dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
}
