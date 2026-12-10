'use client';

import { ShieldAlert } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { TechnicalDetails } from '@/app/settings/users/TechnicalDetails';
import { userRoleLabel } from '@/features/user-list/user-list-query';
import type { User } from '@/types/domain';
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
    'Không được phép truy cập phạm vi này',
    'Tài khoản hiện tại không có quyền trên tài nguyên đã chọn hoặc tài khoản đang bị khóa.',
  ],
  validation: [
    'Thông tin kiểm tra chưa hợp lệ',
    'Cần chỉ định ít nhất một mã chi nhánh, kho hàng hoặc tài khoản vận chuyển hợp lệ.',
  ],
  unavailable: [
    'Không thể kiểm tra phạm vi lúc này',
    'Chưa nhận được kết quả kiểm tra. Vui lòng thử lại.',
  ],
};

function renderScopes(scopes: string[], emptyText: string) {
  if (scopes.length === 0) {
    return <span className="text-xs text-(--text-secondary)">{emptyText}</span>;
  }
  return (
    <ul className="flex flex-wrap gap-1.5">
      {scopes.map((scope) => (
        <li key={scope} className="break-all font-mono text-xs text-(--text-secondary)">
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
  user,
}: {
  token: string;
  user: User | null;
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
      <SectionCard
        title="Phạm vi cần kiểm tra"
        description="Chọn hoặc nhập ít nhất một mã để kiểm tra quyền truy cập."
      >
        <form
          id="check-scope"
          onSubmit={handleSubmit}
          noValidate
          data-testid="scope-check-form"
          className="space-y-4"
        >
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
                list="scope-stores"
                placeholder="Chọn hoặc nhập mã chi nhánh"
                className="modern-input w-full"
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
                list="scope-warehouses"
                placeholder="Chọn hoặc nhập mã kho"
                className="modern-input w-full"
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
                placeholder="Nhập mã tài khoản vận chuyển"
                className="modern-input w-full"
              />
            </div>
          </div>

          <datalist id="scope-stores">
            {user?.store_scopes
              ?.filter((s) => s !== '*')
              .map((s) => (
                <option key={s} value={s} />
              ))}
          </datalist>
          <datalist id="scope-warehouses">
            {user?.warehouse_scopes
              ?.filter((s) => s !== '*')
              .map((s) => (
                <option key={s} value={s} />
              ))}
          </datalist>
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
              Xóa nội dung
            </button>
          </div>
        </form>
      </SectionCard>

      {failure && (
        <div role="alert" data-testid={`scope-check-error-${failure.kind}`}>
          <EmptyState
            icon={ShieldAlert}
            title={FAILURE_COPY[failure.kind][0]}
            description={FAILURE_COPY[failure.kind][1]}
            action={
              failure.kind === 'unavailable' ? (
                <button type="submit" form="check-scope" className="btn-secondary">
                  Kiểm tra lại
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => fieldRefs.storeId.current?.focus()}
                >
                  Chọn lại phạm vi
                </button>
              )
            }
          >
            {failure.correlationId && (
              <TechnicalDetails>
                <CorrelationId value={failure.correlationId} />
              </TechnicalDetails>
            )}
          </EmptyState>
        </div>
      )}

      {result && (
        <SectionCard
          testId="scope-check-result"
          title="Kết quả kiểm tra"
          description={userRoleLabel(result.data.role)}
        >
          <p
            role="status"
            className={
              result.data.authorized
                ? 'mb-3 font-semibold text-(--status-ok-text)'
                : 'mb-3 font-semibold text-(--status-risk-text)'
            }
          >
            {result.data.authorized
              ? 'Hợp lệ — Tài khoản được phép truy cập phạm vi đã chọn'
              : 'Không hợp lệ — Phạm vi bị từ chối'}
          </p>
          <dl className="mb-4 grid gap-3 text-sm sm:grid-cols-3">
            {(
              [
                ['Chi nhánh', result.data.store_scopes],
                ['Kho hàng', result.data.warehouse_scopes],
                ['Tài khoản vận chuyển', result.data.carrier_account_scopes],
              ] as const
            ).map(([label, scopes]) => (
              <div key={label}>
                <dt className="text-(--text-secondary)">{label}</dt>
                <dd className="font-semibold">
                  {scopes.includes('*')
                    ? 'Toàn bộ'
                    : scopes.length
                      ? `${scopes.length} được cấp`
                      : 'Chưa cấp'}
                </dd>
              </div>
            ))}
          </dl>
          <TechnicalDetails>
            <p>
              Vai trò hệ thống <code className="font-mono">{result.data.role}</code>
            </p>
            <p>
              Mã người dùng{' '}
              <code className="font-mono break-all" data-testid="scope-check-user-id">
                {result.data.user_id}
              </code>
            </p>
            <CorrelationId value={result.correlationId} />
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
                  {renderScopes(
                    result.data.carrier_account_scopes,
                    'Chưa cấp tài khoản vận chuyển'
                  )}
                </dd>
              </div>
            </dl>
          </TechnicalDetails>
        </SectionCard>
      )}
    </section>
  );
}
