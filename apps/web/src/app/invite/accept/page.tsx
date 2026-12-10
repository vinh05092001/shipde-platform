'use client';

import React, { useState, useEffect, Suspense, useCallback, useRef } from 'react';
import Link from 'next/link';
import {
  Check,
  Circle,
  AlertCircle,
  Loader2,
  User,
  Shield,
  Building2,
  ArrowRight,
  Eye,
  EyeOff,
  RefreshCw,
  MailCheck,
  X,
} from 'lucide-react';

import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';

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
        return 'Vai trò được mời';
    }
  };

  const field = (error?: string) =>
    `modern-input h-11 w-full text-base! ${error ? 'border-(--status-risk-border) bg-(--status-risk-bg)' : ''}`;
  const stores = invitation?.store_scopes?.length ?? 0;
  const warehouses = invitation?.warehouse_scopes?.length ?? 0;
  const title = verifyError ? 'Lời mời không hợp lệ' : success ? 'Đã kích hoạt' : 'Nhận lời mời';

  return (
    <InvitationFrame title={title}>
      {verifying ? (
        <VerificationStatus />
      ) : verifyError ? (
        <SectionCard>
          <EmptyState
            kind="error"
            variant="plain"
            title="Không thể mở lời mời"
            description={verifyError}
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {token && (
                  <button
                    type="button"
                    onClick={() => void verifyToken(token)}
                    className="btn-primary"
                  >
                    <RefreshCw aria-hidden="true" size={16} />
                    Thử lại
                  </button>
                )}
                <Link href="/" className="btn-secondary">
                  Về đăng nhập
                  <ArrowRight aria-hidden="true" size={16} />
                </Link>
              </div>
            }
          />
        </SectionCard>
      ) : success ? (
        <SectionCard>
          <EmptyState
            kind="all-clear"
            variant="plain"
            title="Tài khoản đã sẵn sàng"
            description={
              <span className="wrap-anywhere">
                <strong>{fullName}</strong> đã vào <strong>{invitation?.tenant_name}</strong>.
              </span>
            }
            action={
              <Link href="/" className="btn-primary">
                Đăng nhập
                <ArrowRight aria-hidden="true" size={16} />
              </Link>
            }
          />
        </SectionCard>
      ) : invitation ? (
        <>
          <SectionCard title="Thông tin lời mời">
            <dl className="space-y-3 text-sm">
              <div className="min-w-0">
                <dt className="flex items-center gap-2 text-xs text-(--text-secondary)">
                  <Building2 aria-hidden="true" className="size-4 shrink-0 text-(--primary)" />
                  Cửa hàng
                </dt>
                <dd
                  className="clamp-2 wrap-anywhere pl-6 font-semibold"
                  title={invitation.tenant_name}
                >
                  {invitation.tenant_name}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="flex items-center gap-2 text-xs text-(--text-secondary)">
                  <User aria-hidden="true" className="size-4 shrink-0" />
                  Người nhận
                </dt>
                <dd className="clamp-2 wrap-anywhere pl-6" title={invitation.identifier}>
                  {invitation.identifier}
                </dd>
              </div>
              <div>
                <dt className="flex items-center gap-2 text-xs text-(--text-secondary)">
                  <Shield aria-hidden="true" className="size-4 shrink-0" />
                  Vai trò
                </dt>
                <dd className="mt-1 pl-6">
                  <StatusBadge tone="info" label={getRoleLabel(invitation.role)} />
                </dd>
              </div>
            </dl>
          </SectionCard>
          {(stores > 0 || warehouses > 0) && (
            <div className="grid gap-3 sm:grid-cols-2">
              {stores > 0 && (
                <StatCard
                  label="Chi nhánh được cấp quyền"
                  value={stores}
                  valueText={String(stores)}
                  tone="info"
                />
              )}
              {warehouses > 0 && (
                <StatCard
                  label="Kho hàng được cấp quyền"
                  value={warehouses}
                  valueText={String(warehouses)}
                  tone="info"
                />
              )}
            </div>
          )}
          <SectionCard title="Thiết lập tài khoản">
            {submitError && (
              <div className="p-3 bg-(--status-risk-bg) border border-(--status-risk-border) text-(--status-risk-text) rounded-xl text-xs flex items-start gap-2">
                <AlertCircle aria-hidden="true" className="w-4 h-4 shrink-0 mt-0.5" />
                <div ref={submitAlertRef} role="alert" tabIndex={-1} className="flex-1 font-medium">
                  {submitError}
                </div>
                <button
                  type="button"
                  aria-label="Đóng thông báo lỗi"
                  onClick={() => setSubmitError(null)}
                  className="font-bold text-(--status-risk-text) hover:bg-(--bg-subtle)"
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </div>
            )}

            <form ref={formRef} onSubmit={handleSubmit} className="space-y-4 text-sm">
              <div>
                <label
                  htmlFor="accept-name"
                  className="font-semibold text-(--text-primary) block mb-1.5"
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
                  <p
                    id="accept-name-error"
                    className="text-(--status-risk-text) text-xs font-semibold mt-1"
                  >
                    {fieldErrors.full_name}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="accept-password"
                  className="font-semibold text-(--text-primary) block mb-1.5"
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
                    className="absolute right-3 top-3.5 text-(--text-secondary) hover:text-(--text-primary)"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {fieldErrors.password && (
                  <p
                    id="accept-password-error"
                    className="text-(--status-risk-text) text-xs font-semibold mt-1"
                  >
                    {fieldErrors.password}
                  </p>
                )}

                {/* Password checklist */}
                <div
                  id="accept-password-rules"
                  className="mt-2 grid grid-cols-1 gap-1 p-2.5 bg-(--bg-subtle) border border-(--border-subtle) rounded-lg text-xs sm:grid-cols-2"
                >
                  <div
                    className={`flex items-center gap-1.5 ${rules.length ? 'text-(--status-ok-text) font-semibold' : 'text-(--text-secondary)'}`}
                  >
                    <PasswordRuleIcon met={rules.length} /> Tối thiểu 8 ký tự
                  </div>
                  <div
                    className={`flex items-center gap-1.5 ${rules.upper ? 'text-(--status-ok-text) font-semibold' : 'text-(--text-secondary)'}`}
                  >
                    <PasswordRuleIcon met={rules.upper} /> 1 chữ hoa (A-Z)
                  </div>
                  <div
                    className={`flex items-center gap-1.5 ${rules.lower ? 'text-(--status-ok-text) font-semibold' : 'text-(--text-secondary)'}`}
                  >
                    <PasswordRuleIcon met={rules.lower} /> 1 chữ thường (a-z)
                  </div>
                  <div
                    className={`flex items-center gap-1.5 ${rules.digit ? 'text-(--status-ok-text) font-semibold' : 'text-(--text-secondary)'}`}
                  >
                    <PasswordRuleIcon met={rules.digit} /> 1 chữ số (0-9)
                  </div>
                  <div
                    className={`flex items-center gap-1.5 ${rules.special ? 'text-(--status-ok-text) font-semibold' : 'text-(--text-secondary)'}`}
                  >
                    <PasswordRuleIcon met={rules.special} /> 1 ký tự đặc biệt (!@#…)
                  </div>
                </div>
              </div>

              <div>
                <label
                  htmlFor="accept-password-confirm"
                  className="font-semibold text-(--text-primary) block mb-1.5"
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
                    className="text-(--status-risk-text) text-xs font-semibold mt-1"
                  >
                    {fieldErrors.password_confirm}
                  </p>
                )}
                {passwordConfirm && rules.match && (
                  <p className="text-(--status-ok-text) text-xs mt-1 flex items-center gap-1">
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
          </SectionCard>
        </>
      ) : null}
    </InvitationFrame>
  );
}

function InvitationFrame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="min-h-dvh bg-(--bg-app) px-4 py-8 sm:px-6">
      <meta name="referrer" content="no-referrer" />
      <div className="mx-auto w-full max-w-xl space-y-4">
        <p className="text-sm font-semibold text-(--text-secondary)">Ship Dễ</p>
        <PageHeader title={title} icon={MailCheck} />
        {children}
      </div>
    </main>
  );
}

function VerificationStatus() {
  return (
    <SectionCard>
      <div
        role="status"
        className="flex items-center justify-center gap-2 py-6 text-sm text-(--text-secondary)"
      >
        <Loader2 aria-hidden="true" className="size-5 animate-spin text-(--primary)" />
        <span>Đang kiểm tra lời mời…</span>
      </div>
    </SectionCard>
  );
}

function AcceptInvitationFallback() {
  return (
    <InvitationFrame title="Nhận lời mời">
      <VerificationStatus />
    </InvitationFrame>
  );
}

export default function AcceptInvitationPage() {
  return (
    <Suspense fallback={<AcceptInvitationFallback />}>
      <AcceptInvitationContent />
    </Suspense>
  );
}
