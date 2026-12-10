'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useIsPlatformAdmin } from '@/components/shell/PermissionGate';
import { useAuth } from '@/context/AuthContext';
import { EmailUnusableNotice, ErrorPanel } from '@/components/notifications/StatePanels';
import {
  User as UserIcon,
  Phone,
  Mail,
  Shield,
  Globe,
  Clock,
  Warehouse,
  Bell,
  Save,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  RotateCcw,
  Lock,
} from 'lucide-react';

const VIETNAMESE_PHONE_REGEX = /^(0|\+84)[3|5|7|8|9][0-9]{8}$/;
const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/** Same rule as the API: +84… and 0… are one number. */
function normalizePhone(phone: string | null | undefined): string {
  const trimmed = (phone || '').trim();
  return trimmed.startsWith('+84') ? `0${trimmed.slice(3)}` : trimmed;
}

interface NotificationSubscriptionsState {
  delivery_fail: boolean;
  rate_discrepancy: boolean;
  cod_overdue: boolean;
  abnormal_return: boolean;
  security_alerts: boolean;
  create_unknown: boolean;
  claim_deadline_warning: boolean;
}

interface NotificationPreferencesState {
  channels: {
    email: boolean;
    in_app: boolean;
    push: boolean;
  };
  digest_window_minutes: number;
  subscriptions: NotificationSubscriptionsState;
}

interface ProfileFormState {
  full_name: string;
  phone: string;
  avatar_url: string;
  language: string;
  timezone: string;
  default_warehouse_id: string;
  notification_preferences: NotificationPreferencesState;
}

export function validateProfileForm(form: ProfileFormState): {
  isValid: boolean;
  errors: Record<string, string>;
} {
  const errors: Record<string, string> = {};

  if (!form.full_name || !form.full_name.trim()) {
    errors.full_name = 'Họ và tên không được để trống';
  } else if (form.full_name.trim().length > 255) {
    errors.full_name = 'Họ và tên tối đa 255 ký tự';
  }

  if (form.phone && form.phone.trim()) {
    if (!VIETNAMESE_PHONE_REGEX.test(form.phone.trim())) {
      errors.phone = 'Số điện thoại không đúng định dạng Việt Nam';
    }
  }

  if (form.avatar_url && form.avatar_url.trim().length > 512) {
    errors.avatar_url = 'Đường dẫn ảnh đại diện tối đa 512 ký tự';
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
  };
}

export interface ProfileWarehouse {
  id: string;
  name: string;
  code?: string | null;
  status?: string | null;
}

/**
 * Options for "Kho lấy hàng mặc định": the shop's active warehouses from GET /api/v1/warehouses
 * (the API scopes the list to the user). A stored default that is no longer listed stays selectable
 * so saving the form never clears it silently.
 */
export function defaultWarehouseOptions(
  warehouses: ProfileWarehouse[],
  selectedId: string
): { value: string; label: string }[] {
  const options = warehouses
    .filter((w) => !w.status || w.status === 'active')
    .map((w) => ({ value: w.id, label: w.code ? `${w.name} (${w.code})` : w.name }));
  if (selectedId && !options.some((o) => o.value === selectedId)) {
    options.push({ value: selectedId, label: 'Kho đã chọn trước đây (không còn hoạt động)' });
  }
  return options;
}

