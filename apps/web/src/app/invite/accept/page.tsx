'use client';

import React, { useState, useEffect, Suspense, useCallback, useRef } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Check,
  CheckCircle2,
  Circle,
  AlertCircle,
  Loader2,
  Lock,
  User,
  Shield,
  Building2,
  Store,
  Warehouse,
  ArrowRight,
  Eye,
  EyeOff,
  RefreshCw,
  X,
} from 'lucide-react';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

function PasswordRuleIcon({ met }: { met: boolean }) {
  const Icon = met ? Check : Circle;
  return (
    <>
      <Icon aria-hidden="true" className="size-3 shrink-0" />
      <span className="sr-only">{met ? 'Đạt' : 'Chưa đạt'}: </span>
    </>
  );
}

export interface PasswordValidationRules {
  length: boolean;
  upper: boolean;
  lower: boolean;
  digit: boolean;
  special: boolean;
  match: boolean;
  isValid: boolean;
}

export function validateAcceptPassword(
  password: string,
  passwordConfirm: string
): PasswordValidationRules {
  const length = Boolean(password && password.length >= 8 && password.length <= 128);
  const upper = /[A-Z]/.test(password);
  const lower = /[a-z]/.test(password);
  const digit = /[0-9]/.test(password);
  const special = /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(password);
  const match = Boolean(password && password === passwordConfirm);
  const isValid = length && upper && lower && digit && special && match;
  return { length, upper, lower, digit, special, match, isValid };
}

export function canRetryAcceptVerification(
  token?: string | null,
  verifyError?: string | null
): boolean {
  return Boolean(token && verifyError);
}

