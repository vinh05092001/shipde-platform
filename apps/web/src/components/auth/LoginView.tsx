'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useAuth, AuthStatusBlock } from '@/context/AuthContext';
import {
  MFA_CHALLENGE_EXPIRED_NOTICE,
  MFA_CHALLENGE_EXPIRED_TITLE,
} from './mfa-challenge-terminal';
import { AuthLayout } from './AuthLayout';
import { loginErrorCopy, noteSignIn } from './landing';
import {
  Mail,
  Lock,
  ArrowRight as NavigationArrowRight,
  ArrowLeft as NavigationArrowLeft,
  Eye,
  EyeOff,
  CheckCircle2,
  TriangleAlert,
  Loader2,
  Smartphone,
  ShieldCheck,
  KeyRound,
} from 'lucide-react';

type LoginMode =
  | 'CREDENTIALS'
  | 'OTP_IDENTIFIER'
  | 'OTP_CODE'
  | 'MFA_CHALLENGE'
  | 'MFA_RECOVERY'
  | 'MFA_ENROLLMENT_NOTICE';

const RESEND_COOLDOWN_SECONDS = 60;
const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)';
const loginInput = 'modern-input h-11 pl-10 text-base!';
const accountInput = `${loginInput} placeholder:text-xs placeholder:tracking-tight sm:placeholder:text-sm sm:placeholder:tracking-normal`;

const STATUS_TITLE: Record<string, string> = {
  AUTH_PENDING_VERIFICATION: 'Tài khoản chưa xác thực',
  AUTH_ACCOUNT_SUSPENDED: 'Tài khoản đã bị tạm ngưng',
  AUTH_ACCOUNT_DISABLED: 'Tài khoản đã bị vô hiệu hóa',
  AUTH_INVITATION_PENDING: 'Lời mời chưa được chấp nhận',
};

// H1 per step, at most three words.
const MODE_TITLE: Record<LoginMode, string> = {
  CREDENTIALS: 'Đăng nhập',
  OTP_IDENTIFIER: 'Nhận mã OTP',
  OTP_CODE: 'Nhập mã OTP',
  MFA_CHALLENGE: 'Xác thực 2 lớp',
  MFA_RECOVERY: 'Mã dự phòng',
  MFA_ENROLLMENT_NOTICE: 'Bật xác thực 2 lớp',
};

const formatRetry = (seconds: number): string => {
  if (seconds >= 60) return `${Math.ceil(seconds / 60)} phút`;
  return `${seconds} giây`;
};

interface Props {
  onSwitchToRegister: () => void;
}

