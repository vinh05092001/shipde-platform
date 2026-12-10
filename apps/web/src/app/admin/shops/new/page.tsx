'use client';

import {
  activeBrowserReference,
  BROWSER_API,
  sessionFetch as fetch,
} from '@/lib/session-transport';
import React, { useRef, useState } from 'react';
import Link from 'next/link';
import { motion, useReducedMotion } from 'framer-motion';
import { useAuth } from '@/context/AuthContext';
import { storedToken } from '@/features/admin-jobs/outbox-api';
import { useStoredToken } from '@/features/admin-jobs/useOutboxEvents';
import type { User } from '@/types/domain';
import { Store, ArrowLeft, CheckCircle2, Key, RefreshCw } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import {
  AdminShopsForbidden,
  ShopBadge,
  type CreatedShopSuccessData,
  validateShopForm,
} from '../page';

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

const FIELD_LABELS = {
  merchant_name: 'Tên cửa hàng',
  full_name: 'Tên chủ cửa hàng',
  email: 'Email',
  phone: 'Số điện thoại',
  password: 'Mật khẩu',
};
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
    return <AdminShopsForbidden />;
  }
  const contact = createdSuccess ? createdSuccess.user.email || createdSuccess.user.phone : null;

  return (
    <main className="console-page console-stack sm:px-6!">
      <div className="w-full max-w-3xl space-y-5">
        <PageHeader
          title="Tạo cửa hàng"
          icon={Store}
          description="Cấp tài khoản quản lý đầu tiên cho chủ cửa hàng."
          secondaryActions={
            <Link href="/admin/shops" className="btn-secondary">
              <ArrowLeft aria-hidden="true" size={16} />
              Danh sách cửa hàng
            </Link>
          }
        />

        {createdSuccess ? (
          <motion.div
            data-testid="state-success"
            initial={reduceMotion ? false : { y: 8 }}
            animate={{ y: 0 }}
            transition={{ duration: 0.32, ease: 'easeOut' }}
          >
            <SectionCard
              icon={CheckCircle2}
              title={`Đã tạo ${createdSuccess.merchant.name}`}
              className="wrap-anywhere"
              description="Thông tin tài khoản chủ cửa hàng đã được ghi nhận."
            >
              <dl className="mb-5 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                <dt className="text-(--text-secondary)">Mã cửa hàng</dt>
                <dd className="font-mono font-semibold">{createdSuccess.merchant.code}</dd>
                <dt className="text-(--text-secondary)">Chủ cửa hàng</dt>
                <dd className="wrap-anywhere">{createdSuccess.user.full_name}</dd>
                <dt className="text-(--text-secondary)">Liên hệ</dt>
                <dd className="wrap-anywhere">{contact}</dd>
                <dt className="text-(--text-secondary)">Trạng thái</dt>
                <dd>
                  <ShopBadge status={createdSuccess.merchant.status} />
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
            </SectionCard>
          </motion.div>
        ) : (
          <SectionCard
            title="Thông tin đăng ký"
            description="Nhập tên cửa hàng và ít nhất một địa chỉ email hoặc số điện thoại liên hệ."
          >
            <form noValidate onSubmit={onSubmit} aria-busy={isSubmitting} className="space-y-4">
              {createError && (
                <EmptyState
                  testId="state-error"
                  variant="plain"
                  kind="error"
                  title="Chưa hoàn tất tạo cửa hàng"
                  description={createError.message}
                  action={
                    createError.canRetry ? (
                      <button type="submit" disabled={isSubmitting} className="btn-secondary">
                        Thử lại
                      </button>
                    ) : (
                      <Link href="/admin/shops" className="btn-secondary">
                        Kiểm tra danh sách
                      </Link>
                    )
                  }
                />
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
                  placeholder="Tên cửa hàng"
                  className={inputClass}
                />
                <FieldError id="shop-name-error" message={formErrors.merchant_name} />
              </div>

              <div>
                <label htmlFor="shop-owner-name" className={labelClass}>
                  Tên chủ cửa hàng
                </label>
                <input
                  id="shop-owner-name"
                  aria-invalid={Boolean(formErrors.full_name)}
                  aria-describedby={formErrors.full_name ? 'shop-owner-error' : undefined}
                  type="text"
                  disabled={isSubmitting}
                  value={fullName}
                  onChange={(e) => setFullName?.(e.target.value)}
                  placeholder="Mặc định theo tên cửa hàng"
                  className={inputClass}
                />
                <FieldError id="shop-owner-error" message={formErrors.full_name} />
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
          </SectionCard>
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
    return <AdminShopsForbidden refreshSession={refreshSession} />;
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
      const res = await fetch(
        activeBrowserReference(token) ? `${BROWSER_API}/api/v1/admin/shops` : '/api/admin/shops',
        {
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
        }
      );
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
            const field = item?.field;
            if (typeof field !== 'string' || !Object.hasOwn(FIELD_LABELS, field)) continue;
            const label = FIELD_LABELS[field as keyof typeof FIELD_LABELS];
            fields[field] =
              item.code === 'DUPLICATE'
                ? `${label} đã được sử dụng.`
                : `Vui lòng kiểm tra lại ${label.toLocaleLowerCase('vi-VN')}.`;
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
