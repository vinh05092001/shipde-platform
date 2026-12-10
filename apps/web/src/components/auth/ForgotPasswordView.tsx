'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import { EmptyState } from '@/components/ui/EmptyState';
import { PasswordRecoveryFrame } from './PasswordRecoveryFrame';
import {
  Mail,
  Phone,
  Lock,
  AlertCircle as StatusAlertIcon,
  CheckCircle2,
  Loader2,
} from 'lucide-react';

interface Props {
  onBackToLogin: () => void;
}

type ForgotPasswordState = 'IDLE' | 'LOADING' | 'SUCCESS' | 'RATE_LIMITED' | 'FORBIDDEN';

const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)';

export const ForgotPasswordView: React.FC<Props> = ({ onBackToLogin }) => {
  const { forgotPassword } = useAuth();
  const [identifier, setIdentifier] = useState('');
  const [state, setState] = useState<ForgotPasswordState>('IDLE');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [rateLimitRetryAfter, setRateLimitRetryAfter] = useState<number | null>(null);
  const [submittedChannel, setSubmittedChannel] = useState<'email' | 'phone' | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Countdown timer for rate limit
  useEffect(() => {
    if (!rateLimitRetryAfter || rateLimitRetryAfter <= 0) return;
    const timer = setInterval(() => {
      setRateLimitRetryAfter((prev) => (prev && prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [rateLimitRetryAfter]);

  const isEmail = identifier.includes('@');
  const channel = isEmail ? 'email' : 'phone';
  const isValidFormat = isEmail
    ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier.trim())
    : /^(0|\+84)[3|5|7|8|9][0-9]{8}$/.test(identifier.trim().replace(/\s+/g, ''));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state === 'LOADING') return;
    // Validation runs on submit so the empty form starts without an error.
    const invalid = !identifier.trim()
      ? 'Nhập email hoặc số điện thoại đã đăng ký.'
      : !isValidFormat
        ? 'Sai định dạng. Ví dụ: ten@shop.vn hoặc 0901234567.'
        : null;
    setFieldError(invalid);
    if (invalid) {
      inputRef.current?.focus();
      return;
    }

    setState('LOADING');
    setErrorMessage(null);

    try {
      const res = await forgotPassword(identifier.trim());
      if (!res.success) {
        if (res.code === 'RATE_LIMITED') {
          setState('RATE_LIMITED');
          setRateLimitRetryAfter(res.cooldownSeconds || 60);
        } else if (res.code === 'FORBIDDEN') {
          setState('FORBIDDEN');
          setErrorMessage(res.error || 'Tài khoản này không thể đặt lại mật khẩu.');
        } else {
          setState('IDLE');
          setErrorMessage(res.error || 'Chưa gửi được liên kết. Bấm Gửi liên kết để thử lại.');
        }
        return;
      }

      setState('SUCCESS');
      setSubmittedChannel((res.data?.channel || channel) as 'email' | 'phone' | null);
    } catch {
      setState('IDLE');
      setErrorMessage('Mất kết nối máy chủ. Kiểm tra mạng rồi thử lại.');
    }
  };

  const handleTryAgain = () => {
    setState('IDLE');
    setErrorMessage(null);
    setRateLimitRetryAfter(null);
    setSubmittedChannel(null);
  };

  return (
    <PasswordRecoveryFrame
      title={state === 'SUCCESS' ? 'Đã gửi liên kết' : 'Quên mật khẩu'}
      footer={
        <>
          Đã nhớ mật khẩu?{' '}
          <button
            type="button"
            onClick={onBackToLogin}
            className={`cursor-pointer rounded-sm font-bold text-(--primary) hover:underline ${focusRing}`}
          >
            Đăng nhập
          </button>
        </>
      }
    >
      {state === 'RATE_LIMITED' && (
        <EmptyState
          kind="error"
          variant="plain"
          title="Quá nhiều yêu cầu."
          description={
            rateLimitRetryAfter ? `Thử lại sau ${rateLimitRetryAfter} giây.` : 'Có thể thử lại.'
          }
          action={
            <button
              type="button"
              onClick={handleTryAgain}
              disabled={Boolean(rateLimitRetryAfter)}
              className={`btn-primary h-11 w-full justify-center disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`}
            >
              Thử lại
            </button>
          }
        />
      )}
      {state === 'FORBIDDEN' && (
        <EmptyState
          kind="error"
          variant="plain"
          icon={Lock}
          title="Tài khoản bị khóa"
          description={`${errorMessage} Liên hệ chủ cửa hàng để mở khóa.`}
          action={
            <button
              type="button"
              onClick={onBackToLogin}
              className={`btn-secondary h-11 w-full justify-center ${focusRing}`}
            >
              Quay lại đăng nhập
            </button>
          }
        />
      )}
      {state === 'SUCCESS' && (
        <div className="space-y-4">
          <p
            role="status"
            className="flex items-start gap-2 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) p-3.5 text-sm text-(--status-ok-text)"
          >
            <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {/* Same answer for every account, so the page never reveals which ones exist. */}
            <span>
              Nếu tài khoản tồn tại, liên kết đã gửi qua{' '}
              {submittedChannel === 'email' ? 'email' : 'SMS'}.
            </span>
          </p>
          <button
            type="button"
            onClick={onBackToLogin}
            className={`btn-primary h-11 w-full justify-center ${focusRing}`}
          >
            Quay lại đăng nhập
          </button>
        </div>
      )}
      {(state === 'IDLE' || state === 'LOADING') && (
        <form onSubmit={handleSubmit} noValidate className="space-y-4 text-sm">
          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-3.5 text-sm font-semibold text-(--status-risk-text)"
            >
              <StatusAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}
          <div>
            <label
              htmlFor="forgot-identifier"
              className="mb-1.5 block font-semibold text-(--text-primary)"
            >
              Email hoặc SĐT
            </label>
            <div className="relative">
              {isEmail ? (
                <Mail
                  className="absolute left-3.5 top-3.5 size-4 text-(--text-muted)"
                  aria-hidden="true"
                />
              ) : (
                <Phone
                  className="absolute left-3.5 top-3.5 size-4 text-(--text-muted)"
                  aria-hidden="true"
                />
              )}
              <input
                id="forgot-identifier"
                ref={inputRef}
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={identifier}
                readOnly={state === 'LOADING'}
                onChange={(e) => {
                  setIdentifier(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                  if (fieldError) setFieldError(null);
                }}
                placeholder="ten@shop.vn hoặc 0901234567"
                aria-invalid={Boolean(fieldError)}
                aria-describedby={fieldError ? 'forgot-identifier-error' : undefined}
                className="modern-input h-11 pl-10 text-base!"
                autoFocus
              />
            </div>
            {fieldError && (
              <p
                id="forgot-identifier-error"
                role="alert"
                className="mt-1.5 text-xs font-semibold text-(--status-risk-text)"
              >
                {fieldError}
              </p>
            )}
          </div>
          <button
            type="submit"
            disabled={state === 'LOADING'}
            className={`btn-primary h-11 w-full justify-center ${focusRing}`}
          >
            {state === 'LOADING' ? (
              <span className="flex items-center gap-2">
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                Đang gửi…
              </span>
            ) : (
              'Gửi liên kết'
            )}
          </button>
        </form>
      )}
    </PasswordRecoveryFrame>
  );
};
