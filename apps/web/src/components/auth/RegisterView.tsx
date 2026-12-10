'use client';

import Link from 'next/link';
import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { pendingVerificationContact } from './register-outcome';
import {
  Store,
  Phone,
  Mail,
  Lock,
  ArrowRight,
  User,
  CheckCircle2,
  AlertTriangle as StatusAlertIcon,
  Clock,
  LoaderCircle,
  RefreshCw,
  KeyRound,
} from 'lucide-react';

interface Props {
  onSwitchToLogin: () => void;
}

type RegistrationStep = 'FORM' | 'PENDING_VERIFICATION' | 'VERIFIED_SUCCESS';

function RegistrationLayout({
  header,
  children,
  footer,
}: {
  header: React.ComponentProps<typeof PageHeader>;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  return (
    <main className="min-h-dvh bg-(--bg-app) px-4 py-6 sm:px-8 sm:py-10">
      <div className="mx-auto w-full max-w-xl space-y-4">
        <p className="text-sm font-bold text-(--primary)">Ship Dễ</p>
        <div className="[&_h1]:text-(length:--console-heading) [&_h1]:leading-tight [&_h1]:font-bold">
          <PageHeader {...header} />
        </div>
        <SectionCard>{children}</SectionCard>
        <p className="text-center text-sm text-(--text-secondary)">{footer}</p>
      </div>
    </main>
  );
}

export const RegisterView: React.FC<Props> = ({ onSwitchToLogin }) => {
  const { register, verifyEmail, verifyPhone, resendVerification } = useAuth();

  // Form State
  const [merchantName, setMerchantName] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);

  // Status & Error States
  const [step, setStep] = useState<RegistrationStep>('FORM');
  const [loading, setLoading] = useState(false);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const [rateLimitMessage, setRateLimitMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // Verification Step States
  const [registeredEmail, setRegisteredEmail] = useState('');
  const [registeredPhone, setRegisteredPhone] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const focusInvalidField = useRef(false);

  useEffect(() => {
    if (loading || verifyLoading || !focusInvalidField.current) return;
    focusInvalidField.current = false;
    formRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
  });

  // Countdown timer for resend cooldown
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  // Dirty form warning
  const isDirty =
    Boolean(merchantName || fullName || email || phone || password) && step === 'FORM';

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setGeneralError(null);
    setRateLimitMessage(null);
    setFieldErrors({});

    if (!termsAccepted) {
      focusInvalidField.current = true;
      setFieldErrors({
        terms_accepted: 'Đánh dấu đồng ý điều khoản để tiếp tục.',
      });
      return;
    }

    setLoading(true);

    const res = await register({
      merchantName: merchantName.trim(),
      fullName: fullName.trim(),
      email: email.trim() || undefined,
      phone: phone.trim() || undefined,
      password,
      termsAccepted: true,
      termsVersion: '2026.1',
    });

    setLoading(false);

    if (!res.success) {
      if (res.code === 'RATE_LIMITED') {
        setRateLimitMessage(
          res.nextAction || res.error || 'Quá nhiều lượt đăng ký. Đợi vài phút rồi thử lại.'
        );
      } else if (res.fields && res.fields.length > 0) {
        const errMap: Record<string, string> = {};
        res.fields.forEach((f) => {
          errMap[f.field] = f.message;
        });
        focusInvalidField.current = true;
        setFieldErrors(errMap);
      } else {
        setGeneralError(res.error || 'Chưa đăng ký được. Kiểm tra thông tin rồi thử lại.');
      }
      return;
    }

    // Success -> Transition to verification pending screen
    const contact = pendingVerificationContact(res.data, { email, phone });
    setRegisteredEmail(contact.email);
    setRegisteredPhone(contact.phone);
    setResendCooldown(60);
    setStep('PENDING_VERIFICATION');
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setResendError(null);
    if (!verificationCode.trim()) {
      focusInvalidField.current = true;
      setVerifyError('Nhập mã trong email hoặc tin nhắn.');
      return;
    }

    setVerifyLoading(true);
    setVerifyError(null);

    let res: { success: boolean; error?: string; code?: string; nextAction?: string };

    if (registeredPhone && /^\d{6}$/.test(verificationCode.trim())) {
      res = await verifyPhone(registeredPhone, verificationCode.trim());
    } else {
      res = await verifyEmail(verificationCode.trim());
    }

    setVerifyLoading(false);

    if (res.success) {
      setStep('VERIFIED_SUCCESS');
    } else {
      focusInvalidField.current = true;
      setVerifyError(
        res.error ||
          res.nextAction ||
          'Mã sai hoặc đã hết hạn. Nhập mã mới nhất hoặc bấm Gửi lại mã.'
      );
    }
  };

  const handleResend = async () => {
    if (resendCooldown > 0) return;
    const identifier = registeredEmail || registeredPhone;
    const channel = registeredEmail ? 'email' : 'phone';

    const res = await resendVerification(identifier, channel);
    if (res.success) {
      setResendCooldown(res.cooldownSeconds || 60);
      setResendMessage(
        `Đã gửi lại mã xác thực tới ${channel === 'email' ? 'email' : 'số điện thoại'}.`
      );
      setResendError(null);
    } else {
      setResendError(res.error || 'Chưa gửi lại được mã. Đợi giây lát rồi thử lại.');
    }
    setVerifyError(null);
  };

  const maskIdentifier = (val: string): string => {
    if (!val) return '';
    if (val.includes('@')) {
      const [name, domain] = val.split('@');
      return `${name.slice(0, 2)}***@${domain}`;
    }
    return `${val.slice(0, 4)}****${val.slice(-3)}`;
  };

  const verificationChannels =
    registeredEmail && registeredPhone
      ? 'email và tin nhắn'
      : registeredEmail
        ? 'email'
        : 'tin nhắn';

  const pageHeader = {
    FORM: {
      title: 'Đăng ký cửa hàng',
      icon: Store,
      description: 'Tạo tài khoản Ship Dễ bằng email, số điện thoại hoặc cả hai.',
    },
    PENDING_VERIFICATION: {
      title: 'Xác thực tài khoản',
      icon: KeyRound,
    },
    VERIFIED_SUCCESS: {
      title: 'Đã kích hoạt',
      icon: CheckCircle2,
    },
  }[step];

  const fieldInput = 'modern-input h-11 w-full pl-10 text-sm font-medium';
  const fieldLabel = 'mb-1.5 block text-sm font-semibold text-(--text-primary)';
  const fieldIcon =
    'pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-(--text-muted)';
  const fieldErrorText = (id: string, error?: string) =>
    error ? (
      <p id={id} role="alert" className="mt-1 text-sm text-(--status-risk-text)">
        {error}
      </p>
    ) : null;

  return (
    <RegistrationLayout
      header={pageHeader}
      footer={
        <>
          Đã có tài khoản?{' '}
          <Link
            href="/"
            onNavigate={(event) => {
              event.preventDefault();
              onSwitchToLogin();
            }}
            className="font-semibold text-(--primary) underline underline-offset-4"
          >
            Đăng nhập
          </Link>
        </>
      }
    >
      {/* STEP 1: Registration Form */}
      {step === 'FORM' && (
        <div className="space-y-5">
          {rateLimitMessage && (
            <EmptyState
              kind="error"
              variant="plain"
              icon={Clock}
              title="Tạm thời chưa thể đăng ký"
              description={rateLimitMessage}
            />
          )}
          {generalError && (
            <EmptyState
              kind="error"
              variant="plain"
              title="Không thể tạo cửa hàng"
              description={generalError}
            />
          )}

          <form ref={formRef} onSubmit={handleRegister} className="space-y-4 text-sm">
            {/* Merchant Name */}
            <div>
              <label htmlFor="register-merchant-name" className={fieldLabel}>
                Tên cửa hàng <span className="text-(--status-risk-text)">*</span>
              </label>
              <div className="relative">
                <Store className={fieldIcon} aria-hidden="true" />
                <input
                  id="register-merchant-name"
                  type="text"
                  value={merchantName}
                  onChange={(e) => {
                    setMerchantName(e.target.value);
                    if (fieldErrors.merchant_name)
                      setFieldErrors({ ...fieldErrors, merchant_name: '' });
                  }}
                  placeholder="Tiệm Bánh Nhà Mây"
                  aria-invalid={Boolean(fieldErrors.merchant_name)}
                  aria-describedby={
                    fieldErrors.merchant_name ? 'register-merchant-name-error' : undefined
                  }
                  className={fieldInput}
                  disabled={loading}
                  required
                />
              </div>
              {fieldErrorText('register-merchant-name-error', fieldErrors.merchant_name)}
            </div>

            {/* Full Name & Phone */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="register-full-name" className={fieldLabel}>
                  Họ tên <span className="text-(--status-risk-text)">*</span>
                </label>
                <div className="relative">
                  <User className={fieldIcon} aria-hidden="true" />
                  <input
                    id="register-full-name"
                    autoComplete="name"
                    aria-invalid={Boolean(fieldErrors.full_name)}
                    aria-describedby={
                      fieldErrors.full_name ? 'register-full-name-error' : undefined
                    }
                    type="text"
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value);
                      if (fieldErrors.full_name) setFieldErrors({ ...fieldErrors, full_name: '' });
                    }}
                    placeholder="Nguyễn Văn A"
                    className={fieldInput}
                    disabled={loading}
                    required
                  />
                </div>
                {fieldErrorText('register-full-name-error', fieldErrors.full_name)}
              </div>

              <div>
                <label htmlFor="register-phone" className={fieldLabel}>
                  Số điện thoại
                </label>
                <div className="relative">
                  <Phone className={fieldIcon} aria-hidden="true" />
                  <input
                    id="register-phone"
                    autoComplete="tel"
                    aria-invalid={Boolean(fieldErrors.phone)}
                    aria-describedby={fieldErrors.phone ? 'register-phone-error' : undefined}
                    type="tel"
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.target.value);
                      if (fieldErrors.phone) setFieldErrors({ ...fieldErrors, phone: '' });
                    }}
                    placeholder="0901234567"
                    className={fieldInput}
                    disabled={loading}
                  />
                </div>
                {fieldErrorText('register-phone-error', fieldErrors.phone)}
              </div>
            </div>

            {/* Email */}
            <div>
              <label htmlFor="register-email" className={fieldLabel}>
                Email
              </label>
              <div className="relative">
                <Mail className={fieldIcon} aria-hidden="true" />
                <input
                  id="register-email"
                  autoComplete="email"
                  aria-invalid={Boolean(fieldErrors.email)}
                  aria-describedby={fieldErrors.email ? 'register-email-error' : undefined}
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (fieldErrors.email) setFieldErrors({ ...fieldErrors, email: '' });
                  }}
                  placeholder="chushop@gmail.com"
                  className={fieldInput}
                  disabled={loading}
                />
              </div>
              {fieldErrorText('register-email-error', fieldErrors.email)}
            </div>

            {/* Password */}
            <div>
              <label htmlFor="register-password" className={fieldLabel}>
                Mật khẩu <span className="text-(--status-risk-text)">*</span>
              </label>
              <div className="relative">
                <Lock className={fieldIcon} aria-hidden="true" />
                <input
                  id="register-password"
                  autoComplete="new-password"
                  aria-invalid={Boolean(fieldErrors.password)}
                  aria-describedby={fieldErrors.password ? 'register-password-error' : undefined}
                  type="password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (fieldErrors.password) setFieldErrors({ ...fieldErrors, password: '' });
                  }}
                  placeholder="Tối thiểu 8 ký tự"
                  className={fieldInput}
                  disabled={loading}
                  required
                />
              </div>
              {fieldErrorText('register-password-error', fieldErrors.password)}
            </div>

            {/* Terms Acceptance (BR-AUTH-04) */}
            <div className="pt-1">
              <label className="flex items-start gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={termsAccepted}
                  aria-invalid={Boolean(fieldErrors.terms_accepted)}
                  aria-describedby={fieldErrors.terms_accepted ? 'register-terms-error' : undefined}
                  onChange={(e) => {
                    setTermsAccepted(e.target.checked);
                    if (fieldErrors.terms_accepted) {
                      setFieldErrors({ ...fieldErrors, terms_accepted: '' });
                    }
                  }}
                  disabled={loading}
                  className="mt-0.5 size-4 shrink-0 accent-(--primary) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                />
                <span className="text-sm leading-relaxed text-(--text-secondary)">
                  Tôi đồng ý với <strong>Điều khoản dịch vụ</strong> và{' '}
                  <strong>Chính sách bảo mật</strong> của Ship Dễ.
                </span>
              </label>
              {fieldErrorText('register-terms-error', fieldErrors.terms_accepted)}
            </div>

            {/* Submit Button */}
            <Button type="submit" size="lg" disabled={loading} className="mt-2 w-full">
              {loading ? (
                <span className="flex items-center gap-2">
                  <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
                  <span>Đang tạo cửa hàng…</span>
                </span>
              ) : (
                <span className="flex items-center gap-1.5">
                  <span>Tạo cửa hàng</span>
                  <ArrowRight aria-hidden="true" />
                </span>
              )}
            </Button>
          </form>
        </div>
      )}

      {/* STEP 2: Pending Verification Screen */}
      {step === 'PENDING_VERIFICATION' && (
        <div className="space-y-5">
          <div className="flex items-start gap-3 rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) px-3 py-3">
            <div className="grid size-8 shrink-0 place-items-center rounded-full text-(--status-warn-text)">
              <Mail className="size-5" aria-hidden="true" />
            </div>
            <p role="status" className="min-w-0 text-sm text-(--text-secondary)">
              Kiểm tra {verificationChannels} để xem hướng dẫn tiếp theo.
              <span className="mt-1 block font-semibold wrap-anywhere text-(--text-primary)">
                {[registeredEmail, registeredPhone].filter(Boolean).map(maskIdentifier).join(' · ')}
              </span>
            </p>
          </div>

          {resendMessage && (
            <div
              className="flex items-start gap-2 rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-3 text-sm text-(--status-ok-text)"
              role="status"
            >
              <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span>{resendMessage}</span>
            </div>
          )}

          {(verifyError || resendError) && (
            <div
              id={verifyError ? 'register-verification-error' : undefined}
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm text-(--status-risk-text)"
            >
              <StatusAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span>{verifyError || resendError}</span>
            </div>
          )}

          <form ref={formRef} onSubmit={handleVerify} className="space-y-4 text-sm">
            <div>
              <label htmlFor="register-verification-code" className={fieldLabel}>
                Mã xác thực
              </label>
              <div className="relative">
                <KeyRound className={fieldIcon} aria-hidden="true" />
                <input
                  id="register-verification-code"
                  aria-invalid={Boolean(verifyError)}
                  aria-describedby={verifyError ? 'register-verification-error' : undefined}
                  autoComplete="one-time-code"
                  autoFocus
                  type="text"
                  value={verificationCode}
                  onChange={(e) => {
                    setVerificationCode(e.target.value);
                    if (verifyError) setVerifyError(null);
                    if (resendError) setResendError(null);
                  }}
                  placeholder={registeredPhone ? '123456' : 'Mã trong email'}
                  className={fieldInput}
                  disabled={verifyLoading}
                  required
                />
              </div>
            </div>

            <Button type="submit" size="lg" disabled={verifyLoading} className="w-full">
              {verifyLoading ? (
                <span className="flex items-center gap-2">
                  <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
                  <span>Đang kiểm tra...</span>
                </span>
              ) : (
                <span>Xác nhận mã</span>
              )}
            </Button>
          </form>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-(--border-subtle) pt-3">
            <Button variant="ghost" size="sm" onClick={() => setStep('FORM')}>
              Sửa thông tin
            </Button>

            <Button
              variant="secondary"
              size="sm"
              onClick={handleResend}
              disabled={resendCooldown > 0}
            >
              <RefreshCw aria-hidden="true" />
              <span>
                {resendCooldown > 0 ? `Gửi lại sau ${resendCooldown} giây` : 'Gửi lại mã'}
              </span>
            </Button>
          </div>
        </div>
      )}

      {/* STEP 3: Verification Success Screen */}
      {step === 'VERIFIED_SUCCESS' && (
        <div className="text-center space-y-5">
          <p role="status" className="min-w-0 text-sm text-(--text-secondary)">
            Cửa hàng đã sẵn sàng. Đăng nhập để bắt đầu.
          </p>

          <Button size="lg" onClick={onSwitchToLogin} className="w-full">
            <span>Đăng nhập</span>
            <ArrowRight aria-hidden="true" />
          </Button>
        </div>
      )}
    </RegistrationLayout>
  );
};