export function extractInvitationToken(params: {
  hash?: string | null;
  searchToken?: string | null;
}): string | null {
  // AC-USR-01-18 / SECURITY-NFR / BR-INV-02: Honor ONLY the URL fragment (#token=...).
  // Query parameters are deliberately ignored to prevent token leakage in web server access logs,
  // document requests, and Referer headers.
  const hash = (params.hash || '').replace(/^#/, '');
  if (hash) {
    if (hash.startsWith('token=')) {
      return decodeURIComponent(hash.slice('token='.length));
    }
    const search = new URLSearchParams(hash);
    const tok = search.get('token');
    if (tok) return tok;
    if (!hash.includes('=')) return hash;
  }
  return null;
}

export function stripTokenFromAddressBar(windowObj?: {
  history?: { replaceState: (data: any, unused: string, url?: string | URL | null) => void };
  location?: { pathname: string };
}) {
  if (windowObj?.history?.replaceState && windowObj?.location?.pathname) {
    windowObj.history.replaceState(null, '', windowObj.location.pathname);
  }
}

/**
 * Resolves invitation token keeping in-memory reference across React Strict Mode remounts (Round 10 Finding 4).
 * If the token has already been extracted into memory/ref before the URL hash was stripped,
 * keeps the resolved token and avoids re-triggering strip or falsy empty-hash errors.
 */
export function resolveTokenWithMemoryFallback(params: {
  rawHash: string | null;
  memoryToken: string | null;
}): { token: string | null; shouldStrip: boolean } {
  if (params.memoryToken) {
    return { token: params.memoryToken, shouldStrip: false };
  }
  const resolved = extractInvitationToken({ hash: params.rawHash });
  return { token: resolved, shouldStrip: Boolean(resolved) };
}

export type AcceptInviteUIState = 'verifying' | 'verify_error' | 'submitting' | 'success' | 'form';

export function resolveAcceptInviteUIState(params: {
  verifying: boolean;
  verifyError: string | null;
  submitting: boolean;
  success: boolean;
  hasInvitation: boolean;
}): AcceptInviteUIState {
  if (params.verifying) return 'verifying';
  if (params.verifyError) return 'verify_error';
  if (params.success) return 'success';
  if (params.submitting) return 'submitting';
  if (params.hasInvitation) return 'form';
  return 'verifying';
}

interface InvitationDetails {
  valid: boolean;
  tenant_name: string;
  role: string;
  identifier: string;
  store_scopes?: string[];
  warehouse_scopes?: string[];
}

function scopeSummary(scopes: readonly string[], singular: string): string {
  return scopes.includes('*') ? `Tất cả ${singular}` : `${new Set(scopes).size} ${singular}`;
}

function AcceptInvitationContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);

  const [verifying, setVerifying] = useState(true);
  const [invitation, setInvitation] = useState<InvitationDetails | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // Form state
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [success, setSuccess] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const submitAlertRef = useRef<HTMLDivElement>(null);
  const focusSubmitError = useRef(false);

  useEffect(() => {
    if (submitting || !focusSubmitError.current) return;
    focusSubmitError.current = false;
    const invalidField = formRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]');
    (invalidField ?? submitAlertRef.current)?.focus();
  });

  const verifyToken = useCallback(async (tok: string) => {
    setVerifying(true);
    setVerifyError(null);
    try {
      // Token travels in the POST body, never in the API URL (SECURITY-NFR / AC-USR-01-18)
      const res = await fetch(`${API_BASE}/api/v1/invitations/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: tok }),
        referrerPolicy: 'no-referrer',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error?.message || 'Liên kết lời mời không hợp lệ hoặc đã hết hạn.');
      }
      setInvitation(data.data);
    } catch (err: any) {
      setVerifyError(err.message || 'Liên kết lời mời không hợp lệ hoặc đã hết hạn.');
    } finally {
      setVerifying(false);
    }
  }, []);

  useEffect(() => {
    // Round 10 Finding 4: In React Strict Mode (dev), effects run twice on mount.
    // Preserve token in memory/ref across remount so the second run (which sees an empty hash
    // because stripTokenFromAddressBar already ran) does NOT destroy the valid token or show an invalid-link error.
    if (tokenRef.current) {
      return;
    }

    const rawHash = typeof window !== 'undefined' ? window.location.hash : null;
    const { token: resolved, shouldStrip } = resolveTokenWithMemoryFallback({
      rawHash,
      memoryToken: tokenRef.current,
    });

    if (resolved) {
      tokenRef.current = resolved;
      setToken(resolved);
      if (shouldStrip && typeof window !== 'undefined') {
        stripTokenFromAddressBar(window);
      }
      void verifyToken(resolved);
    } else {
      setVerifying(false);
      setVerifyError('Liên kết thiếu mã mời. Mở lại liên kết trong email hoặc tin nhắn.');
    }
  }, [verifyToken]);

  // Password rules helper
  const rules = validateAcceptPassword(password, passwordConfirm);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const activeToken = token || tokenRef.current;
    if (!activeToken) return;

    setSubmitting(true);
    setSubmitError(null);
    setFieldErrors({});

    const clientErrors: Record<string, string> = {};
    if (!fullName.trim()) {
      clientErrors.full_name = 'Nhập họ tên của bạn.';
    }
    if (!rules.length || !rules.upper || !rules.lower || !rules.digit || !rules.special) {
      clientErrors.password = 'Mật khẩu chưa đạt đủ các điều kiện bên dưới.';
    }
    if (password !== passwordConfirm) {
      clientErrors.password_confirm = 'Hai mật khẩu chưa khớp. Nhập lại ô này.';
    }

    if (Object.keys(clientErrors).length > 0) {
      focusSubmitError.current = true;
      setFieldErrors(clientErrors);
      setSubmitting(false);
      return;
    }

    try {
      const res = await fetch(`${API_BASE}/api/v1/invitations/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({
          token: activeToken,
          full_name: fullName.trim(),
          password,
          password_confirm: passwordConfirm,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        if (data.error?.fields && Array.isArray(data.error.fields)) {
          const mapped: Record<string, string> = {};
          for (const f of data.error.fields) {
            mapped[f.field] = f.message;
          }
          setFieldErrors(mapped);
        }
        throw new Error(data.error?.message || 'Không thể kích hoạt tài khoản. Vui lòng thử lại.');
      }

      setSuccess(true);
    } catch (err: any) {
      focusSubmitError.current = true;
      setSubmitError(err.message || 'Lỗi kết nối máy chủ');
    } finally {
      setSubmitting(false);
    }
  };

  const getRoleLabel = (r: string) => {
    switch (r) {
      case 'OWNER':
        return 'Chủ cửa hàng';
      case 'OPS_CSKH':
        return 'Vận hành & CSKH';
      case 'WAREHOUSE':
        return 'Kho hàng';
      case 'ACCOUNTANT':
        return 'Kế toán';
      case 'PLATFORM_ADMIN':
        return 'Quản trị nền tảng';
      default:
        return 'Vai trò chưa xác định';
    }
  };

  const field = (error?: string) =>
    `modern-input h-11 w-full text-base! ${error ? 'border-rose-500 bg-rose-50/20' : ''}`;

  return (
    <div className="auth-form-pane min-h-dvh flex flex-col justify-center px-4 py-10 sm:px-6">
      <meta name="referrer" content="no-referrer" />
      <div className="mx-auto flex w-full max-w-md items-center gap-3 px-1">
        <span
          aria-hidden="true"
          className="grid size-10 place-items-center rounded-xl bg-(--primary) text-lg font-bold text-white"
        >
          S
        </span>
        <span className="text-lg font-bold tracking-tight text-slate-900">Ship Dễ</span>
      </div>

      <div className="mt-5 mx-auto w-full max-w-md">
        <div className="bg-white p-5 sm:p-9 shadow-sm rounded-2xl border border-(--border-subtle)">
          {verifying ? (
            <div role="status" className="py-12 text-center space-y-3">
              <Loader2
                aria-hidden="true"
                className="w-8 h-8 text-(--primary) animate-spin mx-auto"
              />
              <p className="text-sm font-semibold text-slate-700">Đang kiểm tra lời mời…</p>
            </div>
          ) : verifyError ? (
            <div className="text-center py-6 space-y-4">
              <div className="w-12 h-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto">
                <AlertCircle aria-hidden="true" className="w-6 h-6" />
              </div>
              <div>
                <h1 className="font-bold text-2xl text-slate-900">Lời mời không hợp lệ</h1>
                <p className="text-sm text-slate-600 mt-2 leading-relaxed">{verifyError}</p>
              </div>
              <div className="pt-4 border-t border-slate-100 flex flex-col gap-2">
                {token && (
                  <button
                    type="button"
                    onClick={() => void verifyToken(token)}
                    className="btn-primary h-11 w-full justify-center"
                  >
                    <RefreshCw aria-hidden="true" className="w-3.5 h-3.5" />
                    <span>Thử lại</span>
                  </button>
                )}
                <Link href="/" className="btn-secondary h-11 w-full justify-center">
                  <span>Về đăng nhập</span>
                  <ArrowRight aria-hidden="true" className="w-3.5 h-3.5" />
                </Link>
              </div>
            </div>
          ) : success ? (
            <div className="text-center py-6 space-y-4 animate-in fade-in">
              <div className="w-14 h-14 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto shadow-sm">
                <CheckCircle2 aria-hidden="true" className="w-8 h-8" />
              </div>
              <div>
                <h1 className="font-bold text-2xl text-slate-900">Đã kích hoạt</h1>
                <p role="status" className="text-sm text-slate-600 mt-2 leading-relaxed">
                  <strong>{fullName}</strong> đã vào <strong>{invitation?.tenant_name}</strong>.
                </p>
              </div>
              <div className="pt-4 border-t border-slate-100">
                <Link href="/" className="btn-primary h-11 w-full justify-center">
                  <span>Đăng nhập</span>
                  <ArrowRight aria-hidden="true" className="w-3.5 h-3.5" />
                </Link>
              </div>
            </div>
          ) : invitation ? (
            <div className="space-y-5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">Nhận lời mời</h1>
              {/* Invitation Overview */}
              <div className="p-4 bg-(--primary-subtle) border border-(--primary-border) rounded-xl space-y-2 text-sm">
                <div className="flex items-center gap-2">
                  <Building2 aria-hidden="true" className="w-4 h-4 text-(--primary) shrink-0" />
                  <span className="font-bold text-slate-900">{invitation.tenant_name}</span>
                </div>
                <div className="flex items-center gap-2 text-slate-700">
                  <User aria-hidden="true" className="w-4 h-4 text-slate-500 shrink-0" />
                  <span>{invitation.identifier}</span>
                </div>
                <div className="flex items-center gap-2 text-slate-700">
                  <Shield aria-hidden="true" className="w-4 h-4 text-slate-500 shrink-0" />
                  <strong>{getRoleLabel(invitation.role)}</strong>
                </div>

                {(invitation.store_scopes && invitation.store_scopes.length > 0) ||
                (invitation.warehouse_scopes && invitation.warehouse_scopes.length > 0) ? (
                  <div className="pt-2 border-t border-(--border-subtle) text-xs space-y-1">
                    {invitation.store_scopes && invitation.store_scopes.length > 0 && (
                      <div className="flex items-center gap-1 text-slate-600">
                        <Store className="w-3 h-3 text-slate-400" />
                        <span>Chi nhánh: {scopeSummary(invitation.store_scopes, 'chi nhánh')}</span>
                      </div>
                    )}
                    {invitation.warehouse_scopes && invitation.warehouse_scopes.length > 0 && (
                      <div className="flex items-center gap-1 text-slate-600">
                        <Warehouse className="w-3 h-3 text-slate-400" />
                        <span>
                          Kho hàng: {scopeSummary(invitation.warehouse_scopes, 'kho hàng')}
                        </span>
                      </div>
                    )}
                  </div>
                ) : null}
              </div>

              {submitError && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs flex items-start gap-2">
                  <AlertCircle aria-hidden="true" className="w-4 h-4 shrink-0 mt-0.5" />
                  <div
                    ref={submitAlertRef}
                    role="alert"
                    tabIndex={-1}
                    className="flex-1 font-medium"
                  >
                    {submitError}
                  </div>
                  <button
                    type="button"
                    aria-label="Đóng thông báo lỗi"
                    onClick={() => setSubmitError(null)}
                    className="font-bold text-red-700 hover:text-red-800"
                  >
                    <X aria-hidden="true" className="size-3.5" />
                  </button>
                </div>
              )}

              <form ref={formRef} onSubmit={handleSubmit} className="space-y-4 text-sm">
                <div>
                  <label
                    htmlFor="accept-name"
                    className="font-semibold text-slate-800 block mb-1.5"
                  >
                    Họ tên
                  </label>
                  <input
                    id="accept-name"
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Nguyễn Văn A"
                    disabled={submitting}
                    autoComplete="name"
                    aria-invalid={Boolean(fieldErrors.full_name)}
                    aria-describedby={fieldErrors.full_name ? 'accept-name-error' : undefined}
                    className={field(fieldErrors.full_name)}
                  />
                  {fieldErrors.full_name && (
                    <p id="accept-name-error" className="text-rose-700 text-xs font-semibold mt-1">
                      {fieldErrors.full_name}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="accept-password"
                    className="font-semibold text-slate-800 block mb-1.5"
                  >
                    Mật khẩu
                  </label>
                  <div className="relative">
                    <input
                      id="accept-password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••••••"
                      disabled={submitting}
                      autoComplete="new-password"
                      aria-invalid={Boolean(fieldErrors.password)}
                      aria-describedby={
                        fieldErrors.password
                          ? 'accept-password-error accept-password-rules'
                          : 'accept-password-rules'
                      }
                      className={`${field(fieldErrors.password)} pr-10`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiển thị mật khẩu'}
                      className="absolute right-3 top-3.5 text-slate-500 hover:text-slate-700"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {fieldErrors.password && (
                    <p
                      id="accept-password-error"
                      className="text-rose-700 text-xs font-semibold mt-1"
                    >
                      {fieldErrors.password}
                    </p>
                  )}

                  {/* Password checklist */}
                  <div
                    id="accept-password-rules"
                    className="mt-2 grid grid-cols-1 gap-1 p-2.5 bg-slate-50 border border-slate-100 rounded-lg text-xs sm:grid-cols-2"
                  >
                    <div
                      className={`flex items-center gap-1.5 ${rules.length ? 'text-emerald-600 font-semibold' : 'text-[var(--text-secondary)]'}`}
                    >
                      <PasswordRuleIcon met={rules.length} /> Tối thiểu 8 ký tự
                    </div>
                    <div
                      className={`flex items-center gap-1.5 ${rules.upper ? 'text-emerald-600 font-semibold' : 'text-[var(--text-secondary)]'}`}
                    >
                      <PasswordRuleIcon met={rules.upper} /> 1 chữ hoa (A-Z)
                    </div>
                    <div
                      className={`flex items-center gap-1.5 ${rules.lower ? 'text-emerald-600 font-semibold' : 'text-[var(--text-secondary)]'}`}
                    >
                      <PasswordRuleIcon met={rules.lower} /> 1 chữ thường (a-z)
                    </div>
                    <div
                      className={`flex items-center gap-1.5 ${rules.digit ? 'text-emerald-600 font-semibold' : 'text-[var(--text-secondary)]'}`}
                    >
                      <PasswordRuleIcon met={rules.digit} /> 1 chữ số (0-9)
                    </div>
                    <div
                      className={`flex items-center gap-1.5 ${rules.special ? 'text-emerald-600 font-semibold' : 'text-[var(--text-secondary)]'}`}
                    >
                      <PasswordRuleIcon met={rules.special} /> 1 ký tự đặc biệt (!@#…)
                    </div>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="accept-password-confirm"
                    className="font-semibold text-slate-800 block mb-1.5"
                  >
                    Nhập lại mật khẩu
                  </label>
                  <input
                    id="accept-password-confirm"
                    type={showPassword ? 'text' : 'password'}
                    value={passwordConfirm}
                    onChange={(e) => setPasswordConfirm(e.target.value)}
                    placeholder="••••••••••••"
                    disabled={submitting}
                    autoComplete="new-password"
                    aria-invalid={Boolean(fieldErrors.password_confirm)}
                    aria-describedby={
                      fieldErrors.password_confirm ? 'accept-confirm-error' : undefined
                    }
                    className={field(fieldErrors.password_confirm)}
                  />
                  {fieldErrors.password_confirm && (
                    <p
                      id="accept-confirm-error"
                      className="text-rose-700 text-xs font-semibold mt-1"
                    >
                      {fieldErrors.password_confirm}
                    </p>
                  )}
                  {passwordConfirm && rules.match && (
                    <p className="text-emerald-700 text-xs mt-1 flex items-center gap-1">
                      <Check aria-hidden="true" className="size-3 shrink-0" /> Đã khớp
                    </p>
                  )}
                </div>

                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="btn-primary h-11 w-full justify-center disabled:opacity-50"
                  >
                    {submitting && <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />}
                    <span>{submitting ? 'Đang kích hoạt…' : 'Kích hoạt tài khoản'}</span>
                  </button>
                </div>
              </form>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function AcceptInvitationFallback() {
  return (
    <div className="auth-form-pane min-h-dvh flex items-center justify-center p-6">
      <div role="status" className="flex items-center gap-2 text-sm text-slate-600">
        <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin text-(--primary)" />
        <span>Đang kiểm tra lời mời…</span>
      </div>
    </div>
  );
}

export default function AcceptInvitationPage() {
  return (
    <Suspense fallback={<AcceptInvitationFallback />}>
      <AcceptInvitationContent />
    </Suspense>
  );
}
