'use client';

import React, { useRef, useState } from 'react';
import Link from 'next/link';
import { motion, useReducedMotion } from 'framer-motion';
import { useAuth } from '@/context/AuthContext';
import { storedToken } from '@/features/admin-jobs/outbox-api';
import { useStoredToken } from '@/features/admin-jobs/useOutboxEvents';
import type { User } from '@/types/domain';
import {
  Store,
  ArrowLeft,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Key,
  RefreshCw,
} from 'lucide-react';
import { CreatedShopSuccessData, validateShopForm } from '../page';

const unknownCreateOutcome =
  'Chưa xác nhận được kết quả khởi tạo. Kiểm tra danh sách cửa hàng trước khi thử lại.';

export interface AdminNewShopViewProps {
  isAuthenticated: boolean;
  user: any;
  isPlatformAdmin: boolean;
  merchantName: string;
  setMerchantName?: (v: string) => void;
  fullName: string;
  setFullName?: (v: string) => void;
  email: string;
  setEmail?: (v: string) => void;
  phone: string;
  setPhone?: (v: string) => void;
  password: string;
  setPassword?: (v: string) => void;
  isSubmitting: boolean;
  formErrors: Record<string, string>;
  createError: { message: string; canRetry?: boolean } | null;
  createdSuccess: CreatedShopSuccessData | null;
  onSubmit?: (e: React.FormEvent) => void;
}

function AdminNewShopForbidden({ refreshSession = false }: { refreshSession?: boolean }) {
  return (
    <main className="flex min-h-[60vh] items-center justify-center p-4">
      <div
        data-testid="state-forbidden"
        className="modern-card w-full max-w-sm rounded-xl p-6 text-center"
      >
        <ShieldAlert
          aria-hidden="true"
          className="mx-auto mb-3 h-10 w-10 text-(--status-risk-text)"
        />
        <h1 className="mb-4 text-xl font-bold">Không có quyền truy cập</h1>
        <Link
          href="/"
          onNavigate={(event) => {
            if (!refreshSession) return;
            event.preventDefault();
            window.location.assign('/');
          }}
          className="btn-primary inline-flex h-10 w-full items-center justify-center rounded-lg px-4"
        >
          Đăng nhập
        </Link>
      </div>
    </main>
  );
}

const INLINE_FIELDS = ['merchant_name', 'email', 'phone', 'password'];
const labelClass = 'mb-1.5 block text-sm font-medium text-(--text-primary)';
const inputClass = 'input h-10 w-full rounded-lg px-3';

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} data-testid="state-validation" className="mt-1 text-xs text-(--status-risk-text)">
      {message}
    </p>
  );
}