export const LoginView: React.FC<Props> = ({ onSwitchToRegister }) => {
  const {
    login,
    requestLoginOtp,
    verifyLoginOtp,
    resendVerification,
    verifyMfaChallenge,
    verifyMfaRecovery,
  } = useAuth();

  const [mode, setMode] = useState<LoginMode>('CREDENTIALS');
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<{
    account?: string;
    password?: string;
    otp?: string;
  } | null>(null);
  const [statusBlock, setStatusBlock] = useState<AuthStatusBlock | null>(null);
  const [otpChallenge, setOtpChallenge] = useState<{
    maskedIdentifier?: string;
    expiresIn?: number;
    resent?: boolean;
  } | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [resendBusy, setResendBusy] = useState(false);
  const requestInFlight = useRef(false);
  const accountRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const mfaCodeRef = useRef<HTMLInputElement>(null);
  const returningToCredentials = useRef(false);

  // MFA state
  const [mfaChallengeId, setMfaChallengeId] = useState<string | null>(null);
  const [mfaExpiresIn, setMfaExpiresIn] = useState<number | null>(null);
  const [mfaTotpCode, setMfaTotpCode] = useState('');
  const [mfaRecoveryCode, setMfaRecoveryCode] = useState('');
  const [mfaSetupToken, setMfaSetupToken] = useState<string | null>(null);
  // Terminal HTTP 410 MFA_CHALLENGE_EXPIRED: shown on the sign-in state, focus moves to it.
  const [challengeExpired, setChallengeExpired] = useState(false);
  const expiredNoticeRef = useRef<HTMLDivElement>(null);
  // The challenge the form currently answers; a late answer for an older one is ignored.
  const activeChallengeRef = useRef<string | null>(null);

  useEffect(() => {
    if (statusBlock) return;
    if (mode === 'OTP_IDENTIFIER') accountRef.current?.focus();
    if (mode === 'OTP_CODE') codeRef.current?.focus();
    if (mode !== 'CREDENTIALS') return;
    if (challengeExpired) expiredNoticeRef.current?.focus();
    else if (returningToCredentials.current) accountRef.current?.focus();
    returningToCredentials.current = false;
  }, [challengeExpired, mode, statusBlock]);

  useEffect(() => {
    if (resendCooldown <= 0) return undefined;
    const timer = setTimeout(() => setResendCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  const resetMessages = () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setChallengeExpired(false);
  };

  const changeAccount = (value: string) => {
    setAccount(value);
    if (value.trim() && fieldError?.account) {
      setFieldError((errors) => ({ ...errors, account: undefined }));
    }
  };

  // The ref also guards two submissions before React renders the disabled controls.
  const runRequest = async <T,>(request: () => Promise<T>, setBusy: (busy: boolean) => void) => {
    requestInFlight.current = true;
    setBusy(true);
    try {
      return await request();
    } finally {
      requestInFlight.current = false;
      setBusy(false);
    }
  };

  /**
   * The challenge can never succeed (HTTP 410 MFA_CHALLENGE_EXPIRED): drop it and the typed
   * secrets, keep the non-secret account, and return to the existing sign-in state.
   */
  const restartAfterTerminalChallenge = () => {
    activeChallengeRef.current = null;
    setMfaChallengeId(null);
    setMfaExpiresIn(null);
    setMfaTotpCode('');
    setMfaRecoveryCode('');
    setPassword('');
    setFieldError(null);
    setStatusBlock(null);
    setErrorMsg(null);
    setInfoMsg(null);
    setChallengeExpired(true);
    setMode('CREDENTIALS');
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading || requestInFlight.current) return;
    resetMessages();

    const nextField: { account?: string; password?: string } = {};
    if (!account.trim()) nextField.account = 'Nhập email hoặc số điện thoại đã đăng ký.';
    if (!password) nextField.password = 'Nhập mật khẩu của tài khoản.';
    if (nextField.account || nextField.password) {
      setFieldError(nextField);
      (nextField.account ? accountRef : passwordRef).current?.focus();
      return;
    }
    setFieldError(null);
    const res = await runRequest(() => login(account.trim(), password, rememberMe), setLoading);

    if (res.success) return noteSignIn(); // AuthContext applied the session.

    if (res.mfaRequired && res.challengeId) {
      activeChallengeRef.current = res.challengeId;
      setMfaChallengeId(res.challengeId);
      setMfaExpiresIn(res.expiresIn || 300);
      setMfaTotpCode('');
      setMode('MFA_CHALLENGE');
      return;
    }

    if (res.mfaEnrollmentRequired) {
      setMfaSetupToken(res.setupToken || null);
      setMode('MFA_ENROLLMENT_NOTICE');
      return;
    }

    if (res.statusBlock) {
      setStatusBlock(res.statusBlock);
      return;
    }
    if (res.code === 'RATE_LIMITED') {
      const retry = res.retryAfterSeconds
        ? ` (thử lại sau ${formatRetry(res.retryAfterSeconds)})`
        : '';
      setErrorMsg(`${res.error || 'Bạn đã thử đăng nhập quá nhiều lần.'}${retry}`);
      return;
    }
    setErrorMsg(
      loginErrorCopy(res.code, res.error || 'Chưa đăng nhập được. Kiểm tra tài khoản rồi thử lại.')
    );
    if (res.code === 'INVALID_CREDENTIALS') {
      setPassword('');
      passwordRef.current?.focus();
    }
  };

  const handleStartOtp = () => {
    if (loading || requestInFlight.current) return;
    resetMessages();
    setStatusBlock(null);
    setFieldError(null);
    setOtpCode('');
    setMode('OTP_IDENTIFIER');
  };

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (requestInFlight.current) return;
    resetMessages();

    if (!account.trim()) {
      setFieldError({ account: 'Nhập email hoặc số điện thoại đã đăng ký.' });
      accountRef.current?.focus();
      return;
    }
    setFieldError(null);
    const res = await runRequest(() => requestLoginOtp(account.trim()), setLoading);

    if (res.success) {
      setOtpChallenge({
        maskedIdentifier: res.maskedIdentifier,
        expiresIn: res.expiresIn,
      });
      setOtpCode('');
      setResendCooldown(RESEND_COOLDOWN_SECONDS);
      setMode('OTP_CODE');
      return;
    }
    if (res.code === 'AUTH_OTP_LOGIN_DISABLED') {
      setErrorMsg(loginErrorCopy(res.code, res.error || ''));
      return;
    }
    if (res.code === 'RATE_LIMITED') {
      const retry = res.retryAfterSeconds
        ? ` (thử lại sau ${formatRetry(res.retryAfterSeconds)})`
        : '';
      setErrorMsg(`${res.error || 'Bạn đã yêu cầu mã OTP quá nhiều lần.'}${retry}`);
      return;
    }
    setErrorMsg(
      loginErrorCopy(res.code, res.error || 'Chưa gửi được mã OTP. Bấm Gửi mã để thử lại.')
    );
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (requestInFlight.current) return;
    resetMessages();

    if (!/^\d{6}$/.test(otpCode.trim())) {
      setFieldError({ otp: 'Nhập đủ 6 chữ số của mã OTP.' });
      codeRef.current?.focus();
      return;
    }
    setFieldError(null);
    const res = await runRequest(() => verifyLoginOtp(account.trim(), otpCode.trim()), setLoading);

    if (res.success) return noteSignIn(); // AuthContext applied the session.

    if (res.mfaRequired && res.challengeId) {
      activeChallengeRef.current = res.challengeId;
      setMfaChallengeId(res.challengeId);
      setMfaExpiresIn(res.expiresIn || 300);
      setMfaTotpCode('');
      setMode('MFA_CHALLENGE');
      return;
    }

    if (res.mfaEnrollmentRequired) {
      setMfaSetupToken(res.setupToken || null);
      setMode('MFA_ENROLLMENT_NOTICE');
      return;
    }

    if (res.statusBlock) {
      setStatusBlock(res.statusBlock);
      return;
    }
    if (
      res.code === 'OTP_ALREADY_CONSUMED' ||
      res.code === 'OTP_EXPIRED' ||
      res.code === 'OTP_MAX_ATTEMPTS_EXCEEDED'
    ) {
      setErrorMsg(res.error || 'Mã OTP đã hết hiệu lực. Bấm Gửi lại mã để nhận mã mới.');
      return;
    }
    setFieldError({ otp: res.error || 'Mã OTP không đúng. Kiểm tra mã mới nhất rồi nhập lại.' });
    codeRef.current?.focus();
  };

  const handleVerifyMfaChallenge = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();

    if (!/^\d{6}$/.test(mfaTotpCode.trim())) {
      setFieldError({ otp: 'Nhập đủ 6 chữ số trong ứng dụng xác thực.' });
      mfaCodeRef.current?.focus();
      return;
    }
    if (!mfaChallengeId) {
      setErrorMsg('Phiên xác thực đã hết hạn. Đăng nhập lại để nhận phiên mới.');
      setMode('CREDENTIALS');
      return;
    }

    setFieldError(null);
    setLoading(true);
    const res = await verifyMfaChallenge(mfaChallengeId, mfaTotpCode.trim());
    setLoading(false);

    if (res.success) return noteSignIn();

    if (res.challengeTerminal) {
      // A late answer for a challenge the user already left must not end a newer one.
      if (activeChallengeRef.current === mfaChallengeId) restartAfterTerminalChallenge();
      return;
    }
    if (res.code === 'RATE_LIMITED') {
      const retry = res.retryAfterSeconds
        ? ` (thử lại sau ${formatRetry(res.retryAfterSeconds)})`
        : '';
      setErrorMsg(`${res.error || 'Bạn đã thử xác thực quá nhiều lần.'}${retry}`);
      return;
    }
    if (
      res.code === 'CHALLENGE_EXPIRED' ||
      res.code === 'CHALLENGE_CONSUMED' ||
      res.code === 'CHALLENGE_INVALIDATED'
    ) {
      setErrorMsg('Phiên xác thực đã hết hạn. Đăng nhập lại để nhận phiên mới.');
      setMode('CREDENTIALS');
      return;
    }

    setFieldError({ otp: res.error || 'Mã không đúng. Nhập mã đang hiện trong ứng dụng.' });
    mfaCodeRef.current?.focus();
  };

  const handleVerifyMfaRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();

    const cleanCode = mfaRecoveryCode.trim().toUpperCase();
    if (!cleanCode) {
      setFieldError({ otp: 'Nhập một mã dự phòng bạn đã lưu.' });
      mfaCodeRef.current?.focus();
      return;
    }
    if (!mfaChallengeId) {
      setErrorMsg('Phiên xác thực đã hết hạn. Đăng nhập lại để nhận phiên mới.');
      setMode('CREDENTIALS');
      return;
    }

    setFieldError(null);
    setLoading(true);
    const res = await verifyMfaRecovery(mfaChallengeId, cleanCode);
    setLoading(false);

    if (res.success) return noteSignIn();

    if (res.challengeTerminal) {
      if (activeChallengeRef.current === mfaChallengeId) restartAfterTerminalChallenge();
      return;
    }
    if (res.code === 'RATE_LIMITED') {
      const retry = res.retryAfterSeconds
        ? ` (thử lại sau ${formatRetry(res.retryAfterSeconds)})`
        : '';
      setErrorMsg(`${res.error || 'Bạn đã thử xác thực quá nhiều lần.'}${retry}`);
      return;
    }
    if (
      res.code === 'CHALLENGE_EXPIRED' ||
      res.code === 'CHALLENGE_CONSUMED' ||
      res.code === 'CHALLENGE_INVALIDATED'
    ) {
      setErrorMsg('Phiên xác thực đã hết hạn. Đăng nhập lại để nhận phiên mới.');
      setMode('CREDENTIALS');
      return;
    }

    setFieldError({ otp: res.error || 'Mã dự phòng sai hoặc đã dùng. Thử một mã khác.' });
    mfaCodeRef.current?.focus();
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0 || requestInFlight.current) return;
    resetMessages();
    const res = await runRequest(() => requestLoginOtp(account.trim()), setResendBusy);

    if (res.success) {
      setResendCooldown(RESEND_COOLDOWN_SECONDS);
      setOtpChallenge({
        maskedIdentifier: res.maskedIdentifier ?? otpChallenge?.maskedIdentifier,
        expiresIn: res.expiresIn,
        resent: true,
      });
      setFieldError(null);
      setOtpCode('');
      codeRef.current?.focus();
      return;
    }
    if (res.code === 'RATE_LIMITED') {
      setResendCooldown(res.retryAfterSeconds || RESEND_COOLDOWN_SECONDS);
      setErrorMsg(res.error || 'Vui lòng đợi trước khi yêu cầu mã mới.');
      return;
    }
    setErrorMsg(res.error || 'Chưa gửi được mã mới. Đợi giây lát rồi bấm Gửi lại mã.');
  };

  const handleResendVerification = async () => {
    if (requestInFlight.current) return;
    resetMessages();
    const res = await runRequest(() => resendVerification(account.trim(), 'email'), setResendBusy);

    if (res.success) {
      setInfoMsg(`Đã gửi lại liên kết xác thực đến ${account.trim()}.`);
      return;
    }
    setErrorMsg(res.error || 'Chưa gửi được email xác thực. Đợi giây lát rồi thử lại.');
  };

  const handleBackToCredentials = () => {
    if (requestInFlight.current) return;
    returningToCredentials.current = true;
    resetMessages();
    setStatusBlock(null);
    setFieldError(null);
    setMfaTotpCode('');
    setMfaRecoveryCode('');
    // Leaving the challenge abandons it: an answer still in flight must not act on this form.
    activeChallengeRef.current = null;
    setMode('CREDENTIALS');
  };

  const methodLocked = resendBusy || (loading && !mode.startsWith('MFA_'));
  const title = statusBlock ? 'Đăng nhập' : MODE_TITLE[mode];

  return (
    <AuthLayout
      title={title}
      footer={
        <>
          Chưa có tài khoản?{' '}
          <button
            type="button"
            onClick={onSwitchToRegister}
            disabled={methodLocked}
            className={`rounded-sm text-(--primary) font-bold hover:underline disabled:opacity-50 ${focusRing}`}
          >
            Đăng ký tài khoản mới
          </button>
        </>
      }
    >
      {statusBlock ? (
        <div className="space-y-4 text-center" data-testid="login-status-block">
          <div
            className={`w-12 h-12 rounded-2xl mx-auto flex items-center justify-center ${
              statusBlock.code === 'AUTH_ACCOUNT_SUSPENDED' ||
              statusBlock.code === 'AUTH_ACCOUNT_DISABLED'
                ? 'bg-rose-50 text-rose-600'
                : 'bg-amber-50 text-amber-600'
            }`}
          >
            <TriangleAlert className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-bold text-slate-900">
              {STATUS_TITLE[statusBlock.code] || 'Không thể đăng nhập'}
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              {statusBlock.message || 'Tài khoản của bạn hiện không thể đăng nhập.'}
            </p>
            {statusBlock.nextAction && (
              <p className="text-xs text-slate-500 leading-relaxed">{statusBlock.nextAction}</p>
            )}
          </div>
          {statusBlock.code === 'AUTH_PENDING_VERIFICATION' && (
            <button
              type="button"
              onClick={handleResendVerification}
              disabled={resendBusy}
              className="btn-primary w-full justify-center text-sm py-3 font-bold"
            >
              {resendBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Gửi lại email xác thực'}
            </button>
          )}
          <button
            type="button"
            onClick={handleBackToCredentials}
            disabled={resendBusy}
            className="text-xs text-slate-500 font-semibold hover:text-slate-700 hover:underline"
          >
            Quay lại đăng nhập
          </button>
        </div>
      ) : (
        <>
          {challengeExpired && (
            <div
              ref={expiredNoticeRef}
              role="alert"
              tabIndex={-1}
              className="p-3.5 bg-amber-50 border border-amber-300 text-amber-950 rounded-xl text-xs flex items-start gap-2 outline-none focus:ring-2 focus:ring-(--border-focus)"
              data-testid="login-mfa-expired"
            >
              <TriangleAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-0.5">
                <p className="font-bold">{MFA_CHALLENGE_EXPIRED_TITLE}</p>
                <p className="leading-relaxed">{MFA_CHALLENGE_EXPIRED_NOTICE}</p>
              </div>
            </div>
          )}

          {errorMsg && (
            <div
              className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-semibold flex items-start gap-2"
              role="alert"
              data-testid="login-error"
            >
              <TriangleAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {infoMsg && (
            <div
              className="p-3.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-semibold flex items-start gap-2"
              role="status"
              data-testid="login-info"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{infoMsg}</span>
            </div>
          )}

          {mode === 'CREDENTIALS' && (
            <>
              <form onSubmit={handlePasswordLogin} className="grid gap-3.5 text-sm">
                <div>
                  <label
                    htmlFor="login-account"
                    className="text-sm font-semibold text-slate-800 block mb-1.5"
                  >
                    Email hoặc SĐT
                  </label>
                  <div className="relative">
                    <Mail
                      className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5"
                      aria-hidden="true"
                    />
                    <input
                      id="login-account"
                      ref={accountRef}
                      name="username"
                      type="text"
                      value={account}
                      onChange={(e) => changeAccount(e.target.value)}
                      placeholder="email@cuahang.vn hoặc 09xx.xxx.xxx"
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                      readOnly={loading}
                      aria-invalid={Boolean(fieldError?.account)}
                      aria-describedby={fieldError?.account ? 'login-account-error' : undefined}
                      className={accountInput}
                    />
                  </div>
                  {fieldError?.account && (
                    <p
                      id="login-account-error"
                      role="alert"
                      className="text-xs text-rose-700 font-semibold mt-1.5"
                    >
                      {fieldError.account}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="login-password"
                    className="mb-1.5 block font-semibold text-slate-800"
                  >
                    Mật khẩu
                  </label>
                  <div className="relative">
                    <Lock
                      className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5"
                      aria-hidden="true"
                    />
                    <input
                      id="login-password"
                      ref={passwordRef}
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (e.target.value && fieldError?.password) {
                          setFieldError((errors) => ({ ...errors, password: undefined }));
                        }
                      }}
                      placeholder="••••••••"
                      autoComplete="current-password"
                      readOnly={loading}
                      aria-invalid={Boolean(fieldError?.password)}
                      aria-describedby={fieldError?.password ? 'login-password-error' : undefined}
                      className={`${loginInput} pr-20`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                      aria-controls="login-password"
                      className={`absolute inset-y-0 right-0 flex w-18 items-center justify-center gap-1 rounded-lg text-xs font-semibold text-slate-700 hover:text-(--primary) ${focusRing}`}
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                      {showPassword ? 'Ẩn' : 'Hiện'}
                    </button>
                  </div>
                  {fieldError?.password && (
                    <p
                      id="login-password-error"
                      role="alert"
                      className="text-xs text-rose-700 font-semibold mt-1.5"
                    >
                      {fieldError.password}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-x-2">
                  <label className="flex min-h-8 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      disabled={loading}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      className={`size-4 rounded accent-(--primary) ${focusRing}`}
                    />
                    <span className="text-sm text-slate-700 font-medium">Ghi nhớ đăng nhập</span>
                  </label>
                  <Link
                    href="/forgot-password"
                    aria-disabled={loading || undefined}
                    onClick={(event) => {
                      if (requestInFlight.current) event.preventDefault();
                    }}
                    className={`inline-flex min-h-8 items-center rounded-sm font-semibold text-(--primary) hover:underline aria-disabled:opacity-50 ${focusRing}`}
                  >
                    Quên mật khẩu?
                  </Link>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className={`btn-primary h-11 w-full justify-center ${focusRing}`}
                >
                  {loading ? (
                    <span className="flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Đang đăng nhập...
                    </span>
                  ) : (
                    <>
                      <span>Đăng nhập</span>
                      <NavigationArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </form>

              <div className="border-t border-(--border-subtle) pt-4">
                <button
                  type="button"
                  onClick={handleStartOtp}
                  disabled={methodLocked}
                  className={`flex min-h-12 w-full items-center gap-2 rounded-xl border border-(--border-subtle) px-2.5 py-1.5 text-left text-sm font-semibold text-slate-800 hover:border-(--primary-border) hover:bg-(--primary-subtle) disabled:opacity-50 ${focusRing}`}
                >
                  <span
                    className="grid size-7 shrink-0 place-items-center rounded-lg bg-(--primary-subtle) text-(--primary)"
                    aria-hidden="true"
                  >
                    <Smartphone className="size-4" />
                  </span>
                  <span className="flex-1">Đăng nhập bằng mã OTP</span>
                  <NavigationArrowRight
                    className="size-4 shrink-0 text-slate-500"
                    aria-hidden="true"
                  />
                </button>
              </div>
            </>
          )}

          {mode === 'OTP_IDENTIFIER' && (
            <form onSubmit={handleRequestOtp} className="grid gap-4 text-sm">
              <div>
                <label
                  htmlFor="login-otp-account"
                  className="text-sm font-semibold text-slate-800 block mb-1.5"
                >
                  Email hoặc SĐT
                </label>
                <div className="relative">
                  <Mail
                    className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5"
                    aria-hidden="true"
                  />
                  <input
                    id="login-otp-account"
                    ref={accountRef}
                    name="username"
                    type="text"
                    value={account}
                    onChange={(e) => changeAccount(e.target.value)}
                    placeholder="email@cuahang.vn hoặc 09xx.xxx.xxx"
                    autoComplete="username"
                    autoCapitalize="none"
                    spellCheck={false}
                    readOnly={loading}
                    aria-invalid={Boolean(fieldError?.account)}
                    aria-describedby={fieldError?.account ? 'login-otp-account-error' : undefined}
                    className={accountInput}
                  />
                </div>
                {fieldError?.account && (
                  <p
                    id="login-otp-account-error"
                    role="alert"
                    className="text-xs text-rose-700 font-semibold mt-1.5"
                  >
                    {fieldError.account}
                  </p>
                )}
              </div>
              <button
                type="submit"
                disabled={loading}
                className={`btn-primary h-11 w-full justify-center ${focusRing}`}
              >
                {loading ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Đang gửi mã…
                  </span>
                ) : (
                  'Gửi mã'
                )}
              </button>
              <button
                type="button"
                onClick={handleBackToCredentials}
                disabled={methodLocked}
                className={`flex min-h-9 items-center justify-center gap-1.5 rounded-md text-sm font-semibold text-slate-600 hover:underline disabled:opacity-50 ${focusRing}`}
              >
                <NavigationArrowLeft className="w-3.5 h-3.5" />
                Đăng nhập bằng mật khẩu
              </button>
            </form>
          )}

          {mode === 'OTP_CODE' && (
            <form onSubmit={handleVerifyOtp} className="grid gap-4 text-sm">
              <p
                id="login-otp-delivery"
                role="status"
                className="rounded-e-lg border-s-2 border-(--primary) bg-(--primary-subtle) px-3 py-2.5 leading-relaxed text-slate-700"
              >
                {otpChallenge?.resent ? 'Kiểm tra mã mới tại' : 'Kiểm tra mã tại'}{' '}
                <strong className="break-all font-semibold text-slate-900">
                  {otpChallenge?.maskedIdentifier || 'kênh đã xác thực của bạn'}
                </strong>
                .
                {otpChallenge?.expiresIn
                  ? ` Mã có hiệu lực ${formatRetry(otpChallenge.expiresIn)}.`
                  : ''}
              </p>
              <div>
                <label
                  htmlFor="login-otp-code"
                  className="mb-1.5 block font-semibold text-slate-800"
                >
                  Mã OTP
                </label>
                <div className="relative">
                  <Lock
                    className="absolute left-3.5 top-3.5 size-4 text-slate-500"
                    aria-hidden="true"
                  />
                  <input
                    id="login-otp-code"
                    name="otp"
                    ref={codeRef}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={otpCode}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, '').slice(0, 6);
                      setOtpCode(digits);
                      if (digits.length === 6 && fieldError?.otp) setFieldError(null);
                    }}
                    readOnly={methodLocked}
                    aria-invalid={Boolean(fieldError?.otp)}
                    aria-describedby={
                      fieldError?.otp ? 'login-otp-code-error' : 'login-otp-delivery'
                    }
                    placeholder="••••••"
                    className={`${loginInput} font-mono tracking-widest`}
                  />
                </div>
                {fieldError?.otp && (
                  <p
                    id="login-otp-code-error"
                    role="alert"
                    className="mt-1.5 text-xs font-semibold text-rose-700"
                  >
                    {fieldError.otp}
                  </p>
                )}
              </div>
              <button
                type="submit"
                disabled={methodLocked}
                className={`btn-primary h-11 w-full justify-center ${focusRing}`}
              >
                {loading ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Đang xác thực…
                  </span>
                ) : (
                  <>
                    <span>Xác nhận mã</span>
                    <NavigationArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <button
                  type="button"
                  onClick={handleResendOtp}
                  disabled={methodLocked || resendCooldown > 0}
                  className={`min-h-9 rounded-sm text-sm font-semibold text-(--primary) hover:underline disabled:text-slate-500 disabled:no-underline ${focusRing}`}
                >
                  {resendBusy
                    ? 'Đang gửi lại...'
                    : resendCooldown > 0
                      ? `Gửi lại sau ${resendCooldown} giây`
                      : 'Gửi lại mã'}
                </button>
                <button
                  type="button"
                  onClick={handleStartOtp}
                  disabled={methodLocked}
                  className={`inline-flex min-h-9 items-center gap-1.5 rounded-sm text-sm font-semibold text-slate-600 hover:underline disabled:opacity-50 ${focusRing}`}
                >
                  <NavigationArrowLeft className="size-3.5" aria-hidden="true" />
                  Đổi tài khoản
                </button>
              </div>
            </form>
          )}

          {(mode === 'MFA_CHALLENGE' || mode === 'MFA_RECOVERY') && (
            <form
              key={mode}
              onSubmit={
                mode === 'MFA_CHALLENGE' ? handleVerifyMfaChallenge : handleVerifyMfaRecovery
              }
              className="grid gap-4 text-sm"
              data-testid={mode === 'MFA_CHALLENGE' ? 'mfa-challenge-form' : 'mfa-recovery-form'}
            >
              <div>
                <label
                  htmlFor={mode === 'MFA_CHALLENGE' ? 'mfa-totp-code' : 'mfa-recovery-code'}
                  className="mb-1.5 flex items-center gap-1.5 font-semibold text-slate-800"
                >
                  {mode === 'MFA_CHALLENGE' ? 'Mã 6 số' : 'Mã dự phòng'}
                  <span
                    className="text-slate-500"
                    title={
                      mode === 'MFA_CHALLENGE'
                        ? 'Mã trong ứng dụng xác thực (Google, Microsoft Authenticator).'
                        : 'Một mã khôi phục đã lưu khi bật 2 lớp. Mỗi mã dùng một lần.'
                    }
                  >
                    <ShieldCheck className="size-4" aria-hidden="true" />
                  </span>
                </label>
                <div className="relative">
                  {mode === 'MFA_CHALLENGE' ? (
                    <Lock
                      className="absolute left-3.5 top-3.5 size-4 text-slate-500"
                      aria-hidden="true"
                    />
                  ) : (
                    <KeyRound
                      className="absolute left-3.5 top-3.5 size-4 text-slate-500"
                      aria-hidden="true"
                    />
                  )}
                  {mode === 'MFA_CHALLENGE' ? (
                    <input
                      id="mfa-totp-code"
                      ref={mfaCodeRef}
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={mfaTotpCode}
                      onChange={(e) =>
                        setMfaTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                      }
                      placeholder="••••••"
                      autoFocus
                      aria-invalid={Boolean(fieldError?.otp)}
                      aria-describedby={fieldError?.otp ? 'mfa-code-error' : undefined}
                      className={`${loginInput} font-mono tracking-[0.4em]`}
                    />
                  ) : (
                    <input
                      id="mfa-recovery-code"
                      ref={mfaCodeRef}
                      type="text"
                      autoCapitalize="characters"
                      autoComplete="off"
                      value={mfaRecoveryCode}
                      onChange={(e) => setMfaRecoveryCode(e.target.value.toUpperCase())}
                      placeholder="XXXX-XXXX-XXXX-XXXX"
                      autoFocus
                      aria-invalid={Boolean(fieldError?.otp)}
                      aria-describedby={fieldError?.otp ? 'mfa-code-error' : undefined}
                      className={`${loginInput} font-mono tracking-wider uppercase`}
                    />
                  )}
                </div>
                {fieldError?.otp && (
                  <p
                    id="mfa-code-error"
                    role="alert"
                    className="mt-1.5 text-xs font-semibold text-rose-700"
                  >
                    {fieldError.otp}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={loading}
                className={`btn-primary h-11 w-full justify-center ${focusRing}`}
              >
                {loading ? (
                  <span className="flex items-center gap-2">
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                    Đang xác thực…
                  </span>
                ) : (
                  <>
                    <span>Xác nhận mã</span>
                    <NavigationArrowRight className="size-4" aria-hidden="true" />
                  </>
                )}
              </button>

              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <button
                  type="button"
                  onClick={() => {
                    resetMessages();
                    setFieldError(null);
                    setMode(mode === 'MFA_CHALLENGE' ? 'MFA_RECOVERY' : 'MFA_CHALLENGE');
                  }}
                  className={`min-h-9 rounded-sm font-semibold text-(--primary) hover:underline ${focusRing}`}
                >
                  {mode === 'MFA_CHALLENGE' ? 'Dùng mã dự phòng' : 'Dùng ứng dụng xác thực'}
                </button>
                <button
                  type="button"
                  onClick={handleBackToCredentials}
                  className={`inline-flex min-h-9 items-center gap-1.5 rounded-sm font-semibold text-slate-600 hover:underline ${focusRing}`}
                >
                  <NavigationArrowLeft className="size-3.5" aria-hidden="true" />
                  Đổi tài khoản
                </button>
              </div>
            </form>
          )}

          {mode === 'MFA_ENROLLMENT_NOTICE' && (
            <div className="grid gap-4 text-center" data-testid="mfa-enrollment-notice">
              <div className="mx-auto grid size-12 place-items-center rounded-2xl bg-amber-50 text-amber-600">
                <ShieldCheck className="size-6" aria-hidden="true" />
              </div>
              <p className="text-sm text-slate-700">Vai trò của bạn cần xác thực 2 lớp.</p>
              <Link
                href="/settings/security"
                className={`btn-primary h-11 w-full justify-center ${focusRing}`}
              >
                <span>Bật xác thực 2 lớp</span>
                <NavigationArrowRight className="size-4" aria-hidden="true" />
              </Link>
              <button
                type="button"
                onClick={handleBackToCredentials}
                className={`mx-auto min-h-9 rounded-sm text-sm font-semibold text-slate-600 hover:underline ${focusRing}`}
              >
                Quay lại đăng nhập
              </button>
            </div>
          )}
        </>
      )}
    </AuthLayout>
  );
};
