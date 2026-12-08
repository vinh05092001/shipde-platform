'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import { AuthLayout } from './AuthLayout';
import { identifierChoiceError, pendingVerificationContact } from './register-outcome';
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
  RefreshCw,
  KeyRound,
} from 'lucide-react';

interface Props {
  onSwitchToLogin: () => void;
}

type RegistrationStep = 'FORM' | 'PENDING_VERIFICATION' | 'VERIFIED_SUCCESS';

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
  const [duplicateIdentifier, setDuplicateIdentifier] = useState<string | null>(null);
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
    setDuplicateIdentifier(null);
    setFieldErrors({});

    const identifierError = identifierChoiceError(email, phone);
    if (identifierError) {
      setFieldErrors({ phone: identifierError });
      return;
    }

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
      } else if (
        res.fields?.some((f) => f.code === 'DUPLICATE') ||
        res.error?.includes('đã được đăng ký')
      ) {
        const dupField = res.fields?.find((f) => f.code === 'DUPLICATE')?.field || 'thông tin';
        setDuplicateIdentifier(
          dupField === 'email' ? 'Email này đã có tài khoản.' : 'Số điện thoại này đã có tài khoản.'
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

  const authTitle =
    step === 'FORM'
      ? 'Đăng ký cửa hàng'
      : step === 'PENDING_VERIFICATION'
        ? 'Xác thực tài khoản'
        : 'Đã kích hoạt';

  const fieldInput = (error?: string) =>
    `modern-input w-full pl-10 h-11 text-sm font-medium ${error ? 'border-rose-500 bg-rose-50/20' : ''}`;
  const fieldErrorText = (id: string, error?: string) =>
    error ? (
      <p id={id} role="alert" className="mt-1 text-xs font-semibold text-rose-700">
        {error}
      </p>
    ) : null;

  return (
    <AuthLayout
      wide
      title={authTitle}
      footer={
        <>
          Đã có tài khoản?{' '}
          <button
            type="button"
            onClick={onSwitchToLogin}
            className="font-bold text-(--primary) hover:underline"
          >
            Đăng nhập
          </button>
        </>
      }
    >
      {/* STEP 1: Registration Form */}
      {step === 'FORM' && (
        <div className="space-y-5">
          {/* Duplicate Identifier Banner */}
          {duplicateIdentifier && (
            <div className="p-4 bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl text-xs space-y-2">
              <div className="flex items-center gap-2 font-bold text-amber-800">
                <StatusAlertIcon className="w-4 h-4 shrink-0" />
                <span>{duplicateIdentifier}</span>
              </div>
              <button
                type="button"
                onClick={onSwitchToLogin}
                className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-bold text-xs inline-flex items-center gap-1.5 shadow-sm"
              >
                <span>Đăng nhập</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Rate Limited Alert */}
          {rateLimitMessage && (
            <div
              role="alert"
              className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-sm flex items-start gap-2"
            >
              <Clock className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{rateLimitMessage}</span>
            </div>
          )}

          {/* General Server Error */}
          {generalError && (
            <div
              role="alert"
              className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-sm font-semibold flex items-center gap-2"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-rose-600 shrink-0" />
              <span>{generalError}</span>
            </div>
          )}

          <form ref={formRef} onSubmit={handleRegister} className="space-y-4 text-sm">
            {/* Merchant Name */}
            <div>
              <label
                htmlFor="register-merchant-name"
                className="text-sm font-semibold text-slate-800 block mb-1.5"
              >
                Tên cửa hàng <span className="text-rose-600">*</span>
              </label>
              <div className="relative">
                <Store
                  className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5"
                  aria-hidden="true"
                />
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
                  className={fieldInput(fieldErrors.merchant_name)}
                  disabled={loading}
                  required
                />
              </div>
              {fieldErrorText('register-merchant-name-error', fieldErrors.merchant_name)}
            </div>

            {/* Full Name & Phone */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="register-full-name"
                  className="text-sm font-semibold text-slate-800 block mb-1.5"
                >
                  Họ tên <span className="text-rose-600">*</span>
                </label>
                <div className="relative">
                  <User
                    className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5"
                    aria-hidden="true"
                  />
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
                    className={fieldInput(fieldErrors.full_name)}
                    disabled={loading}
                    required
                  />
                </div>
                {fieldErrorText('register-full-name-error', fieldErrors.full_name)}
              </div>

              <div>
                <label
                  htmlFor="register-phone"
                  className="text-sm font-semibold text-slate-800 block mb-1.5"
                >
                  Số điện thoại
                </label>
                <div className="relative">
                  <Phone
                    className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5"
                    aria-hidden="true"
                  />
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
                    className={fieldInput(fieldErrors.phone)}
                    disabled={loading}
                  />
                </div>
                {fieldErrorText('register-phone-error', fieldErrors.phone)}
              </div>
            </div>

            {/* Email */}
            <div>
              <label
                htmlFor="register-email"
                className="text-sm font-semibold text-slate-800 block mb-1.5"
              >
                Email
              </label>
              <div className="relative">
                <Mail
                  className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5"
                  aria-hidden="true"
                />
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
                  className={fieldInput(fieldErrors.email)}
                  disabled={loading}
                />
              </div>
              {fieldErrorText('register-email-error', fieldErrors.email)}
            </div>

            {/* Password */}
            <div>
              <label
                htmlFor="register-password"
                className="text-sm font-semibold text-slate-800 block mb-1.5"
              >
                Mật khẩu <span className="text-rose-600">*</span>
              </label>
              <div className="relative">
                <Lock
                  className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5"
                  aria-hidden="true"
                />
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
                  className={fieldInput(fieldErrors.password)}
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
                  className="w-4 h-4 mt-0.5 rounded border-slate-300 text-[#c23807] focus:ring-[#c23807]"
                />
                <span className="text-sm leading-relaxed text-slate-700">
                  Tôi đồng ý với <strong>Điều khoản dịch vụ</strong> và{' '}
                  <strong>Chính sách bảo mật</strong> của Ship Dễ.
                </span>
              </label>
              {fieldErrorText('register-terms-error', fieldErrors.terms_accepted)}
            </div>

            {/* Submit Button */}
            <button
              type="submit"
              disabled={loading}
              className="btn-primary h-11 w-full justify-center mt-2"
            >
              {loading ? (
                <span className="flex items-center gap-2">
                  <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  <span>Đang tạo cửa hàng…</span>
                </span>
              ) : (
                <span className="flex items-center gap-1.5">
                  <span>Tạo cửa hàng</span>
                  <ArrowRight className="w-4 h-4" />
                </span>
              )}
            </button>
          </form>
        </div>
      )}

      {/* STEP 2: Pending Verification Screen */}
      {step === 'PENDING_VERIFICATION' && (
        <div className="space-y-5">
          <div className="flex items-center gap-3">
            <div className="size-10 shrink-0 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center">
              <Mail className="size-5" aria-hidden="true" />
            </div>
            <p className="text-sm text-slate-700">
              Mã đã gửi tới{' '}
              <span className="font-bold text-slate-900">
                {registeredEmail
                  ? maskIdentifier(registeredEmail)
                  : maskIdentifier(registeredPhone)}
              </span>
            </p>
          </div>

          {resendMessage && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              <span>{resendMessage}</span>
            </div>
          )}

          {(verifyError || resendError) && (
            <div
              id={verifyError ? 'register-verification-error' : undefined}
              role="alert"
              className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-semibold flex items-center gap-2"
            >
              <StatusAlertIcon aria-hidden="true" className="w-4 h-4 shrink-0 text-rose-600" />
              <span>{verifyError || resendError}</span>
            </div>
          )}

          <form ref={formRef} onSubmit={handleVerify} className="space-y-4 text-sm">
            <div>
              <label
                htmlFor="register-verification-code"
                className="text-sm font-semibold text-slate-800 block mb-1.5"
              >
                Mã xác thực
              </label>
              <div className="relative">
                <KeyRound
                  className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5"
                  aria-hidden="true"
                />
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
                  className="modern-input w-full pl-10 h-11 text-sm font-mono font-medium"
                  disabled={verifyLoading}
                  required
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={verifyLoading}
              className="btn-primary h-11 w-full justify-center"
            >
              {verifyLoading ? (
                <span className="flex items-center gap-2">
                  <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  <span>Đang kiểm tra...</span>
                </span>
              ) : (
                <span>Xác nhận mã</span>
              )}
            </button>
          </form>

          <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs">
            <button
              type="button"
              onClick={() => setStep('FORM')}
              className="text-slate-500 hover:text-slate-700 font-medium"
            >
              Sửa thông tin
            </button>

            <button
              type="button"
              onClick={handleResend}
              disabled={resendCooldown > 0}
              className="text-[#c23807] hover:text-[#a8300a] disabled:text-slate-400 font-bold inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
            >
              <RefreshCw className="w-3 h-3" />
              <span>
                {resendCooldown > 0 ? `Gửi lại sau ${resendCooldown} giây` : 'Gửi lại mã'}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* STEP 3: Verification Success Screen */}
      {step === 'VERIFIED_SUCCESS' && (
        <div className="text-center space-y-5">
          <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-8 h-8" aria-hidden="true" />
          </div>
          <p role="status" className="text-sm text-slate-700">
            Cửa hàng đã sẵn sàng. Đăng nhập để bắt đầu.
          </p>

          <button
            type="button"
            onClick={onSwitchToLogin}
            className="btn-primary w-full h-11 justify-center text-sm font-bold"
          >
            <span>Đăng nhập</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </AuthLayout>
  );
};