export function AdminNewShopView({
  isAuthenticated,
  user,
  isPlatformAdmin,
  merchantName,
  setMerchantName,
  fullName,
  setFullName,
  email,
  setEmail,
  phone,
  setPhone,
  password,
  setPassword,
  isSubmitting,
  formErrors,
  createError,
  createdSuccess,
  onSubmit,
}: AdminNewShopViewProps) {
  const reduceMotion = useReducedMotion();
  // AC-ADMIN-15: Signed-out or unauthorized users access admin routes must reach forbidden state immediately on first paint
  if (!isAuthenticated || !user || !isPlatformAdmin) {
    return <AdminNewShopForbidden />;
  }
  // Server field errors without an inline input (for example full_name) still need a visible message.
  const otherErrors = Object.entries(formErrors).filter(
    ([field]) => !INLINE_FIELDS.includes(field)
  );
  const contact = createdSuccess ? createdSuccess.user.email || createdSuccess.user.phone : null;

  return (
    <main className="px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-2xl space-y-5">
        <header className="flex items-center gap-3">
          <Link
            href="/admin/shops"
            aria-label="Danh sách cửa hàng"
            title="Danh sách cửa hàng"
            className="btn-secondary inline-flex h-10 w-10 items-center justify-center rounded-lg p-0"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          </Link>
          <h1 className="text-2xl font-bold tracking-tight">Tạo cửa hàng</h1>
        </header>

        {createdSuccess ? (
          <motion.section
            data-testid="state-success"
            initial={reduceMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.32, ease: 'easeOut' }}
            className="modern-card rounded-xl p-6"
          >
            <div className="mb-5 flex items-center gap-3">
              <CheckCircle2
                aria-hidden="true"
                className="h-8 w-8 shrink-0 text-(--status-ok-text)"
              />
              <h2 className="wrap-anywhere text-lg font-bold">
                Đã tạo {createdSuccess.merchant.name}
              </h2>
            </div>
            <dl className="mb-5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-(--text-secondary)">Mã cửa hàng</dt>
              <dd className="font-mono font-semibold">{createdSuccess.merchant.code}</dd>
              <dt className="text-(--text-secondary)">Chủ shop</dt>
              <dd className="wrap-anywhere">{createdSuccess.user.full_name}</dd>
              <dt className="text-(--text-secondary)">Liên hệ</dt>
              <dd className="wrap-anywhere">{contact}</dd>
              <dt className="text-(--text-secondary)">Trạng thái</dt>
              <dd>
                <span className="badge-ok inline-flex rounded-full px-2 py-0.5">
                  {createdSuccess.merchant.status === 'active'
                    ? 'Hoạt động'
                    : createdSuccess.merchant.status}
                </span>
              </dd>
            </dl>
            {createdSuccess.password_is_temporary && (
              <p className="mb-5 flex items-center gap-2 rounded-lg bg-(--primary-subtle) p-3 text-sm">
                <Key aria-hidden="true" className="h-4 w-4 shrink-0 text-(--primary)" />
                <span className="wrap-anywhere">
                  Thiết lập mật khẩu lần đầu: <strong>{contact}</strong>
                </span>
              </p>
            )}
            <Link
              href="/admin/shops"
              className="btn-primary inline-flex h-10 w-full items-center justify-center rounded-lg px-4"
            >
              Về danh sách
            </Link>
          </motion.section>
        ) : (
          <form
            onSubmit={onSubmit}
            aria-busy={isSubmitting}
            className="modern-card space-y-4 rounded-xl p-5 sm:p-6"
          >
            {createError && (
              <div
                data-testid="state-error"
                role="alert"
                className="flex items-center gap-3 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm text-(--status-risk-text)"
              >
                <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
                <span className="mr-auto">{createError.message}</span>
                {createError.canRetry && (
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="btn-secondary h-9 shrink-0 rounded-lg px-3"
                  >
                    Thử lại
                  </button>
                )}
              </div>
            )}

            {otherErrors.length > 0 && (
              <ul
                data-testid="state-validation"
                className="list-inside list-disc rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-sm text-(--status-warn-text)"
              >
                {otherErrors.map(([field, msg]) => (
                  <li key={field}>{msg}</li>
                ))}
              </ul>
            )}

            <div>
              <label htmlFor="shop-name" className={labelClass}>
                Tên cửa hàng{' '}
                <span className="text-(--status-risk-text)" aria-hidden="true">
                  *
                </span>
              </label>
              <input
                id="shop-name"
                type="text"
                required
                disabled={isSubmitting}
                aria-invalid={Boolean(formErrors.merchant_name)}
                aria-describedby={formErrors.merchant_name ? 'shop-name-error' : undefined}
                value={merchantName}
                onChange={(e) => setMerchantName?.(e.target.value)}
                placeholder="VD: Thời Trang An An"
                className={inputClass}
              />
              <FieldError id="shop-name-error" message={formErrors.merchant_name} />
            </div>

            <div>
              <label htmlFor="shop-owner-name" className={labelClass}>
                Tên chủ shop
              </label>
              <input
                id="shop-owner-name"
                type="text"
                disabled={isSubmitting}
                value={fullName}
                onChange={(e) => setFullName?.(e.target.value)}
                placeholder="Mặc định theo tên cửa hàng"
                className={inputClass}
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="shop-email" className={labelClass}>
                  Email liên hệ
                </label>
                <input
                  id="shop-email"
                  type="email"
                  disabled={isSubmitting}
                  aria-invalid={Boolean(formErrors.email)}
                  aria-describedby={formErrors.email ? 'shop-email-error' : undefined}
                  value={email}
                  onChange={(e) => setEmail?.(e.target.value)}
                  placeholder="chu_shop@domain.vn"
                  className={inputClass}
                />
                <FieldError id="shop-email-error" message={formErrors.email} />
              </div>
              <div>
                <label htmlFor="shop-phone" className={labelClass}>
                  Số điện thoại
                </label>
                <input
                  id="shop-phone"
                  type="tel"
                  disabled={isSubmitting}
                  aria-invalid={Boolean(formErrors.phone)}
                  aria-describedby={formErrors.phone ? 'shop-phone-error' : undefined}
                  value={phone}
                  onChange={(e) => setPhone?.(e.target.value)}
                  placeholder="0912345678"
                  className={inputClass}
                />
                <FieldError id="shop-phone-error" message={formErrors.phone} />
              </div>
            </div>

            <div>
              <label htmlFor="shop-password" className={labelClass}>
                Mật khẩu khởi tạo
              </label>
              <input
                id="shop-password"
                type="password"
                autoComplete="new-password"
                disabled={isSubmitting}
                aria-invalid={Boolean(formErrors.password)}
                aria-describedby={
                  formErrors.password
                    ? 'shop-password-error shop-password-hint'
                    : 'shop-password-hint'
                }
                value={password}
                onChange={(e) => setPassword?.(e.target.value)}
                placeholder="Để trống: gửi liên kết"
                className={inputClass}
              />
              <FieldError id="shop-password-error" message={formErrors.password} />
              <span id="shop-password-hint" className="mt-1 block text-xs text-(--text-muted)">
                Tối thiểu 8 ký tự
              </span>
            </div>

            <div className="flex items-center justify-end gap-3 border-t border-(--border-subtle) pt-4">
              <Link
                href="/admin/shops"
                className="btn-secondary inline-flex h-10 items-center rounded-lg px-4"
              >
                Hủy
              </Link>
              <button
                type="submit"
                disabled={isSubmitting}
                className="btn-primary inline-flex h-10 items-center gap-2 rounded-lg px-5"
              >
                {isSubmitting ? (
                  <RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin" />
                ) : (
                  <Store aria-hidden="true" className="h-4 w-4" />
                )}
                Tạo cửa hàng
              </button>
            </div>
          </form>
        )}
      </div>
    </main>
  );
}

