'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { stripResetTokenFromAddressBar } from './reset-token-url';
import { Lock, AlertCircle, CheckCircle2, Loader2, Eye, EyeOff, ChevronLeft } from 'lucide-react';

interface Props {
  onBackToLogin: () => void;
}
type ResetPasswordState =
  | 'VERIFYING'
  | 'VALID_TOKEN'
  | 'LOADING'
  | 'INVALID_TOKEN'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_USED'
  | 'SUCCESS'
  | 'FORBIDDEN'
  | 'ERROR';

function ResetPasswordLayout({ children, onBackToLogin }: React.PropsWithChildren<Props>) {
  return (
    <main className="auth-brand-panel relative isolate flex min-h-dvh flex-col px-5 py-8 sm:justify-center sm:py-12">
      <div aria-hidden="true" className="auth-brand-grid pointer-events-none absolute inset-0" />
      <div className="relative mx-auto w-full max-w-md">
        <div className="mb-5 flex items-center gap-2.5">
          <span
            aria-hidden="true"
            className="grid size-8 place-items-center rounded-lg bg-(--primary) text-sm font-bold text-white"
          >
            S
          </span>
          <span className="text-base font-bold text-white">Ship Dễ</span>
        </div>
        <div className="rounded-2xl border border-(--border-subtle) bg-(--bg-card) text-(--text-primary) shadow-xl">
          <div className="space-y-6 p-6 sm:p-8">
            <header className="border-b border-(--border-subtle) pb-4">
              <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Đặt lại mật khẩu</h1>
            </header>
            {children}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-x-5 rounded-b-2xl border-t border-(--border-subtle) bg-slate-50 px-4 py-2 text-sm">
            <Link
              href="/forgot-password"
              className="inline-flex min-h-11 items-center rounded-md font-semibold text-(--primary) hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--primary)"
            >
              Yêu cầu liên kết mới
            </Link>
            <button
              type="button"
              onClick={onBackToLogin}
              className="inline-flex min-h-11 cursor-pointer items-center rounded-md font-semibold text-slate-700 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--primary)"
            >
              Quay lại đăng nhập
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}

export const ResetPasswordView: React.FC<Props> = ({ onBackToLogin }) => {
  const { verifyResetToken, resetPassword } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  // Read once: the token stays in memory after it is removed from the address bar below.
  const [tokenFromUrl] = useState(() => searchParams.get('token') || '');

  useEffect(() => {
    if (tokenFromUrl) stripResetTokenFromAddressBar(window);
  }, [tokenFromUrl]);

  const [state, setState] = useState<ResetPasswordState>('VERIFYING');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Array<{ field: string; message: string }>>([]);
  const [identifier, setIdentifier] = useState<string | null>(null);
  const [channel, setChannel] = useState<string | null>(null);
  const [passwordStrength, setPasswordStrength] = useState(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Verify token on mount
  useEffect(() => {
    if (!tokenFromUrl) {
      // A link with no token can be answered without asking the server, so this
      // one state is set straight away. Same exemption and reason as
      // ShipmentListTab, ThreeLedgersTab and AuthContext.
      // eslint-disable-next-line react-hooks/set-state-in-effect -- no token to verify
      setState('INVALID_TOKEN');
      return;
    }
    const verify = async () => {
      setState('VERIFYING');
      setErrorMessage(null);
      setFieldErrors([]);
      try {
        const res = await verifyResetToken(tokenFromUrl);
        if (!res.success) {
          if (res.code === 'TOKEN_EXPIRED') {
            setState('TOKEN_EXPIRED');
          } else if (res.code === 'TOKEN_ALREADY_USED') {
            setState('TOKEN_USED');
          } else if (res.code === 'FORBIDDEN') {
            setState('FORBIDDEN');
          } else {
            setState('INVALID_TOKEN');
          }
          setErrorMessage(res.error || 'Liên kết không hợp lệ.');
          return;
        }
        setState('VALID_TOKEN');
        setIdentifier(res.data?.identifier || null);
        setChannel(res.data?.channel || null);
      } catch {
        setState('ERROR');
        setErrorMessage('Mất kết nối máy chủ. Kiểm tra mạng rồi mở lại liên kết.');
      }
    };
    verify();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- verifyResetToken is stable from context
  }, [tokenFromUrl]);

  const handlePasswordChange = (val: string) => {
    setPassword(val);
    let strength = 0;
    if (val.length >= 6) strength++;
    if (val.length >= 10) strength++;
    if (/[A-Z]/.test(val)) strength++;
    if (/[0-9]/.test(val)) strength++;
    if (/[^A-Za-z0-9]/.test(val)) strength++;
    setPasswordStrength(strength);
    setFieldErrors((prev) =>
      prev.filter((f) => f.field !== 'newPassword' && f.field !== 'password')
    );
    setErrorMessage(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setFieldErrors([]);

    if (password !== passwordConfirm) {
      setFieldErrors([
        { field: 'newPassword', message: 'Hai mật khẩu chưa khớp. Nhập lại ô xác nhận.' },
      ]);
      return;
    }

    setState('LOADING');
    try {
      const res = await resetPassword({
        token: tokenFromUrl,
        password,
        password_confirm: passwordConfirm,
      });
      if (!res.success) {
        if (res.code === 'TOKEN_EXPIRED') {
          setState('TOKEN_EXPIRED');
          setErrorMessage(res.error || null);
        } else if (res.code === 'TOKEN_ALREADY_USED') {
          setState('TOKEN_USED');
          setErrorMessage(res.error || null);
        } else if (res.code === 'FORBIDDEN') {
          setState('FORBIDDEN');
          setErrorMessage(res.error || null);
        } else if (res.code === 'INVALID_TOKEN') {
          setState('INVALID_TOKEN');
          setErrorMessage(res.error || null);
          setFieldErrors(res.fields || []);
        } else if (res.code === 'VALIDATION_ERROR') {
          const mismatchField = res.fields?.find((f) => f.code === 'MISMATCH');
          if (mismatchField) {
            setState('VALID_TOKEN');
            setFieldErrors(res.fields || []);
          } else {
            setState('VALID_TOKEN');
            setFieldErrors(res.fields || []);
            setErrorMessage(res.error || 'Dữ liệu không hợp lệ');
          }
        } else {
          setState('ERROR');
          setErrorMessage(res.error || 'Chưa đặt lại được mật khẩu. Vui lòng thử lại.');
        }
        return;
      }
      setState('SUCCESS');
      timerRef.current = setTimeout(() => {
        onBackToLogin();
      }, 5000);
    } catch {
      setState('ERROR');
      setErrorMessage('Mất kết nối máy chủ. Kiểm tra mạng rồi bấm Đặt lại mật khẩu.');
    }
  };

  const handleBackToLogin = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    router.push('/');
  };

  const strengthLabels = ['Rất yếu', 'Yếu', 'Trung bình', 'Mạnh', 'Rất mạnh'];
  const formErrors =
    fieldErrors.length > 0
      ? fieldErrors.map((fe) => fe.message)
      : errorMessage
        ? [errorMessage]
        : [];
  const hasPasswordError =
    formErrors.length > 0 &&
    (fieldErrors.length === 0 ||
      fieldErrors.some((fe) => fe.field === 'password' || fe.field === 'newPassword'));
  const hasConfirmError =
    formErrors.length > 0 &&
    (fieldErrors.length === 0 ||
      fieldErrors.some((fe) => fe.field === 'password_confirm' || fe.field === 'newPassword'));
  const formErrorId = 'reset-password-errors';

  return (
    <ResetPasswordLayout onBackToLogin={handleBackToLogin}>
      {state === 'VERIFYING' && (
        <div
          role="status"
          className="flex flex-col items-center justify-center py-8 space-y-4 animate-in fade-in"
        >
          <Loader2 className="w-10 h-10 border-4 border-[#c23807] border-t-transparent rounded-full animate-spin" />
          <span className="text-sm text-slate-600 font-medium">Đang xác minh liên kết...</span>
        </div>
      )}
      {state === 'ERROR' && (
        <div className="space-y-4 animate-in fade-in">
          <div
            role="alert"
            className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-semibold flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Không kết nối được</p>
              <p className="text-rose-700 mt-1">{errorMessage}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleBackToLogin}
            className="btn-secondary w-full justify-center text-sm py-3"
          >
            Quay lại đăng nhập
          </button>
        </div>
      )}
      {state === 'INVALID_TOKEN' && (
        <div className="space-y-4 animate-in fade-in">
          <div
            role="alert"
            className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-semibold flex items-start gap-2"
          >
            <Lock className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Liên kết không hợp lệ</p>
              <p className="text-rose-700 mt-1">
                {errorMessage || 'Liên kết đã được sử dụng hoặc không đúng định dạng.'}
              </p>
            </div>
          </div>
          {fieldErrors.length > 0 && (
            <div className="text-xs text-rose-700 space-y-1">
              {fieldErrors.map((fe, i) => (
                <p key={i}>{fe.message}</p>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={handleBackToLogin}
            className="btn-secondary w-full justify-center text-sm py-3"
          >
            Quay lại đăng nhập
          </button>
        </div>
      )}

      {state === 'TOKEN_EXPIRED' && (
        <div className="space-y-4 animate-in fade-in">
          <div
            role="alert"
            className="p-3.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl text-xs font-semibold flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Liên kết đã hết hạn</p>
              <p className="text-amber-700 mt-1">
                {errorMessage || 'Bấm Yêu cầu liên kết mới bên dưới.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleBackToLogin}
            className="btn-primary w-full justify-center text-sm py-3"
          >
            Quay lại đăng nhập
          </button>
        </div>
      )}
      {state === 'TOKEN_USED' && (
        <div className="space-y-4 animate-in fade-in">
          <div
            role="alert"
            className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-semibold flex items-start gap-2"
          >
            <Lock className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Liên kết đã được sử dụng</p>
              <p className="text-rose-700 mt-1">
                {errorMessage || 'Mật khẩu đã được thay đổi. Vui lòng đăng nhập.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleBackToLogin}
            className="btn-primary w-full justify-center text-sm py-3"
          >
            Đăng nhập
          </button>
        </div>
      )}
      {state === 'FORBIDDEN' && (
        <div className="space-y-4 animate-in fade-in">
          <div
            role="alert"
            className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-semibold flex items-start gap-2"
          >
            <Lock className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Tài khoản bị khóa</p>
              <p className="text-rose-700 mt-1">
                {errorMessage || 'Tài khoản này không thể đặt lại mật khẩu.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleBackToLogin}
            className="btn-secondary w-full justify-center text-sm py-3"
          >
            Quay lại đăng nhập
          </button>
        </div>
      )}

      {state === 'VALID_TOKEN' && (
        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div>
            <label
              htmlFor="reset-new-password"
              className="text-xs font-bold text-slate-700 block mb-1.5"
            >
              Mật khẩu mới
            </label>
            <div className="relative">
              <input
                id="reset-new-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={password}
                onChange={(e) => handlePasswordChange(e.target.value)}
                placeholder="Nhập mật khẩu mới"
                aria-invalid={hasPasswordError || undefined}
                aria-describedby={hasPasswordError ? formErrorId : undefined}
                className="modern-input pr-10 h-11 text-sm font-medium"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                title={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                className="absolute right-3 top-3 text-slate-400 hover:text-slate-600"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
          {passwordStrength > 0 && (
            <div className="space-y-1.5">
              <div className="flex gap-1">
                {[1, 2, 3, 4, 5].map((bar) => (
                  <div
                    key={bar}
                    className={`h-1.5 flex-1 rounded-full ${bar <= passwordStrength ? (passwordStrength <= 2 ? 'bg-red-500' : passwordStrength <= 3 ? 'bg-amber-500' : 'bg-emerald-500') : 'bg-slate-200'}`}
                  />
                ))}
              </div>
              <p className="text-[10px] text-slate-500 font-medium">
                Độ mạnh: {strengthLabels[passwordStrength - 1]}
              </p>
            </div>
          )}
          <div>
            <label
              htmlFor="reset-confirm-password"
              className="text-xs font-bold text-slate-700 block mb-1.5"
            >
              Xác nhận mật khẩu
            </label>
            <div className="relative">
              <input
                id="reset-confirm-password"
                type={showConfirm ? 'text' : 'password'}
                autoComplete="new-password"
                value={passwordConfirm}
                onChange={(e) => {
                  setPasswordConfirm(e.target.value);
                  setFieldErrors((prev) =>
                    prev.filter((f) => f.field !== 'newPassword' && f.field !== 'password_confirm')
                  );
                  setErrorMessage(null);
                }}
                placeholder="Nhập lại mật khẩu"
                aria-invalid={hasConfirmError || undefined}
                aria-describedby={hasConfirmError ? formErrorId : undefined}
                className="modern-input pr-10 h-11 text-sm font-medium"
              />
              <button
                type="button"
                onClick={() => setShowConfirm(!showConfirm)}
                aria-label={showConfirm ? 'Ẩn xác nhận mật khẩu' : 'Hiện xác nhận mật khẩu'}
                title={showConfirm ? 'Ẩn xác nhận mật khẩu' : 'Hiện xác nhận mật khẩu'}
                className="absolute right-3 top-3 text-slate-400 hover:text-slate-600"
              >
                {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>
          {formErrors.length > 0 && (
            <div id={formErrorId} role="alert" className="space-y-1.5">
              {formErrors.map((message, i) => (
                <div
                  key={i}
                  className="text-xs text-rose-700 font-semibold bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 animate-in fade-in"
                >
                  {message}
                </div>
              ))}
            </div>
          )}
          <button
            type="submit"
            disabled={!password || password.length < 8 || password !== passwordConfirm}
            className="btn-primary w-full justify-center text-sm py-3 font-bold disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Đặt lại mật khẩu
          </button>
        </form>
      )}

      {state === 'LOADING' && (
        <div
          role="status"
          className="flex flex-col items-center justify-center py-8 space-y-4 animate-in fade-in"
        >
          <Loader2 className="w-10 h-10 border-4 border-[#c23807] border-t-transparent rounded-full animate-spin" />
          <span className="text-sm text-slate-600 font-medium">Đang đặt lại mật khẩu...</span>
        </div>
      )}
      {state === 'SUCCESS' && (
        <div
          role="status"
          className="flex flex-col items-center justify-center py-4 space-y-4 animate-in fade-in"
        >
          <div className="w-14 h-14 rounded-full bg-emerald-100 flex items-center justify-center">
            <CheckCircle2 className="w-8 h-8 text-emerald-600" />
          </div>
          <div className="text-center space-y-1">
            <p className="text-sm font-bold text-slate-900">Đặt lại mật khẩu thành công</p>
            <p className="text-xs text-slate-500">Đăng nhập lại bằng mật khẩu mới.</p>
          </div>
          <button
            type="button"
            onClick={handleBackToLogin}
            className="btn-primary w-full justify-center text-sm py-3"
          >
            Quay lại đăng nhập
          </button>
        </div>
      )}
    </ResetPasswordLayout>
  );
};
