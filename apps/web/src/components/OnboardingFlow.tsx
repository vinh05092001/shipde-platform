'use client';

import React, { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { formatTime } from '@/features/tracking/labels';
import Link from 'next/link';
import {
  CheckCircle2,
  RefreshCw,
  RotateCcw,
  CircleAlert,
  TriangleAlert,
  Store,
  X,
  ShieldAlert,
} from 'lucide-react';
import {
  OnboardingStepId,
  OnboardingStepStatus,
  OnboardingOverallStatus,
  type OnboardingStateResponseDto,
} from '@shipde/contracts';

export interface WarehouseFormData {
  name: string;
  phone: string;
  address: string;
  city: string;
  district: string;
}

export function validateWarehouseInput(input: WarehouseFormData): {
  isValid: boolean;
  errors: Record<string, string>;
} {
  const errors: Record<string, string> = {};
  if (!input.name || input.name.trim().length < 2) {
    errors.name = 'Tên kho phải có ít nhất 2 ký tự';
  }
  const cleanPhone = (input.phone || '').trim().replace(/[\s.-]/g, '');
  const vnPhoneRegex = /^(0|\+84)(3|5|7|8|9)[0-9]{8}$/;
  if (!cleanPhone || !vnPhoneRegex.test(cleanPhone)) {
    errors.phone = 'Số điện thoại kho không đúng định dạng Việt Nam (VD: 0901234567)';
  }
  if (!input.address || input.address.trim().length < 3) {
    errors.address = 'Địa chỉ kho phải có ít nhất 3 ký tự';
  }
  for (const field of ['city', 'district'] as const) {
    if (!input[field]?.trim())
      errors[field] =
        field === 'city' ? 'Vui lòng nhập tỉnh/thành phố' : 'Vui lòng nhập quận/huyện';
  }
  return {
    isValid: Object.keys(errors).length === 0,
    errors,
  };
}

/**
 * Steps the server only completes from live evidence (FEAT-ONB-01, #1384): a bare completion is
 * refused (400) until a warehouse exists or a carrier account passed its connection test. The
 * checklist offers no bare "Hoàn thành" for them and shows this reason instead; the inline
 * warehouse form still submits its data.
 */
const EVIDENCE_REASON: Partial<Record<OnboardingStepId, string>> = {
  [OnboardingStepId.WAREHOUSE]: 'Cần tạo kho hàng trước (dùng "Thêm kho" hoặc trang kho hàng).',
  [OnboardingStepId.CARRIER_ACCOUNT]:
    'Cần một tài khoản hãng vận chuyển kiểm tra kết nối thành công trước.',
};

export interface OnboardingFlowProps {
  state?: OnboardingStateResponseDto | null;
  loading?: boolean;
  error?: string | null;
  initialState?: OnboardingStateResponseDto | null;
  initialLoading?: boolean;
  initialError?: string | null;
  initialSuccess?: string | null;
  initialCanEdit?: boolean;
  initialWarehouseFormOpen?: boolean;
  initialResetConfirmOpen?: boolean;
  onRefresh?: () => Promise<void> | void;
  onCompleteStep?: (stepId: OnboardingStepId, data?: Record<string, any>) => Promise<void>;
  onSkipStep?: (stepId: OnboardingStepId) => Promise<void>;
  onReset?: () => Promise<void>;
  onDismiss?: () => Promise<void>;
}

export function OnboardingFlow({
  state: propState,
  loading: propLoading,
  error: propError,
  initialState = null,
  initialLoading = false,
  initialError = null,
  initialSuccess = null,
  initialCanEdit,
  initialWarehouseFormOpen = false,
  initialResetConfirmOpen = false,
  onRefresh,
  onCompleteStep,
  onSkipStep,
  onReset,
  onDismiss,
}: OnboardingFlowProps) {
  const reduced = useReducedMotion();
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [submittingStep, setSubmittingStep] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [errorDismissed, setErrorDismissed] = useState<boolean>(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(initialSuccess);

  // Directly derive live server state, loading and error from props
  const state = propState !== undefined ? propState : initialState;
  const loading = (propLoading !== undefined ? propLoading : initialLoading) || refreshing;

  const rawError =
    localError !== null ? localError : propError !== undefined ? propError : initialError;
  const errorMessage = errorDismissed ? null : rawError;

  const setErrorMessage = (msg: string | null) => {
    setLocalError(msg);
    setErrorDismissed(false);
  };

  const dismissErrorMessage = () => {
    setErrorDismissed(true);
    setLocalError(null);
  };

  // Edit rights: server-authoritative boolean from API response or prop.
  // Unknown or undefined user/state fails closed to false (no edit).
  const canEdit =
    initialCanEdit !== undefined
      ? initialCanEdit
      : state?.can_edit !== undefined
        ? Boolean(state.can_edit)
        : false;

  // Warehouse inline form state
  const [warehouseFormOpen, setWarehouseFormOpen] = useState<boolean>(initialWarehouseFormOpen);
  const [warehouseData, setWarehouseData] = useState<WarehouseFormData>({
    name: '',
    phone: '',
    address: '',
    city: 'Hồ Chí Minh',
    district: '',
  });
  const [warehouseFieldErrors, setWarehouseFieldErrors] = useState<Record<string, string>>({});

  // Reset confirmation modal state & keyboard focus refs
  const [showResetConfirm, setShowResetConfirm] = useState<boolean>(initialResetConfirmOpen);
  const resetTriggerRef = useRef<HTMLButtonElement | null>(null);
  const resetDialogRef = useRef<HTMLDivElement | null>(null);
  const resetCancelRef = useRef<HTMLButtonElement | null>(null);
  const wasResetOpenRef = useRef<boolean>(false);
  const warehouseToggleRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!showResetConfirm) {
      if (wasResetOpenRef.current) {
        wasResetOpenRef.current = false;
        resetTriggerRef.current?.focus();
      }
      return;
    }

    wasResetOpenRef.current = true;
    const prevOverflow = document.documentElement.style.overflowY;
    document.documentElement.style.overflowY = 'hidden';
    resetCancelRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !actionLoading) {
        event.preventDefault();
        setShowResetConfirm(false);
        return;
      }
      if (event.key === 'Tab' && resetDialogRef.current) {
        const focusable = Array.from(
          resetDialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.documentElement.style.overflowY = prevOverflow;
    };
  }, [showResetConfirm, actionLoading]);

  const getStepTitle = (stepId: OnboardingStepId): string => {
    const matched = state?.steps?.find((s) => s.id === stepId)?.title;
    if (matched) return matched;
    switch (stepId) {
      case OnboardingStepId.SHOP_PROFILE:
        return 'Hồ sơ cửa hàng & pháp lý';
      case OnboardingStepId.WAREHOUSE:
        return 'Kho hàng đầu tiên';
      case OnboardingStepId.INVITE_USERS:
        return 'Mời thành viên & phân quyền';
      case OnboardingStepId.CARRIER_ACCOUNT:
        return 'Kết nối hãng vận chuyển';
      case OnboardingStepId.OPERATING_DEFAULTS:
        return 'Cấu hình vận hành mặc định';
      case OnboardingStepId.TEST_ORDER:
        return 'Tạo đơn thử nghiệm & kiểm tra cước';
      default:
        return 'Thiết lập ban đầu';
    }
  };

  const handleRefresh = async () => {
    if (onRefresh) {
      setRefreshing(true);
      setErrorMessage(null);
      try {
        await onRefresh();
      } catch (err: any) {
        setErrorMessage(err?.message || 'Lỗi khi tải lại dữ liệu thiết lập ban đầu');
      } finally {
        setRefreshing(false);
      }
    }
  };

  const handleComplete = async (stepId: OnboardingStepId, data?: Record<string, any>) => {
    if (!canEdit) {
      setErrorMessage('Bạn không có quyền thực hiện thao tác này (cần quyền iam:shop_config).');
      return;
    }
    const stepTitle = getStepTitle(stepId);
    setSubmittingStep(stepId);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      if (onCompleteStep) {
        await onCompleteStep(stepId, data);
        setSuccessMessage(
          stepId === OnboardingStepId.WAREHOUSE ? 'Đã lưu kho.' : `Đã hoàn tất ${stepTitle}.`
        );
        if (stepId === OnboardingStepId.WAREHOUSE) {
          setWarehouseFormOpen(false);
        }
      }
    } catch (err: any) {
      setErrorMessage(err?.message || `Không thể hoàn thành bước "${stepTitle}"`);
    } finally {
      setSubmittingStep(null);
    }
  };

  const handleWarehouseSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) {
      setErrorMessage('Bạn không có quyền thêm kho hàng (cần quyền iam:shop_config).');
      return;
    }
    const { isValid, errors } = validateWarehouseInput(warehouseData);
    if (!isValid) {
      setWarehouseFieldErrors(errors);
      const firstInvalidField = (['name', 'phone', 'address', 'city', 'district'] as const).find(
        (field) => Boolean(errors[field])
      );
      if (firstInvalidField && typeof document !== 'undefined') {
        document.getElementById(`wh-${firstInvalidField}`)?.focus();
      }
      return;
    }
    setWarehouseFieldErrors({});
    await handleComplete(OnboardingStepId.WAREHOUSE, warehouseData);
  };

  const handleSkip = async (stepId: OnboardingStepId) => {
    if (!canEdit) {
      setErrorMessage('Bạn không có quyền bỏ qua bước này (cần quyền iam:shop_config).');
      return;
    }
    const stepTitle = getStepTitle(stepId);
    setSubmittingStep(stepId);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      if (onSkipStep) {
        await onSkipStep(stepId);
        setSuccessMessage(
          stepId === OnboardingStepId.INVITE_USERS
            ? 'Đã bỏ qua mời thành viên.'
            : 'Đã bỏ qua cài đặt mặc định.'
        );
      }
    } catch (err: any) {
      setErrorMessage(err?.message || `Không thể bỏ qua bước "${stepTitle}"`);
    } finally {
      setSubmittingStep(null);
    }
  };

  const handleResetConfirm = async () => {
    if (!canEdit) {
      setErrorMessage('Bạn không có quyền khởi tạo lại (cần quyền iam:shop_config).');
      return;
    }
    setActionLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      if (onReset) {
        await onReset();
        setSuccessMessage('Đã đặt lại tiến độ.');
        setShowResetConfirm(false);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Không thể khởi tạo lại tiến trình');
    } finally {
      setActionLoading(false);
    }
  };

  const handleDismiss = async () => {
    if (!canEdit) {
      setErrorMessage('Bạn không có quyền đóng hướng dẫn (cần quyền iam:shop_config).');
      return;
    }
    setActionLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      if (onDismiss) {
        await onDismiss();
        setSuccessMessage('Đã đóng hướng dẫn.');
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Không thể đóng hướng dẫn thiết lập');
    } finally {
      setActionLoading(false);
    }
  };

  // 1. Loading State
  if (loading) {
    return (
      <div
        className="w-full max-w-5xl mx-auto p-8 modern-card space-y-6"
        role="status"
        aria-live="polite"
        data-testid="onboarding-loading"
      >
        <div aria-hidden="true" className="space-y-3 motion-safe:animate-pulse">
          <div className="h-24 rounded-lg bg-(--bg-subtle)" />
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-20 rounded-lg bg-(--bg-subtle)" />
          ))}
        </div>
        <span className="sr-only">Đang tải danh sách thiết lập ban đầu...</span>
      </div>
    );
  }

  // 2. Empty State
  if (!state && !errorMessage) {
    return (
      <div
        className="w-full max-w-5xl mx-auto p-8 sm:p-12 modern-card rounded-2xl text-center space-y-4"
        data-testid="onboarding-empty"
      >
        <div className="w-14 h-14 mx-auto rounded-2xl bg-(--status-warn-bg) text-(--status-warn-text) flex items-center justify-center">
          <Store className="w-7 h-7" aria-hidden="true" />
        </div>
        <h1 className="text-xl font-bold">Chưa thiết lập</h1>
        <div className="pt-2">
          <button
            type="button"
            onClick={handleRefresh}
            className="btn-primary text-xs px-5 py-2.5 rounded-lg inline-flex items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
            aria-label="Tải thiết lập"
          >
            <RefreshCw className="w-4 h-4 mr-1.5" aria-hidden="true" />
            <span>Tải thiết lập</span>
          </button>
        </div>
      </div>
    );
  }

  const steps = state?.steps || [];
  const progressPercentage = state?.progress_percentage ?? 0;
  const isCompletedOverall = state?.status === OnboardingOverallStatus.COMPLETED;
  const isDismissed = state?.status === OnboardingOverallStatus.DISMISSED;

  const profile = steps.find((step) => step.id === OnboardingStepId.SHOP_PROFILE);
  const optionalSteps = steps.filter((step) => !step.required);
  const shippingSteps = [
    OnboardingStepId.CARRIER_ACCOUNT,
    OnboardingStepId.WAREHOUSE,
    OnboardingStepId.TEST_ORDER,
  ].flatMap((id) => steps.filter((step) => step.id === id));
  const reasons = [...new Set(steps.flatMap((step) => step.blocking_reasons))];
  // The first order can only be created once a carrier and a warehouse exist; the server then
  // confirms it from live evidence, so the step never offers a manual "complete" action.
  const orderReady = [OnboardingStepId.CARRIER_ACCOUNT, OnboardingStepId.WAREHOUSE].every(
    (id) => steps.find((step) => step.id === id)?.status === OnboardingStepStatus.COMPLETED
  );

  return (
    <div className="w-full max-w-5xl mx-auto space-y-4" data-testid="onboarding-container">
      {!state && <h1 className="text-2xl font-bold">Thiết lập shop</h1>}
      {/* View-Only / Forbidden Banner when user lacks iam:shop_config */}
      {state && !canEdit && (
        <div
          role="alert"
          aria-live="polite"
          data-testid="onboarding-forbidden-banner"
          className="p-4 rounded-xl bg-(--status-warn-bg) border border-(--status-warn-border) text-(--status-warn-text) flex items-start gap-3 shadow-xs"
        >
          <ShieldAlert
            className="w-5 h-5 text-(--status-warn-text) shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <span title="Bạn cần quyền cấu hình cửa hàng để chỉnh sửa">Chỉ xem tiến độ</span>
        </div>
      )}

      {/* Error Alert Banner with Recovery */}
      {errorMessage && (
        <div
          role="alert"
          aria-live="assertive"
          data-testid="onboarding-error-banner"
          className="p-4 rounded-xl bg-(--status-risk-bg) border border-(--status-risk-border) text-(--status-risk-text) flex flex-col sm:flex-row sm:items-start justify-between gap-3 shadow-xs"
        >
          <div className="flex items-start gap-3">
            <CircleAlert
              className="w-5 h-5 text-(--status-risk-text) shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="text-xs space-y-1">
              <div className="font-bold">Không thể hoàn tất thao tác</div>
              <div>{errorMessage}</div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 self-start">
            <button
              type="button"
              onClick={handleRefresh}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-(--status-risk-bg) hover:bg-(--status-risk-border) text-(--status-risk-text) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus) transition"
              aria-label="Thử lại tải dữ liệu"
            >
              Thử lại
            </button>
            <button
              type="button"
              onClick={dismissErrorMessage}
              className="p-1.5 rounded-lg text-(--status-risk-text) hover:text-(--status-risk-text) hover:bg-(--status-risk-border) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
              aria-label="Đóng thông báo lỗi"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* Success Alert Banner */}
      {successMessage && (
        <div
          role="status"
          aria-live="polite"
          data-testid="onboarding-success-banner"
          className="p-4 rounded-xl bg-(--status-ok-bg) border border-(--status-ok-border) text-(--status-ok-text) flex items-start justify-between gap-3 shadow-xs"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2
              className="w-5 h-5 text-(--status-ok-text) shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="text-xs space-y-1">
              <div>{successMessage}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage(null)}
            className="p-1.5 rounded-lg text-(--status-ok-text) hover:text-(--status-ok-text) hover:bg-(--status-ok-border) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus) shrink-0"
            aria-label="Đóng thông báo thành công"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Overall Completed Celebration Banner */}
      {isCompletedOverall && !isDismissed && (
        <div
          className="p-5 sm:p-6 rounded-2xl border border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text) space-y-4"
          data-testid="onboarding-completed-banner"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start sm:items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-(--bg-card) flex items-center justify-center font-bold text-lg shrink-0">
                <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-base font-bold">Sẵn sàng gửi hàng</h2>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Link href="/orders/new" className="btn-primary">
                Tạo đơn
              </Link>
              {canEdit && (
                <button
                  type="button"
                  onClick={handleDismiss}
                  disabled={actionLoading}
                  className="btn-secondary"
                  aria-label="Đóng hướng dẫn thiết lập"
                >
                  Đóng hướng dẫn
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Header & Progress Card */}
      {state && (
        <div className="modern-card rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-2xl font-bold">Thiết lập shop</h1>
            <div className="flex flex-wrap items-center gap-2">
              {state?.updated_at && (
                <time
                  dateTime={state.updated_at}
                  className="text-xs tabular-nums text-(--text-secondary)"
                >
                  {formatTime(state.updated_at)}
                </time>
              )}
              <button
                type="button"
                onClick={handleRefresh}
                disabled={loading}
                className="btn-secondary text-xs px-3 py-2 rounded-lg inline-flex items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                aria-label="Làm mới tiến trình thiết lập"
                title="Cập nhật lại trạng thái thực tế từ hệ thống"
              >
                <RefreshCw
                  className={`w-4 h-4 ${loading ? 'motion-safe:animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
              {canEdit && (
                <button
                  ref={resetTriggerRef}
                  type="button"
                  onClick={() => setShowResetConfirm(true)}
                  className="px-3 py-2 text-xs font-semibold text-(--text-secondary) hover:text-(--status-risk-text) border border-(--border-strong) hover:border-(--status-risk-border) rounded-lg transition inline-flex items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                  aria-label="Đặt lại tiến độ"
                >
                  <RotateCcw className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                  <span>Đặt lại</span>
                </button>
              )}
            </div>
          </div>

          {/* Progress Bar & Summary */}
          <div className="space-y-2 pt-2 border-t border-(--border-subtle)">
            <div className="flex items-baseline justify-between gap-2">
              <strong className="text-3xl tabular-nums text-(--primary)">
                {progressPercentage}%
              </strong>
              <span className="text-sm text-(--text-secondary)">
                {state?.completed_required_steps ?? 0}/{state?.total_required_steps ?? 0} bước bắt
                buộc
              </span>
            </div>
            <div
              className="w-full bg-(--bg-subtle) rounded-full h-2.5 overflow-hidden"
              role="progressbar"
              aria-valuenow={progressPercentage}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Tiến độ thiết lập ban đầu"
            >
              <motion.div
                className="h-full w-full origin-left rounded-full bg-(--primary)"
                initial={false}
                animate={{ scaleX: progressPercentage / 100 }}
                transition={{ duration: reduced ? 0 : 0.2, ease: 'easeOut' }}
              />
            </div>
          </div>
        </div>
      )}

      {state && (
        <section className="modern-card overflow-hidden">
          {profile && (
            <div className="flex items-center justify-between gap-3 border-b border-(--border-subtle) px-5 py-3 text-sm">
              <span className="flex items-center gap-2">
                <Store size={16} aria-hidden="true" /> Hồ sơ shop
              </span>
              {profile.status === OnboardingStepStatus.COMPLETED ? (
                <span className="text-(--status-ok-text)">Đã thiết lập</span>
              ) : (
                <Link href="/settings/shop" className="btn-secondary">
                  {canEdit ? 'Sửa hồ sơ' : 'Xem hồ sơ'}
                </Link>
              )}
            </div>
          )}
          <ol
            aria-label="Các bước gửi hàng"
            data-testid="onboarding-steps-list"
            className="divide-y divide-(--border-subtle)"
          >
            {shippingSteps.map((step, index) => {
              const done = step.status === OnboardingStepStatus.COMPLETED;
              const blocked = step.is_blocking || step.status === OnboardingStepStatus.BLOCKED;
              const isSubmitting = submittingStep === step.id;
              const warehouse = step.id === OnboardingStepId.WAREHOUSE;
              const firstOrder = step.id === OnboardingStepId.TEST_ORDER;
              const evidenceReason =
                !done && !blocked && canEdit ? EVIDENCE_REASON[step.id] : undefined;
              const title = warehouse
                ? 'Kho lấy hàng'
                : firstOrder
                  ? 'Đơn đầu tiên'
                  : 'Hãng vận chuyển';
              return (
                <li key={step.id} data-testid={`step-card-${step.id}`} className="p-5">
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className={`grid size-9 shrink-0 place-items-center rounded-full font-semibold ${done ? 'bg-(--status-ok-bg) text-(--status-ok-text)' : blocked ? 'bg-(--bg-subtle) text-(--text-secondary)' : 'bg-(--primary-subtle) text-(--primary)'}`}
                    >
                      {done ? <CheckCircle2 size={19} /> : index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <h2 className="font-semibold">{title}</h2>
                      <span
                        title={
                          firstOrder
                            ? 'Cần xác nhận vùng phục vụ, báo giá và đơn thử đã duyệt.'
                            : undefined
                        }
                        className="text-xs text-(--text-secondary)"
                      >
                        {done
                          ? 'Hoàn tất'
                          : firstOrder
                            ? orderReady
                              ? 'Chờ xác nhận'
                              : 'Chờ điều kiện'
                            : blocked
                              ? 'Chờ điều kiện'
                              : step.id === state.current_step
                                ? 'Đang thiết lập'
                                : 'Sẵn sàng'}
                      </span>
                    </div>
                    {firstOrder ? (
                      !done &&
                      (orderReady ? (
                        <Link
                          className="btn-primary"
                          href="/orders/new"
                          data-testid="first-order-cta"
                        >
                          Tạo đơn
                        </Link>
                      ) : (
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled
                          title="Cần hãng và kho trước"
                          data-testid="first-order-cta"
                        >
                          Tạo đơn
                        </button>
                      ))
                    ) : warehouse && canEdit && !done ? (
                      <button
                        ref={warehouseToggleRef}
                        type="button"
                        className="btn-secondary"
                        disabled={blocked || isSubmitting}
                        aria-expanded={warehouseFormOpen}
                        aria-controls="inline-warehouse-form"
                        aria-describedby={evidenceReason ? `complete-reason-${step.id}` : undefined}
                        data-testid="toggle-warehouse-form"
                        onClick={() => setWarehouseFormOpen(!warehouseFormOpen)}
                      >
                        {warehouseFormOpen ? 'Đóng mẫu' : 'Thêm kho'}
                      </button>
                    ) : blocked && canEdit && !done ? (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled
                        title="Cần hồ sơ shop trước"
                      >
                        {warehouse ? 'Thêm kho' : 'Kết nối hãng'}
                      </button>
                    ) : (
                      <Link
                        className="btn-secondary"
                        href={warehouse ? '/settings/warehouses' : '/settings/carriers'}
                        aria-describedby={evidenceReason ? `complete-reason-${step.id}` : undefined}
                      >
                        {warehouse ? 'Xem kho' : done || !canEdit ? 'Xem hãng' : 'Kết nối hãng'}
                      </Link>
                    )}
                  </div>
                  {evidenceReason && (
                    <p
                      id={`complete-reason-${step.id}`}
                      data-testid={`complete-reason-${step.id}`}
                      className="mt-2 pl-12 text-xs text-(--text-secondary)"
                    >
                      {evidenceReason}
                    </p>
                  )}
                  {/* Inline Warehouse Form */}
                  {warehouse && canEdit && !blocked && warehouseFormOpen && !done && (
                    <form
                      id="inline-warehouse-form"
                      noValidate
                      onSubmit={handleWarehouseSubmit}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape' && !isSubmitting) {
                          e.preventDefault();
                          setWarehouseFormOpen(false);
                          warehouseToggleRef.current?.focus();
                        }
                      }}
                      className="mt-4 p-4 rounded-xl bg-(--bg-subtle) border border-(--border-subtle) space-y-4"
                      data-testid="inline-warehouse-form"
                    >
                      <div className="font-bold text-xs text-(--text-primary) pb-1 border-b border-(--border-subtle)">
                        Thêm kho
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        {/* Warehouse Name */}
                        <div className="space-y-1">
                          <label
                            htmlFor="wh-name"
                            className="block text-xs font-semibold text-(--text-primary)"
                          >
                            Tên kho hàng{' '}
                            <span className="text-(--status-risk-text)" aria-hidden="true">
                              *
                            </span>
                          </label>
                          <input
                            id="wh-name"
                            type="text"
                            required
                            value={warehouseData.name}
                            onChange={(e) => {
                              setWarehouseData((prev) => ({ ...prev, name: e.target.value }));
                              if (warehouseFieldErrors.name) {
                                setWarehouseFieldErrors((prev) => ({ ...prev, name: '' }));
                              }
                            }}
                            aria-invalid={Boolean(warehouseFieldErrors.name)}
                            aria-describedby={
                              warehouseFieldErrors.name ? 'wh-name-error' : undefined
                            }
                            placeholder="VD: Kho Tân Bình (Trụ sở)"
                            className={`w-full px-3 py-2 rounded-lg border text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--border-focus) ${
                              warehouseFieldErrors.name
                                ? 'border-(--status-risk-text) bg-(--status-risk-bg)'
                                : 'border-(--border-strong) bg-(--bg-card)'
                            }`}
                          />
                          {warehouseFieldErrors.name && (
                            <p
                              id="wh-name-error"
                              className="text-xs text-(--status-risk-text) font-medium"
                            >
                              {warehouseFieldErrors.name}
                            </p>
                          )}
                        </div>

                        {/* Warehouse Contact Phone */}
                        <div className="space-y-1">
                          <label
                            htmlFor="wh-phone"
                            className="block text-xs font-semibold text-(--text-primary)"
                          >
                            Số điện thoại{' '}
                            <span className="text-(--status-risk-text)" aria-hidden="true">
                              *
                            </span>
                          </label>
                          <input
                            id="wh-phone"
                            type="tel"
                            required
                            value={warehouseData.phone}
                            onChange={(e) => {
                              setWarehouseData((prev) => ({ ...prev, phone: e.target.value }));
                              if (warehouseFieldErrors.phone) {
                                setWarehouseFieldErrors((prev) => ({ ...prev, phone: '' }));
                              }
                            }}
                            aria-invalid={Boolean(warehouseFieldErrors.phone)}
                            aria-describedby={
                              warehouseFieldErrors.phone ? 'wh-phone-error' : undefined
                            }
                            placeholder="VD: 0901234567"
                            className={`w-full px-3 py-2 rounded-lg border text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--border-focus) ${
                              warehouseFieldErrors.phone
                                ? 'border-(--status-risk-text) bg-(--status-risk-bg)'
                                : 'border-(--border-strong) bg-(--bg-card)'
                            }`}
                          />
                          {warehouseFieldErrors.phone && (
                            <p
                              id="wh-phone-error"
                              className="text-xs text-(--status-risk-text) font-medium"
                            >
                              {warehouseFieldErrors.phone}
                            </p>
                          )}
                        </div>

                        {/* Warehouse Address */}
                        <div className="space-y-1 sm:col-span-2">
                          <label
                            htmlFor="wh-address"
                            className="block text-xs font-semibold text-(--text-primary)"
                          >
                            Địa chỉ kho{' '}
                            <span className="text-(--status-risk-text)" aria-hidden="true">
                              *
                            </span>
                          </label>
                          <input
                            id="wh-address"
                            type="text"
                            required
                            value={warehouseData.address}
                            onChange={(e) => {
                              setWarehouseData((prev) => ({ ...prev, address: e.target.value }));
                              if (warehouseFieldErrors.address) {
                                setWarehouseFieldErrors((prev) => ({ ...prev, address: '' }));
                              }
                            }}
                            aria-invalid={Boolean(warehouseFieldErrors.address)}
                            aria-describedby={
                              warehouseFieldErrors.address ? 'wh-address-error' : undefined
                            }
                            placeholder="VD: 128 Nguyễn Trãi, Phường 3, Quận 5"
                            className={`w-full px-3 py-2 rounded-lg border text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--border-focus) ${
                              warehouseFieldErrors.address
                                ? 'border-(--status-risk-text) bg-(--status-risk-bg)'
                                : 'border-(--border-strong) bg-(--bg-card)'
                            }`}
                          />
                          {warehouseFieldErrors.address && (
                            <p
                              id="wh-address-error"
                              className="text-xs text-(--status-risk-text) font-medium"
                            >
                              {warehouseFieldErrors.address}
                            </p>
                          )}
                        </div>

                        {(['city', 'district'] as const).map((field) => (
                          <div key={field} className="space-y-1">
                            <label
                              htmlFor={`wh-${field}`}
                              className="block text-xs font-semibold text-(--text-primary)"
                            >
                              {field === 'city' ? 'Tỉnh/thành phố' : 'Quận/huyện'}{' '}
                              <span className="text-(--status-risk-text)" aria-hidden="true">
                                *
                              </span>
                            </label>
                            <input
                              id={`wh-${field}`}
                              type="text"
                              required
                              value={warehouseData[field]}
                              onChange={(e) => {
                                setWarehouseData((prev) => ({ ...prev, [field]: e.target.value }));
                                if (warehouseFieldErrors[field]) {
                                  setWarehouseFieldErrors((prev) => ({ ...prev, [field]: '' }));
                                }
                              }}
                              aria-invalid={Boolean(warehouseFieldErrors[field])}
                              aria-describedby={
                                warehouseFieldErrors[field] ? `wh-${field}-error` : undefined
                              }
                              className={`w-full px-3 py-2 rounded-lg border text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--border-focus) ${
                                warehouseFieldErrors[field]
                                  ? 'border-(--status-risk-text) bg-(--status-risk-bg)'
                                  : 'border-(--border-strong) bg-(--bg-card)'
                              }`}
                            />
                            {warehouseFieldErrors[field] && (
                              <p
                                id={`wh-${field}-error`}
                                className="text-xs text-(--status-risk-text) font-medium"
                              >
                                {warehouseFieldErrors[field]}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            setWarehouseFormOpen(false);
                            warehouseToggleRef.current?.focus();
                          }}
                          className="px-3 py-2 text-xs font-semibold text-(--text-secondary) hover:bg-(--bg-hover) rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                        >
                          Đóng
                        </button>
                        <button
                          type="submit"
                          disabled={isSubmitting}
                          className="btn-primary text-xs px-4 py-2 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                        >
                          {isSubmitting ? 'Đang lưu...' : 'Lưu kho'}
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ol>
          {reasons.length > 0 && (
            <details className="border-t border-(--border-subtle) px-5 py-3 text-sm">
              <summary className="cursor-pointer font-medium">Xem điều kiện</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-(--text-secondary)">
                {reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
      {optionalSteps.length > 0 && (
        <details className="modern-card p-4 text-sm">
          <summary className="cursor-pointer font-medium">Thiết lập thêm</summary>
          {optionalSteps.map((step) => (
            <div
              key={step.id}
              data-testid={`step-card-${step.id}`}
              className="mt-3 flex items-center justify-between gap-3"
            >
              <Link
                className="underline"
                href={
                  step.id === OnboardingStepId.INVITE_USERS ? '/settings/users' : '/settings/shop'
                }
              >
                {step.id === OnboardingStepId.INVITE_USERS ? 'Mời thành viên' : 'Sửa mặc định'}
              </Link>
              {step.status === OnboardingStepStatus.SKIPPED
                ? 'Đã bỏ qua'
                : step.status === OnboardingStepStatus.COMPLETED
                  ? 'Hoàn tất'
                  : canEdit && (
                      <button
                        type="button"
                        data-testid={`skip-step-${step.id}`}
                        disabled={submittingStep !== null}
                        className="btn-secondary"
                        onClick={() => handleSkip(step.id)}
                      >
                        Bỏ qua bước
                      </button>
                    )}
            </div>
          ))}
        </details>
      )}

      {/* Reset Confirmation Modal */}
      {showResetConfirm && (
        <div
          className="fixed inset-0 z-50 bg-(--text-primary)/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-modal-title"
          aria-describedby="reset-modal-desc"
          onClick={(e) => {
            if (e.target === e.currentTarget && !actionLoading) {
              setShowResetConfirm(false);
            }
          }}
        >
          <div
            ref={resetDialogRef}
            className="bg-(--bg-card) rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4 border border-(--border-subtle)"
          >
            <div className="flex items-center gap-3 text-(--status-risk-text)">
              <div
                className="w-10 h-10 rounded-xl bg-(--status-risk-bg) flex items-center justify-center shrink-0"
                aria-hidden="true"
              >
                <TriangleAlert className="w-5 h-5" />
              </div>
              <h2 id="reset-modal-title" className="text-base font-bold text-(--text-primary)">
                Đặt lại tiến độ?
              </h2>
            </div>
            <p id="reset-modal-desc" className="text-xs text-(--text-secondary) leading-relaxed">
              Tiến độ về 0%. Hồ sơ shop và thành viên vẫn giữ nguyên.
            </p>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <button
                ref={resetCancelRef}
                type="button"
                onClick={() => setShowResetConfirm(false)}
                disabled={actionLoading}
                className="px-3.5 py-2 text-xs font-semibold text-(--text-secondary) hover:bg-(--bg-hover) rounded-lg transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={handleResetConfirm}
                disabled={actionLoading}
                className="btn-danger"
              >
                {actionLoading ? 'Đang xử lý...' : 'Đặt lại tiến độ'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
