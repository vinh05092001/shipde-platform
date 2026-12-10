'use client';

import Link from 'next/link';

/**
 * FEAT-ADM-07 D8 step-up, shared by the admin shop security, lifecycle and capability screens.
 * MFA_FRESH_AUTH_REQUIRED (MFA older than 30 minutes) and MFA_REQUIRED (no MFA on the session)
 * both mean the operator must sign in again with MFA; the refused write was not applied.
 */
export const needsStepUp = (code: unknown) =>
  code === 'MFA_FRESH_AUTH_REQUIRED' || code === 'MFA_REQUIRED';

/** The refusal text for a screen: what needs the step-up, and that nothing was saved. */
export const stepUpMessage = (action: string) =>
  `Cần đăng nhập lại với xác thực hai yếu tố trước khi ${action}. Chưa có thay đổi nào được lưu.`;

/** Signs the stale session out and returns to the login page, where MFA is asked again. */
export function StepUpSignIn({ logout }: { logout: () => void }) {
  return (
    <Link href="/" className="btn-secondary" onClick={logout}>
      Đăng nhập lại với xác thực hai yếu tố
    </Link>
  );
}