export const ProfileSettingsTab: React.FC<{
  initialProfile?: any;
  mockLoading?: boolean;
}> = ({ initialProfile, mockLoading = false }) => {
  const { user, token, isHydrating, getProfile, updateProfile } = useAuth();
  const platformAdmin = useIsPlatformAdmin();

  const [loading, setLoading] = useState(mockLoading || !initialProfile);
  const [submitting, setSubmitting] = useState(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // null while loading; the shop's real warehouses replace the old hard-coded sample options.
  const [warehouses, setWarehouses] = useState<ProfileWarehouse[] | null>(null);
  const [warehousesError, setWarehousesError] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  // security-1208 P1-2: a new phone needs the current password and an OTP sent to that number.
  const [serverPhone, setServerPhone] = useState<string>(initialProfile?.phone || '');
  const [phoneVerified, setPhoneVerified] = useState<boolean | undefined>(
    initialProfile?.phone_verified
  );
  const [currentPassword, setCurrentPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpMsg, setOtpMsg] = useState<{ ok: boolean; text: string } | null>(null);
  /** The form is shown only with data from the server, so saving never sends stale preferences. */
  const [profileReady, setProfileReady] = useState(Boolean(initialProfile));
  const [emailUsable, setEmailUsable] = useState<boolean | undefined>(initialProfile?.email_usable);
  const [serverEmail, setServerEmail] = useState<string>(initialProfile?.email || '');

  const [formData, setFormData] = useState<ProfileFormState>(() => {
    const u = initialProfile || user || {};
    const prefs = u.notification_preferences || {};
    return {
      full_name: u.full_name || '',
      phone: u.phone || '',
      avatar_url: u.avatar_url || '',
      language: u.language || 'vi',
      timezone: u.timezone || 'Asia/Ho_Chi_Minh',
      default_warehouse_id: u.default_warehouse_id || '',
      notification_preferences: {
        channels: {
          email: prefs.channels?.email ?? true,
          in_app: prefs.channels?.in_app ?? true,
          push: prefs.channels?.push ?? false,
        },
        digest_window_minutes: prefs.digest_window_minutes ?? 15,
        subscriptions: {
          delivery_fail: prefs.subscriptions?.delivery_fail ?? true,
          rate_discrepancy: prefs.subscriptions?.rate_discrepancy ?? true,
          cod_overdue: prefs.subscriptions?.cod_overdue ?? true,
          abnormal_return: prefs.subscriptions?.abnormal_return ?? true,
          security_alerts: true,
          create_unknown: true,
          claim_deadline_warning: true,
        },
      },
    };
  });

  const populateFromUser = useCallback((u: any) => {
    setProfileReady(true);
    setEmailUsable(u.email_usable);
    setServerEmail(u.email || '');
    setServerPhone(u.phone || '');
    setPhoneVerified(u.phone_verified);
    const prefs = u.notification_preferences || {};
    setFormData({
      full_name: u.full_name || '',
      phone: u.phone || '',
      avatar_url: u.avatar_url || '',
      language: u.language || 'vi',
      timezone: u.timezone || 'Asia/Ho_Chi_Minh',
      default_warehouse_id: u.default_warehouse_id || '',
      notification_preferences: {
        channels: {
          email: prefs.channels?.email ?? true,
          in_app: prefs.channels?.in_app ?? true,
          push: prefs.channels?.push ?? false,
        },
        digest_window_minutes: prefs.digest_window_minutes ?? 15,
        subscriptions: {
          delivery_fail: prefs.subscriptions?.delivery_fail ?? true,
          rate_discrepancy: prefs.subscriptions?.rate_discrepancy ?? true,
          cod_overdue: prefs.subscriptions?.cod_overdue ?? true,
          abnormal_return: prefs.subscriptions?.abnormal_return ?? true,
          security_alerts: true, // Always enforced
          create_unknown: true, // Always enforced
          claim_deadline_warning: true, // Always enforced
        },
      },
    });
  }, []);

  const loadData = useCallback(async () => {
    if (initialProfile) {
      populateFromUser(initialProfile);
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    setProfileReady(false);
    try {
      const res = await getProfile();
      if (res.success && res.data) {
        populateFromUser(res.data);
      } else {
        setErrorMsg(res.error || 'Không thể tải thông tin hồ sơ.');
      }
    } catch {
      setErrorMsg('Không thể kết nối đến máy chủ. Vui lòng thử lại.');
    } finally {
      setLoading(false);
    }
  }, [initialProfile, getProfile, populateFromUser]);

  useEffect(() => {
    if (!mockLoading) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- initial profile fetch
      void loadData();
    }
  }, [loadData, mockLoading]);

  const loadWarehouses = useCallback(async () => {
    setWarehousesError(false);
    try {
      const res = await fetch(`${API_BASE}/api/v1/warehouses?status=active`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const body = res.ok ? await res.json() : null;
      if (!body || !Array.isArray(body.data)) throw new Error('warehouses unavailable');
      setWarehouses(body.data as ProfileWarehouse[]);
    } catch {
      setWarehouses([]);
      setWarehousesError(true);
    }
  }, [token]);

  useEffect(() => {
    if (mockLoading || isHydrating || !token || platformAdmin) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- warehouse options fetch
    void loadWarehouses();
  }, [loadWarehouses, mockLoading, isHydrating, token, platformAdmin]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSuccessMsg(null);
    setErrorMsg(null);

    const validation = validateProfileForm(formData);
    const phoneChanged = normalizePhone(formData.phone) !== normalizePhone(serverPhone);
    if (validation.isValid && phoneChanged && !currentPassword) {
      setFieldErrors({ current_password: 'Nhập mật khẩu hiện tại để đổi số điện thoại' });
      passwordRef.current?.focus();
      return;
    }
    if (!validation.isValid) {
      setFieldErrors(validation.errors);
      // Event audit 08/12 (P2): move focus to the first invalid field.
      (validation.errors.full_name ? nameRef : phoneRef).current?.focus();
      return;
    }
    setFieldErrors({});

    setSubmitting(true);
    try {
      const payload: any = {
        full_name: formData.full_name.trim(),
        ...(phoneChanged
          ? { phone: formData.phone.trim() || null, current_password: currentPassword }
          : {}),
        avatar_url: formData.avatar_url.trim() || null,
        language: formData.language,
        timezone: formData.timezone,
        default_warehouse_id: formData.default_warehouse_id || null,
        // Push and the digest interval have no control here. Leaving them out keeps the values
        // stored on the server, even if they changed after this page loaded.
        notification_preferences: {
          channels: {
            email: formData.notification_preferences.channels.email,
            in_app: formData.notification_preferences.channels.in_app,
          },
          subscriptions: formData.notification_preferences.subscriptions,
        },
      };

      const res = await updateProfile(payload);
      if (res.success) {
        setCurrentPassword('');
        if (res.data) {
          setServerPhone(res.data.phone || '');
          setPhoneVerified(res.data.phone_verified);
        }
        if (phoneChanged && res.data?.phone) {
          setSuccessMsg(
            res.data.phone_verification_sent
              ? 'Đã lưu số điện thoại mới. Nhập mã OTP để xác minh.'
              : 'Đã lưu số điện thoại mới. Chưa gửi được mã OTP, hãy chọn Gửi lại mã.'
          );
        } else {
          setSuccessMsg('Đã cập nhật thông tin cá nhân thành công');
        }
      } else if (res.code === 'REAUTH_REQUIRED' || res.code === 'INVALID_CURRENT_PASSWORD') {
        setFieldErrors({ current_password: res.error || 'Mật khẩu hiện tại không đúng' });
        passwordRef.current?.focus();
      } else {
        setErrorMsg(res.error || 'Cập nhật thất bại. Vui lòng kiểm tra lại.');
      }
    } catch (err: any) {
      setErrorMsg('Đã xảy ra lỗi không xác định khi lưu thông tin.');
    } finally {
      setSubmitting(false);
    }
  };

  const callPhoneApi = async (path: string, body?: unknown) => {
    const res = await fetch(`${API_BASE}/api/v1/me/phone/${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body ?? {}),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  };

  const handleResendOtp = async () => {
    setOtpBusy(true);
    setOtpMsg(null);
    try {
      const { ok, data } = await callPhoneApi('verification');
      setOtpMsg(
        ok
          ? { ok: true, text: 'Đã gửi mã OTP tới số điện thoại của bạn.' }
          : { ok: false, text: data?.error?.message || 'Không gửi được mã. Vui lòng thử lại.' }
      );
    } catch {
      setOtpMsg({ ok: false, text: 'Không thể kết nối đến máy chủ. Vui lòng thử lại.' });
    } finally {
      setOtpBusy(false);
    }
  };

  const handleVerifyOtp = async () => {
    setOtpBusy(true);
    setOtpMsg(null);
    try {
      const { ok, data } = await callPhoneApi('verify', { otp: otp.trim() });
      if (ok) {
        setPhoneVerified(true);
        setOtp('');
        setOtpMsg({ ok: true, text: 'Đã xác minh số điện thoại.' });
      } else {
        setOtpMsg({ ok: false, text: data?.error?.message || 'Mã OTP không đúng.' });
      }
    } catch {
      setOtpMsg({ ok: false, text: 'Không thể kết nối đến máy chủ. Vui lòng thử lại.' });
    } finally {
      setOtpBusy(false);
    }
  };

  const phoneDirty = normalizePhone(formData.phone) !== normalizePhone(serverPhone);

  if (loading) {
    return (
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-8 space-y-6 animate-pulse">
        <div className="flex items-center gap-4">
          <div className="w-16 h-16 bg-slate-200 rounded-full" />
          <div className="space-y-2">
            <div className="h-5 w-48 bg-slate-200 rounded" />
            <div className="h-4 w-32 bg-slate-100 rounded" />
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4">
          <div className="h-10 bg-slate-100 rounded" />
          <div className="h-10 bg-slate-100 rounded" />
          <div className="h-10 bg-slate-100 rounded" />
          <div className="h-10 bg-slate-100 rounded" />
        </div>
      </div>
    );
  }

  if (!profileReady) {
    return (
      <div className="space-y-6">
        {successMsg && <p role="status">{successMsg}</p>}
        <ErrorPanel
          title="Không tải được hồ sơ"
          error={{
            message: errorMsg || 'Không thể tải thông tin hồ sơ.',
            correlationId: null,
          }}
          onRetry={loadData}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Notifications / Alerts */}
      {successMsg && (
        <div
          role="status"
          className="flex items-center gap-3 p-4 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg text-sm"
        >
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          <span className="font-medium">{successMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-sm"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={loadData}
            className="inline-flex items-center gap-1 text-xs font-semibold text-rose-700 underline hover:text-rose-900"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Thử lại</span>
          </button>
        </div>
      )}

      {emailUsable === false && <EmailUnusableNotice onProfile />}

      <form onSubmit={handleSubmit} className="space-y-8">
        {/* Section 1: Thông tin cơ bản */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="px-6 py-4 bg-slate-50/50 border-b border-slate-100 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <UserIcon className="w-5 h-5 text-indigo-600" />
              <h2 className="text-base font-semibold text-slate-800">
                Thông tin cá nhân & Liên hệ
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                <Shield className="w-3 h-3 mr-1" />
                {user?.role || 'THÀNH VIÊN'}
              </span>
            </div>
          </div>

          <div className="p-6 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Họ và tên */}
              <div>
                <label
                  htmlFor="profile-full-name"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Họ và tên <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    ref={nameRef}
                    id="profile-full-name"
                    type="text"
                    aria-invalid={fieldErrors.full_name ? true : undefined}
                    aria-describedby={fieldErrors.full_name ? 'profile-full-name-error' : undefined}
                    value={formData.full_name}
                    onChange={(e) => setFormData({ ...formData, full_name: e.target.value })}
                    placeholder="Nguyễn Văn A"
                    className={`w-full px-3.5 py-2 rounded-lg border text-sm transition focus:outline-none focus:ring-2 ${
                      fieldErrors.full_name
                        ? 'border-rose-300 focus:ring-rose-200 text-rose-900'
                        : 'border-slate-300 focus:border-indigo-500 focus:ring-indigo-100'
                    }`}
                  />
                </div>
                {fieldErrors.full_name && (
                  <p
                    id="profile-full-name-error"
                    role="alert"
                    className="mt-1 text-xs text-rose-600"
                  >
                    {fieldErrors.full_name}
                  </p>
                )}
              </div>

              {/* Số điện thoại */}
              <div>
                <label
                  htmlFor="profile-phone"
                  className="block text-sm font-medium text-slate-700 mb-1"
                >
                  Số điện thoại
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                    <Phone className="w-4 h-4" />
                  </div>
                  <input
                    ref={phoneRef}
                    id="profile-phone"
                    type="tel"
                    aria-invalid={fieldErrors.phone ? true : undefined}
                    aria-describedby={fieldErrors.phone ? 'profile-phone-error' : undefined}
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    placeholder="0901234567"
                    className={`w-full pl-9 pr-3.5 py-2 rounded-lg border text-sm transition focus:outline-none focus:ring-2 ${
                      fieldErrors.phone
                        ? 'border-rose-300 focus:ring-rose-200 text-rose-900'
                        : 'border-slate-300 focus:border-indigo-500 focus:ring-indigo-100'
                    }`}
                  />
                </div>
                {fieldErrors.phone && (
                  <p id="profile-phone-error" role="alert" className="mt-1 text-xs text-rose-600">
                    {fieldErrors.phone}
                  </p>
                )}
                {phoneDirty && (
                  <div className="mt-3">
                    <label
                      htmlFor="profile-current-password"
                      className="block text-sm font-medium text-slate-700 mb-1"
                    >
                      Mật khẩu hiện tại <span className="text-rose-500">*</span>
                    </label>
                    <input
                      ref={passwordRef}
                      id="profile-current-password"
                      type="password"
                      autoComplete="current-password"
                      aria-invalid={fieldErrors.current_password ? true : undefined}
                      aria-describedby={
                        fieldErrors.current_password
                          ? 'profile-current-password-error'
                          : 'profile-current-password-hint'
                      }
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      className={`w-full px-3.5 py-2 rounded-lg border text-sm transition focus:outline-none focus:ring-2 ${
                        fieldErrors.current_password
                          ? 'border-rose-300 focus:ring-rose-200 text-rose-900'
                          : 'border-slate-300 focus:border-indigo-500 focus:ring-indigo-100'
                      }`}
                    />
                    {fieldErrors.current_password ? (
                      <p
                        id="profile-current-password-error"
                        role="alert"
                        className="mt-1 text-xs text-rose-600"
                      >
                        {fieldErrors.current_password}
                      </p>
                    ) : (
                      <p id="profile-current-password-hint" className="mt-1 text-xs text-slate-500">
                        Đổi số điện thoại cần mật khẩu hiện tại. Số mới phải xác minh bằng OTP và
                        các thiết bị khác sẽ bị đăng xuất.
                      </p>
                    )}
                  </div>
                )}
                {!phoneDirty && serverPhone && phoneVerified === false && (
                  <div
                    role="group"
                    aria-labelledby="profile-phone-unverified"
                    className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
                  >
                    <p id="profile-phone-unverified" className="font-medium">
                      Số điện thoại chưa xác minh. Chưa thể dùng số này để đăng nhập bằng OTP hoặc
                      đặt lại mật khẩu.
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <label htmlFor="profile-phone-otp" className="sr-only">
                        Mã OTP
                      </label>
                      <input
                        id="profile-phone-otp"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        placeholder="Mã OTP"
                        value={otp}
                        onChange={(e) => setOtp(e.target.value)}
                        className="w-28 px-3 py-1.5 rounded-lg border border-slate-300 text-sm"
                      />
                      <button
                        type="button"
                        onClick={handleVerifyOtp}
                        disabled={otpBusy || otp.trim().length !== 6}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold disabled:opacity-50"
                      >
                        Xác minh
                      </button>
                      <button
                        type="button"
                        onClick={handleResendOtp}
                        disabled={otpBusy}
                        className="px-3 py-1.5 rounded-lg border border-amber-300 text-xs font-semibold disabled:opacity-50"
                      >
                        Gửi lại mã
                      </button>
                    </div>
                  </div>
                )}
                {otpMsg && (
                  <p
                    role={otpMsg.ok ? 'status' : 'alert'}
                    className={`mt-1 text-xs ${otpMsg.ok ? 'text-emerald-700' : 'text-rose-600'}`}
                  >
                    {otpMsg.text}
                  </p>
                )}
              </div>

              {/* Email (Read-only) */}
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Email đăng nhập
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                    <Mail className="w-4 h-4" />
                  </div>
                  <input
                    type="email"
                    disabled
                    value={serverEmail || 'Chưa có email'}
                    aria-label="Email đăng nhập"
                    className="w-full pl-9 pr-3.5 py-2 rounded-lg border border-slate-200 bg-slate-50 text-slate-500 text-sm cursor-not-allowed"
                  />
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  Email định danh được quản lý bởi Quản trị viên
                </p>
              </div>

              {/* Avatar URL */}
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Đường dẫn ảnh đại diện (Avatar URL)
                </label>
                <input
                  type="url"
                  value={formData.avatar_url}
                  onChange={(e) => setFormData({ ...formData, avatar_url: e.target.value })}
                  placeholder="https://example.com/avatar.jpg"
                  className="w-full px-3.5 py-2 rounded-lg border border-slate-300 text-sm focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Section 2: Khu vực & Mặc định vận hành */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="px-6 py-4 bg-slate-50/50 border-b border-slate-100 flex items-center gap-2">
            <Globe className="w-5 h-5 text-indigo-600" />
            <h2 className="text-base font-semibold text-slate-800">Khu vực & Mặc định vận hành</h2>
          </div>

          <div className="p-6 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {/* Ngôn ngữ */}
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Ngôn ngữ hiển thị
                </label>
                <select
                  value={formData.language}
                  onChange={(e) => setFormData({ ...formData, language: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
                >
                  <option value="vi">Tiếng Việt (Mặc định)</option>
                  <option value="en">English</option>
                </select>
              </div>

              {/* Múi giờ */}
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">
                  Múi giờ làm việc
                </label>
                <div className="relative">
                  <select
                    value={formData.timezone}
                    onChange={(e) => setFormData({ ...formData, timezone: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
                  >
                    <option value="Asia/Ho_Chi_Minh">Giờ Việt Nam (Asia/Ho_Chi_Minh, UTC+7)</option>
                    <option value="Asia/Bangkok">Bangkok (Asia/Bangkok, UTC+7)</option>
                    <option value="UTC">Giờ chuẩn quốc tế (UTC+0)</option>
                  </select>
                </div>
              </div>

              {/* Kho mặc định */}
              {!platformAdmin && (
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Kho lấy hàng mặc định
                  </label>
                  <div className="relative">
                    <select
                      value={formData.default_warehouse_id}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          default_warehouse_id: e.target.value,
                        })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 focus:outline-none"
                    >
                      <option value="">-- Mặc định theo cửa hàng --</option>
                      {defaultWarehouseOptions(warehouses ?? [], formData.default_warehouse_id).map(
                        (option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        )
                      )}
                    </select>
                  </div>
                  {warehouses === null ? (
                    <p
                      className="mt-1 text-xs text-slate-500"
                      data-testid="profile-warehouses-loading"
                    >
                      Đang tải danh sách kho…
                    </p>
                  ) : warehousesError ? (
                    <p className="mt-1 text-xs text-amber-700" role="alert">
                      Không tải được danh sách kho.{' '}
                      <button
                        type="button"
                        className="underline"
                        onClick={() => {
                          setWarehouses(null);
                          void loadWarehouses();
                        }}
                      >
                        Thử lại
                      </button>
                    </p>
                  ) : warehouses.length === 0 ? (
                    <p
                      className="mt-1 text-xs text-slate-500"
                      data-testid="profile-warehouses-empty"
                    >
                      Cửa hàng chưa có kho đang hoạt động.{' '}
                      <Link href="/settings/warehouses" className="underline">
                        Thêm kho
                      </Link>
                    </p>
                  ) : (
                    <p className="mt-1 text-xs text-slate-400">
                      Tự động điền kho xuất hàng khi bạn tạo đơn mới
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Section 3: Tùy chọn thông báo (BR-PRO-03) */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="px-6 py-4 bg-slate-50/50 border-b border-slate-100 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Bell className="w-5 h-5 text-indigo-600" />
              <h2 className="text-base font-semibold text-slate-800">
                Tùy chọn thông báo & Cảnh báo vận hành
              </h2>
            </div>
          </div>

          <div className="p-6 space-y-6">
            {/* Channels. The stored digest interval has no control until delivery uses it. */}
            <div className="p-4 bg-slate-50 rounded-lg border border-slate-200 space-y-4">
              <h3 className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                Kênh nhận thông báo
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <label className="flex items-center gap-2.5 text-sm font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formData.notification_preferences.channels.in_app}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        notification_preferences: {
                          ...formData.notification_preferences,
                          channels: {
                            ...formData.notification_preferences.channels,
                            in_app: e.target.checked,
                          },
                        },
                      })
                    }
                    className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 border-slate-300"
                  />
                  <span>Thông báo trong ứng dụng (In-app)</span>
                </label>

                <label className="flex items-center gap-2.5 text-sm font-medium text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formData.notification_preferences.channels.email}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        notification_preferences: {
                          ...formData.notification_preferences,
                          channels: {
                            ...formData.notification_preferences.channels,
                            email: e.target.checked,
                          },
                        },
                      })
                    }
                    className="w-4 h-4 rounded text-indigo-600 focus:ring-indigo-500 border-slate-300"
                  />
                  <span>Email tóm tắt</span>
                </label>
              </div>
            </div>

            {/* Subscriptions Table */}
            <div className="space-y-3">
              <h3 className="text-xs font-bold text-slate-600 uppercase tracking-wider">
                Sự kiện đăng ký nhận tin
              </h3>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                {/* Non-critical subscriptions */}
                <div className="p-3.5 flex items-center justify-between hover:bg-slate-50 transition">
                  <div>
                    <p className="text-sm font-medium text-slate-800">
                      Giao hàng thất bại (Delivery Fail)
                    </p>
                    <p className="text-xs text-slate-500">
                      Cảnh báo sự cố đơn hàng giao không thành công cần cứu đơn
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={formData.notification_preferences.subscriptions.delivery_fail}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        notification_preferences: {
                          ...formData.notification_preferences,
                          subscriptions: {
                            ...formData.notification_preferences.subscriptions,
                            delivery_fail: e.target.checked,
                          },
                        },
                      })
                    }
                    className="w-4 h-4 text-indigo-600 rounded"
                  />
                </div>

                <div className="p-3.5 flex items-center justify-between hover:bg-slate-50 transition">
                  <div>
                    <p className="text-sm font-medium text-slate-800">
                      Phát hiện lệch cước vận chuyển
                    </p>
                    <p className="text-xs text-slate-500">
                      Cảnh báo sai lệch cước thực tế từ hãng so với bảng giá hợp đồng
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={formData.notification_preferences.subscriptions.rate_discrepancy}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        notification_preferences: {
                          ...formData.notification_preferences,
                          subscriptions: {
                            ...formData.notification_preferences.subscriptions,
                            rate_discrepancy: e.target.checked,
                          },
                        },
                      })
                    }
                    className="w-4 h-4 text-indigo-600 rounded"
                  />
                </div>

                <div className="p-3.5 flex items-center justify-between hover:bg-slate-50 transition">
                  <div>
                    <p className="text-sm font-medium text-slate-800">
                      COD quá hạn đối soát theo SLA
                    </p>
                    <p className="text-xs text-slate-500">
                      Đơn hàng đã giao thành công nhưng chưa nhận được đối soát thanh toán
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={formData.notification_preferences.subscriptions.cod_overdue}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        notification_preferences: {
                          ...formData.notification_preferences,
                          subscriptions: {
                            ...formData.notification_preferences.subscriptions,
                            cod_overdue: e.target.checked,
                          },
                        },
                      })
                    }
                    className="w-4 h-4 text-indigo-600 rounded"
                  />
                </div>

                <div className="p-3.5 flex items-center justify-between hover:bg-slate-50 transition">
                  <div>
                    <p className="text-sm font-medium text-slate-800">
                      Hàng hoàn về kho bất thường
                    </p>
                    <p className="text-xs text-slate-500">
                      Hàng hư hỏng, thiếu phụ kiện hoặc mất dấu vết khi hoàn
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={formData.notification_preferences.subscriptions.abnormal_return}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        notification_preferences: {
                          ...formData.notification_preferences,
                          subscriptions: {
                            ...formData.notification_preferences.subscriptions,
                            abnormal_return: e.target.checked,
                          },
                        },
                      })
                    }
                    className="w-4 h-4 text-indigo-600 rounded"
                  />
                </div>

                {/* Critical locked subscriptions per BR-PRO-03 */}
                <div className="p-3.5 flex items-center justify-between bg-amber-50/30">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-sm font-medium text-slate-800">
                        Cảnh báo bảo mật & tài khoản (Security alerts)
                      </p>
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800">
                        <Lock className="w-2.5 h-2.5 mr-0.5" />
                        Bắt buộc
                      </span>
                    </div>
                    <p className="text-xs text-slate-500">
                      Thay đổi mật khẩu, thiết bị đăng nhập lạ, đặt lại xác thực hai yếu tố
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    disabled
                    checked={true}
                    className="w-4 h-4 text-indigo-600 rounded opacity-60 cursor-not-allowed"
                  />
                </div>

                <div className="p-3.5 flex items-center justify-between bg-amber-50/30">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-sm font-medium text-slate-800">
                        Sự cố tạo đơn chưa rõ kết quả hãng (Unknown create outcome)
                      </p>
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800">
                        <Lock className="w-2.5 h-2.5 mr-0.5" />
                        Bắt buộc
                      </span>
                    </div>
                    <p className="text-xs text-slate-500">
                      Lệnh tạo đơn bị timeout cần đối soát từ xa để tránh tạo trùng vận đơn
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    disabled
                    checked={true}
                    className="w-4 h-4 text-indigo-600 rounded opacity-60 cursor-not-allowed"
                  />
                </div>

                <div className="p-3.5 flex items-center justify-between bg-amber-50/30">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-sm font-medium text-slate-800">
                        Hạn chót khiếu nại sắp tới hạn (Claim deadline approaching)
                      </p>
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800">
                        <Lock className="w-2.5 h-2.5 mr-0.5" />
                        Bắt buộc
                      </span>
                    </div>
                    <p className="text-xs text-slate-500">
                      Nhắc nhở nộp chứng từ trước khi hãng vận chuyển đóng quyền khiếu nại
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    disabled
                    checked={true}
                    className="w-4 h-4 text-indigo-600 rounded opacity-60 cursor-not-allowed"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Submit Actions */}
        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm transition disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Đang lưu...</span>
              </>
            ) : (
              <>
                <Save className="w-4 h-4" />
                <span>Lưu thay đổi</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
};
