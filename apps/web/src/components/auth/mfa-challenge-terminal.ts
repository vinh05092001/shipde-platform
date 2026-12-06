// FEAT-AUTH-05 (Web-only recovery). The auth API answers HTTP 410 with the code
// MFA_CHALLENGE_EXPIRED when a login challenge is expired, consumed, invalidated or out of
// attempts (apps/api/src/auth/auth.service.ts). That answer is terminal: the challenge can never
// succeed, so the only way forward is a new primary sign-in. Every other failure of the same
// calls (wrong code, rate limit, network, 5xx) leaves the challenge usable and stays recoverable.

export const MFA_CHALLENGE_EXPIRED_STATUS = 410;
export const MFA_CHALLENGE_EXPIRED_CODE = 'MFA_CHALLENGE_EXPIRED';

/** Client-owned Vietnamese copy; the server text is never rendered for this state. */
export const MFA_CHALLENGE_EXPIRED_TITLE = 'Phiên xác thực hai yếu tố đã hết hạn';
export const MFA_CHALLENGE_EXPIRED_NOTICE =
  'Chưa có phiên đăng nhập nào được tạo. Vui lòng đăng nhập lại để nhận thử thách xác thực mới.';

/** True only for the exact terminal pair: HTTP 410 and MFA_CHALLENGE_EXPIRED. */
export function isTerminalMfaChallenge(status: number, code: unknown): boolean {
  return status === MFA_CHALLENGE_EXPIRED_STATUS && code === MFA_CHALLENGE_EXPIRED_CODE;
}