export default function AdminNewShopPage() {
  const { user, token, isAuthenticated, logout } = useAuth();
  const stored = useStoredToken();
  // AuthProvider restores storage on mount. A different tab can end or replace this tab's session.
  const refreshSession = token !== null && stored !== token;
  if (
    !isAuthenticated ||
    !user ||
    (user.role as string) !== 'PLATFORM_ADMIN' ||
    !token ||
    refreshSession
  ) {
    return <AdminNewShopForbidden refreshSession={refreshSession} />;
  }

  return <AdminNewShopSession key={token} token={token} user={user} logout={logout} />;
}

function AdminNewShopSession({
  token,
  user,
  logout,
}: {
  token: string;
  user: User;
  logout: () => void;
}) {
  const [denied, setDenied] = useState(false);
  const submitting = useRef(false);

  const [merchantName, setMerchantName] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [createError, setCreateError] = useState<AdminNewShopViewProps['createError']>(null);
  const [createdSuccess, setCreatedSuccess] = useState<CreatedShopSuccessData | null>(null);

  const handleCreateShop = async (e: React.FormEvent) => {
    e.preventDefault();
    const ownsSession = () => storedToken() === token;
    if (submitting.current || denied || !ownsSession()) return;
    setCreateError(null);
    setFormErrors({});

    const errors = validateShopForm(merchantName, email, phone, password);
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    submitting.current = true;
    setIsSubmitting(true);
    try {
      const res = await fetch('/api/admin/shops', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          merchant_name: merchantName.trim(),
          full_name: fullName.trim() || merchantName.trim(),
          email: email.trim() || undefined,
          phone: phone.trim() || undefined,
          password: password || undefined,
        }),
      });
      if (!ownsSession()) return;

      if (res.status === 401 || res.status === 403) {
        setDenied(true);
        if (res.status === 401) logout();
        return;
      }

      const json = await res.json();
      if (!ownsSession()) return;
      if (res.status === 201 && json?.success === true && json.data?.merchant && json.data?.user) {
        setPassword('');
        setCreatedSuccess(json.data);
      } else if (res.status === 400 && json?.error?.code === 'VALIDATION_ERROR') {
        const fields: Record<string, string> = {};
        if (Array.isArray(json.error.fields)) {
          for (const item of json.error.fields) {
            if (typeof item?.field === 'string' && typeof item?.message === 'string') {
              fields[item.field] = item.message;
            }
          }
        }
        setFormErrors(fields);
        setCreateError({ message: 'Chưa tạo cửa hàng. Kiểm tra thông tin đã nhập và gửi lại.' });
      } else if (res.status === 409 && json?.error?.code === 'MERCHANT_CODE_COLLISION') {
        setCreateError({ message: 'Chưa tạo cửa hàng. Hãy nhập tên cửa hàng khác và gửi lại.' });
      } else if (res.status === 503 && json?.error?.code === 'DELIVERY_FAILED') {
        setCreateError({
          message:
            'Đã ghi nhận cửa hàng nhưng chưa gửi được liên kết thiết lập mật khẩu. Thử lại để gửi liên kết.',
          canRetry: true,
        });
      } else {
        setCreateError({ message: unknownCreateOutcome });
      }
    } catch {
      if (ownsSession()) setCreateError({ message: unknownCreateOutcome });
    } finally {
      submitting.current = false;
      if (ownsSession()) setIsSubmitting(false);
    }
  };

  return (
    <AdminNewShopView
      isAuthenticated
      user={user}
      isPlatformAdmin={!denied}
      merchantName={merchantName}
      setMerchantName={setMerchantName}
      fullName={fullName}
      setFullName={setFullName}
      email={email}
      setEmail={setEmail}
      phone={phone}
      setPhone={setPhone}
      password={password}
      setPassword={setPassword}
      isSubmitting={isSubmitting}
      formErrors={formErrors}
      createError={createError}
      createdSuccess={createdSuccess}
      onSubmit={handleCreateShop}
    />
  );
}
