'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  Clock,
  Lock,
  ExternalLink,
  RefreshCw,
  RotateCcw,
  CircleAlert,
  TriangleAlert,
  Store,
  Warehouse as WarehouseIcon,
  Users,
  Truck,
  Sliders,
  PackageCheck,
  ChevronDown,
  ChevronUp,
  X,
  ShieldAlert,
} from 'lucide-react';
import {
  OnboardingStepId,
  OnboardingStepStatus,
  OnboardingOverallStatus,
  type OnboardingStateResponseDto,
  type OnboardingStepDto,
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
 * Steps the server only completes from live evidence: a bare "Hoàn thành" is refused (400) until
 * a warehouse exists or a carrier account passed its connection test, so the button stays
 * disabled with this reason. The inline warehouse form still submits its data.
 */
const EVIDENCE_REASON: Partial<Record<OnboardingStepId, string>> = {
  [OnboardingStepId.WAREHOUSE]:
    'Cần tạo kho hàng trước (dùng "Nhập kho nhanh" hoặc trang kho hàng).',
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

  // Map step IDs to navigation links & icons
  const getStepMetadata = (stepId: OnboardingStepId) => {
    switch (stepId) {
      case OnboardingStepId.SHOP_PROFILE:
        return {
          icon: Store,
          linkText: 'Cài đặt hồ sơ cửa hàng',
          href: '/settings/shop',
        };
      case OnboardingStepId.WAREHOUSE:
        return {
          icon: WarehouseIcon,
          linkText: 'Quản lý chi nhánh & kho vận',
          href: '/settings/shop',
        };
      case OnboardingStepId.INVITE_USERS:
        return {
          icon: Users,
          linkText: 'Quản lý thành viên & phân quyền',
          href: '/settings/users',
        };
      case OnboardingStepId.CARRIER_ACCOUNT:
        return {
          icon: Truck,
          linkText: 'Kết nối hãng vận chuyển',
          href: '/paseo',
        };
      case OnboardingStepId.OPERATING_DEFAULTS:
        return {
          icon: Sliders,
          linkText: 'Cấu hình vận hành & cước phí',
          href: '/settings/shop',
        };
      case OnboardingStepId.TEST_ORDER:
        return {
          icon: PackageCheck,
          linkText: 'Tạo đơn thử nghiệm',
          href: '/',
        };
      default:
        return {
          icon: Store,
          linkText: 'Đi đến cài đặt',
          href: '/settings/shop',
        };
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
        setSuccessMessage(`Đã đánh dấu hoàn thành bước "${stepTitle}".`);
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
          `Đã bỏ qua bước "${stepTitle}". Bạn có thể thiết lập lại bất cứ lúc nào.`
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
        setSuccessMessage('Đã khởi tạo lại tiến trình thiết lập ban đầu thành công!');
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
        setSuccessMessage('Đã đóng hướng dẫn thiết lập ban đầu!');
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
        <div className="flex items-center justify-between animate-pulse">
          <div className="space-y-2">
            <div className="h-6 w-64 bg-slate-200 rounded-md" />
            <div className="h-4 w-96 bg-slate-100 rounded-md" />
          </div>
          <div className="h-10 w-24 bg-slate-200 rounded-lg" />
        </div>
        <div className="h-4 w-full bg-slate-100 rounded-full animate-pulse" />
        <div className="grid gap-4 mt-6">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div
              key={i}
              className="p-5 border border-slate-200 rounded-xl bg-slate-50/50 animate-pulse flex items-center justify-between"
            >
              <div className="flex items-center gap-4">
                <div className="w-10 h-10 rounded-xl bg-slate-200" />
                <div className="space-y-2">
                  <div className="h-4 w-48 bg-slate-200 rounded" />
                  <div className="h-3 w-72 bg-slate-100 rounded" />
                </div>
              </div>
              <div className="h-8 w-28 bg-slate-200 rounded-lg" />
            </div>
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
        <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-50 text-amber-700 flex items-center justify-center">
          <Store className="w-7 h-7" aria-hidden="true" />
        </div>
        <h1 className="text-lg font-bold text-slate-900">Chưa khởi tạo quy trình thiết lập</h1>
        <p className="text-sm text-slate-600 max-w-md mx-auto">
          Cửa hàng của bạn chưa có thông tin quy trình thiết lập ban đầu. Nhấn nút bên dưới để bắt
          đầu tải dữ liệu hoặc cấu hình cửa hàng.
        </p>
        <div className="pt-2">
          <button
            type="button"
            onClick={handleRefresh}
            className="btn-primary text-xs px-5 py-2.5 rounded-lg inline-flex items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
            aria-label="Khởi tạo thiết lập ban đầu"
          >
            <RefreshCw className="w-4 h-4 mr-1.5" aria-hidden="true" />
            <span>Khởi tạo thiết lập ban đầu</span>
          </button>
        </div>
      </div>
    );
  }

  const steps = state?.steps || [];
  const progressPercentage = state?.progress_percentage ?? 0;
  const isCompletedOverall = state?.status === OnboardingOverallStatus.COMPLETED;
  const isDismissed = state?.status === OnboardingOverallStatus.DISMISSED;

  return (
    <div className="w-full max-w-5xl mx-auto space-y-6" data-testid="onboarding-container">
      {/* View-Only / Forbidden Banner when user lacks iam:shop_config */}
      {!canEdit && (
        <div
          role="alert"
          aria-live="polite"
          data-testid="onboarding-forbidden-banner"
          className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 flex items-start gap-3 shadow-xs"
        >
          <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="text-xs space-y-1">
            <div className="font-bold">Chế độ chỉ xem</div>
            <div>
              Tài khoản của bạn không có quyền cập nhật cấu hình cửa hàng (yêu cầu quyền{' '}
              <code className="px-1.5 py-0.5 bg-amber-100 rounded text-amber-900 font-mono font-bold">
                iam:shop_config
              </code>
              ). Bạn có thể xem tiến độ và liên kết hướng dẫn nhưng không thể hoàn thành hoặc bỏ qua
              các bước.
            </div>
          </div>
        </div>
      )}

      {/* Error Alert Banner with Recovery */}
      {errorMessage && (
        <div
          role="alert"
          aria-live="assertive"
          data-testid="onboarding-error-banner"
          className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-950 flex flex-col sm:flex-row sm:items-start justify-between gap-3 shadow-xs"
        >
          <div className="flex items-start gap-3">
            <CircleAlert className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="text-xs space-y-1">
              <div className="font-bold">Không thể hoàn tất thao tác</div>
              <div>{errorMessage}</div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 self-start">
            <button
              type="button"
              onClick={handleRefresh}
              className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-rose-100 hover:bg-rose-200 text-rose-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus) transition"
              aria-label="Thử lại tải dữ liệu"
            >
              Thử lại
            </button>
            <button
              type="button"
              onClick={dismissErrorMessage}
              className="p-1.5 rounded-lg text-rose-700 hover:text-rose-950 hover:bg-rose-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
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
          className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 flex items-start justify-between gap-3 shadow-xs"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="text-xs space-y-1">
              <div className="font-bold">Đã cập nhật tiến độ thiết lập cửa hàng</div>
              <div>{successMessage}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage(null)}
            className="p-1.5 rounded-lg text-emerald-700 hover:text-emerald-950 hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus) shrink-0"
            aria-label="Đóng thông báo thành công"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Overall Completed Celebration Banner */}
      {isCompletedOverall && !isDismissed && (
        <div
          className="p-5 sm:p-6 rounded-2xl bg-emerald-800 text-white shadow-lg space-y-4"
          data-testid="onboarding-completed-banner"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start sm:items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-950/30 flex items-center justify-center font-bold text-lg shrink-0">
                <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-base font-bold">Chúc mừng! Cửa hàng đã sẵn sàng vận hành</h2>
                <p className="text-xs text-emerald-50 mt-0.5">
                  Tất cả các bước thiết lập bắt buộc đã hoàn tất. Bạn có thể bắt đầu tạo đơn hàng
                  hoặc đóng hướng dẫn này.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Link
                href="/"
                className="px-3.5 py-2 bg-white text-emerald-900 hover:bg-slate-100 rounded-lg text-xs font-bold transition shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                Tạo đơn ngay
              </Link>
              {canEdit && (
                <button
                  type="button"
                  onClick={handleDismiss}
                  disabled={actionLoading}
                  className="px-3.5 py-2 bg-emerald-950/40 hover:bg-emerald-950/60 border border-white/30 text-white rounded-lg text-xs font-bold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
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
      <div className="modern-card rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-[#c23807] uppercase tracking-wider">
                Hướng dẫn bắt đầu
              </span>
              <span className="text-slate-400" aria-hidden="true">
                •
              </span>
              <h1 className="text-lg font-bold text-slate-900">Thiết lập ban đầu</h1>
            </div>
            <p className="text-xs text-slate-600">
              Hoàn thành các bước chuẩn bị bên dưới để kích hoạt đầy đủ khả năng so sánh cước và tạo
              vận đơn tự động.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={loading}
              className="btn-secondary text-xs px-3 py-2 rounded-lg inline-flex items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
              aria-label="Làm mới tiến trình thiết lập"
              title="Cập nhật lại trạng thái thực tế từ hệ thống"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 mr-1.5 ${loading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Làm mới</span>
            </button>
            {canEdit && (
              <button
                ref={resetTriggerRef}
                type="button"
                onClick={() => setShowResetConfirm(true)}
                className="px-3 py-2 text-xs font-semibold text-slate-700 hover:text-rose-700 border border-slate-300 hover:border-rose-300 rounded-lg transition inline-flex items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                aria-label="Khởi tạo lại toàn bộ quy trình"
              >
                <RotateCcw className="w-3.5 h-3.5 mr-1.5" aria-hidden="true" />
                <span>Khởi tạo lại</span>
              </button>
            )}
          </div>
        </div>

        {/* Progress Bar & Summary */}
        <div className="space-y-2 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
            <div className="flex items-center gap-2">
              <span className="text-slate-700">Tiến độ hoàn thành:</span>
              <span className="font-bold text-[#c23807] tabular-nums">{progressPercentage}%</span>
            </div>
            <div className="text-slate-600 tabular-nums">
              Đã hoàn thành {state?.completed_count || 0} / {steps.length} bước (
              {state?.completed_required_steps || 0} / {state?.total_required_steps || 0} bắt buộc)
            </div>
          </div>
          <div
            className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden"
            role="progressbar"
            aria-valuenow={progressPercentage}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Tiến độ thiết lập ban đầu"
          >
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                progressPercentage === 100
                  ? 'bg-emerald-600'
                  : progressPercentage > 50
                    ? 'bg-[#c23807]'
                    : 'bg-amber-600'
              }`}
              style={{ width: `${progressPercentage}%` }}
            />
          </div>
        </div>
      </div>

      {/* Step Cards List */}
      <div className="space-y-4" data-testid="onboarding-steps-list">
        {steps.map((step: OnboardingStepDto) => {
          const meta = getStepMetadata(step.id);
          const IconComp = meta.icon;
          const isCurrent = step.status === OnboardingStepStatus.IN_PROGRESS;
          const isCompleted = step.status === OnboardingStepStatus.COMPLETED;
          const isSkipped = step.status === OnboardingStepStatus.SKIPPED;
          const isBlocked = step.status === OnboardingStepStatus.BLOCKED;
          const isSubmitting = submittingStep === step.id;
          const isTestOrderStep = step.id === OnboardingStepId.TEST_ORDER;
          const evidenceReason = isCompleted ? undefined : EVIDENCE_REASON[step.id];
          const completeDisabled = isBlocked || isSubmitting || evidenceReason !== undefined;

          return (
            <div
              key={step.id}
              data-testid={`step-card-${step.id}`}
              className={`modern-card rounded-2xl p-5 transition border ${
                isCurrent
                  ? 'border-[#c23807]/30 ring-2 ring-[#c23807]/10 bg-white'
                  : isCompleted
                    ? 'border-emerald-200 bg-emerald-50/20'
                    : isBlocked
                      ? 'border-amber-200 bg-amber-50/10'
                      : 'border-slate-200 bg-white'
              }`}
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                {/* Step Info & Header */}
                <div className="flex items-start gap-3.5 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                      isCompleted
                        ? 'bg-emerald-100 text-emerald-800'
                        : isCurrent
                          ? 'bg-[#FFF5F0] text-[#c23807] font-bold'
                          : isBlocked
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-slate-100 text-slate-600'
                    }`}
                    aria-hidden="true"
                  >
                    {isCompleted ? (
                      <CheckCircle2 className="w-5 h-5" />
                    ) : isBlocked ? (
                      <Lock className="w-4 h-4" />
                    ) : (
                      <IconComp className="w-4 h-4" />
                    )}
                  </div>

                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-slate-600 tabular-nums">
                        Bước {step.order}:
                      </span>
                      <h2 className="text-sm font-bold text-slate-900">{step.title}</h2>

                      {/* Required / Optional Badge */}
                      <span
                        className={`text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                          step.required
                            ? 'bg-rose-50 text-rose-800 border border-rose-200'
                            : 'bg-slate-100 text-slate-700 border border-slate-200'
                        }`}
                      >
                        {step.required ? 'Bắt buộc' : 'Tùy chọn'}
                      </span>

                      {/* Status Badge */}
                      {isCompleted && (
                        <span className="badge-ok text-xs font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                          <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                          <span>Đã hoàn thành</span>
                        </span>
                      )}
                      {isCurrent && (
                        <span className="badge-info text-xs font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1 bg-sky-50 text-sky-800 border border-sky-200">
                          <Clock className="w-3 h-3" aria-hidden="true" />
                          <span>Đang thực hiện</span>
                        </span>
                      )}
                      {isSkipped && (
                        <span className="text-xs font-semibold text-slate-700 bg-slate-100 px-2 py-0.5 rounded-full border border-slate-200">
                          Đã bỏ qua
                        </span>
                      )}
                      {isBlocked && (
                        <span className="badge-warn text-xs font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                          <TriangleAlert className="w-3 h-3" aria-hidden="true" />
                          <span>
                            {isTestOrderStep ? 'Chờ hệ thống xác nhận' : 'Bị khóa (thiếu tiền đề)'}
                          </span>
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">{step.description}</p>
                    {isTestOrderStep && !isCompleted && (
                      <p
                        className="text-xs text-slate-700 pt-1"
                        data-testid="test-order-evidence-note"
                      >
                        Cần kiểm tra vùng phục vụ, nhận báo giá và có đơn thử được hệ thống phê
                        duyệt.
                      </p>
                    )}
                  </div>
                </div>

                {/* Step Actions */}
                <div className="flex flex-wrap items-center gap-2 self-start sm:self-center shrink-0">
                  {/* Link to related settings */}
                  {!isTestOrderStep && (
                    <Link
                      href={meta.href}
                      className="btn-secondary text-xs px-3 py-2 rounded-lg inline-flex items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                      aria-label={`Đi đến ${meta.linkText}`}
                    >
                      <span>{meta.linkText}</span>
                      <ExternalLink className="w-3 h-3 text-slate-600" aria-hidden="true" />
                    </Link>
                  )}

                  {/* Warehouse specific toggle */}
                  {step.id === OnboardingStepId.WAREHOUSE && !isCompleted && canEdit && (
                    <button
                      ref={warehouseToggleRef}
                      type="button"
                      onClick={() => setWarehouseFormOpen(!warehouseFormOpen)}
                      className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-800 transition inline-flex items-center gap-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                      aria-expanded={warehouseFormOpen}
                      aria-controls="inline-warehouse-form"
                      data-testid="toggle-warehouse-form"
                    >
                      {warehouseFormOpen ? (
                        <>
                          <span>Thu gọn</span>
                          <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                        </>
                      ) : (
                        <>
                          <span>Nhập kho nhanh</span>
                          <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                        </>
                      )}
                    </button>
                  )}

                  {/* Mark complete button (never emulate manual TEST_ORDER completion) */}
                  {!isCompleted && !isTestOrderStep && canEdit && (
                    <button
                      type="button"
                      disabled={completeDisabled}
                      onClick={() => handleComplete(step.id)}
                      data-testid={`complete-step-${step.id}`}
                      className={`btn-primary text-xs px-3 py-2 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus) ${
                        completeDisabled && !isSubmitting ? 'opacity-50 cursor-not-allowed' : ''
                      }`}
                      aria-label={`Đánh dấu hoàn thành bước ${step.title}`}
                      aria-describedby={
                        evidenceReason && !isBlocked ? `complete-reason-${step.id}` : undefined
                      }
                    >
                      {isSubmitting ? (
                        <>
                          <RefreshCw
                            className="w-3 h-3 animate-spin mr-1 inline"
                            aria-hidden="true"
                          />
                          <span>Đang lưu...</span>
                        </>
                      ) : (
                        <span>Hoàn thành</span>
                      )}
                    </button>
                  )}

                  {/* Skip button for optional steps */}
                  {!step.required && !isCompleted && !isSkipped && canEdit && (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => handleSkip(step.id)}
                      data-testid={`skip-step-${step.id}`}
                      className="px-3 py-2 text-xs font-semibold text-slate-700 hover:text-slate-950 hover:bg-slate-100 rounded-lg transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                      aria-label={`Bỏ qua bước ${step.title}`}
                    >
                      Bỏ qua
                    </button>
                  )}
                </div>
              </div>

              {evidenceReason && !isBlocked && canEdit && (
                <p
                  id={`complete-reason-${step.id}`}
                  className="mt-3 text-xs text-slate-700 flex items-center gap-1.5"
                  data-testid={`complete-reason-${step.id}`}
                >
                  <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{evidenceReason}</span>
                </p>
              )}

              {/* Blocking Dependencies Alert */}
              {isBlocked && step.blocking_reasons && step.blocking_reasons.length > 0 && (
                <div
                  role="alert"
                  className="mt-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-950 text-xs space-y-1"
                  data-testid={`blocking-alert-${step.id}`}
                >
                  <div className="font-bold flex items-center gap-1.5 text-amber-900">
                    <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Điều kiện tiên quyết chưa đáp ứng:</span>
                  </div>
                  <ul className="list-disc list-inside space-y-0.5 text-amber-900 pl-1">
                    {step.blocking_reasons.map((reason, rIdx) => (
                      <li key={rIdx}>{reason}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Inline Warehouse Form */}
              {step.id === OnboardingStepId.WAREHOUSE && warehouseFormOpen && !isCompleted && (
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
                  className="mt-4 p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-4"
                  data-testid="inline-warehouse-form"
                >
                  <div className="font-bold text-xs text-slate-900 pb-1 border-b border-slate-200">
                    Thêm nhanh kho hàng đầu tiên
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Warehouse Name */}
                    <div className="space-y-1">
                      <label
                        htmlFor="wh-name"
                        className="block text-xs font-semibold text-slate-800"
                      >
                        Tên kho hàng{' '}
                        <span className="text-rose-700" aria-hidden="true">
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
                        aria-describedby={warehouseFieldErrors.name ? 'wh-name-error' : undefined}
                        placeholder="VD: Kho Tân Bình (Trụ sở)"
                        className={`w-full px-3 py-2 rounded-lg border text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--border-focus) ${
                          warehouseFieldErrors.name
                            ? 'border-rose-500 bg-rose-50/50'
                            : 'border-slate-300 bg-white'
                        }`}
                      />
                      {warehouseFieldErrors.name && (
                        <p id="wh-name-error" className="text-xs text-rose-700 font-medium">
                          {warehouseFieldErrors.name}
                        </p>
                      )}
                    </div>

                    {/* Warehouse Contact Phone */}
                    <div className="space-y-1">
                      <label
                        htmlFor="wh-phone"
                        className="block text-xs font-semibold text-slate-800"
                      >
                        Số điện thoại liên hệ{' '}
                        <span className="text-rose-700" aria-hidden="true">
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
                        aria-describedby={warehouseFieldErrors.phone ? 'wh-phone-error' : undefined}
                        placeholder="VD: 0901234567"
                        className={`w-full px-3 py-2 rounded-lg border text-xs focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--border-focus) ${
                          warehouseFieldErrors.phone
                            ? 'border-rose-500 bg-rose-50/50'
                            : 'border-slate-300 bg-white'
                        }`}
                      />
                      {warehouseFieldErrors.phone && (
                        <p id="wh-phone-error" className="text-xs text-rose-700 font-medium">
                          {warehouseFieldErrors.phone}
                        </p>
                      )}
                    </div>

                    {/* Warehouse Address */}
                    <div className="space-y-1 sm:col-span-2">
                      <label
                        htmlFor="wh-address"
                        className="block text-xs font-semibold text-slate-800"
                      >
                        Địa chỉ chi tiết kho (Lấy hàng & Trả hàng){' '}
                        <span className="text-rose-700" aria-hidden="true">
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
                            ? 'border-rose-500 bg-rose-50/50'
                            : 'border-slate-300 bg-white'
                        }`}
                      />
                      {warehouseFieldErrors.address && (
                        <p id="wh-address-error" className="text-xs text-rose-700 font-medium">
                          {warehouseFieldErrors.address}
                        </p>
                      )}
                    </div>

                    {(['city', 'district'] as const).map((field) => (
                      <div key={field} className="space-y-1">
                        <label
                          htmlFor={`wh-${field}`}
                          className="block text-xs font-semibold text-slate-800"
                        >
                          {field === 'city' ? 'Tỉnh/thành phố' : 'Quận/huyện'}{' '}
                          <span className="text-rose-700" aria-hidden="true">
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
                              ? 'border-rose-500 bg-rose-50/50'
                              : 'border-slate-300 bg-white'
                          }`}
                        />
                        {warehouseFieldErrors[field] && (
                          <p id={`wh-${field}-error`} className="text-xs text-rose-700 font-medium">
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
                      className="px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                    >
                      Đóng
                    </button>
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="btn-primary text-xs px-4 py-2 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                    >
                      {isSubmitting ? 'Đang lưu...' : 'Lưu kho & hoàn thành bước'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          );
        })}
      </div>

      {/* Reset Confirmation Modal */}
      {showResetConfirm && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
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
            className="bg-white rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4 border border-slate-200"
          >
            <div className="flex items-center gap-3 text-rose-700">
              <div
                className="w-10 h-10 rounded-xl bg-rose-50 flex items-center justify-center shrink-0"
                aria-hidden="true"
              >
                <TriangleAlert className="w-5 h-5" />
              </div>
              <h2 id="reset-modal-title" className="text-base font-bold text-slate-900">
                Khởi tạo lại quy trình thiết lập?
              </h2>
            </div>
            <p id="reset-modal-desc" className="text-xs text-slate-700 leading-relaxed">
              Thao tác này sẽ đặt lại tiến trình các bước thiết lập ban đầu về 0% và ghi nhận nhật
              ký kiểm toán. Dữ liệu hồ sơ cửa hàng và người dùng đã lưu sẽ không bị xóa.
            </p>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <button
                ref={resetCancelRef}
                type="button"
                onClick={() => setShowResetConfirm(false)}
                disabled={actionLoading}
                className="px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 rounded-lg transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={handleResetConfirm}
                disabled={actionLoading}
                className="px-4 py-2 text-xs font-bold text-white bg-rose-700 hover:bg-rose-800 rounded-lg transition shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
              >
                {actionLoading ? 'Đang xử lý...' : 'Xác nhận đặt lại'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
