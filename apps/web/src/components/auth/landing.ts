/**
 * First page after a sign-in on the console route. Platform Admin has no shop
 * navigation, so it opens the admin area; every shop role opens its role overview.
 */
// The console route remounts when the session starts, so the sign-in is noted outside React.
let signInCompleted = false;

/** LoginView calls this when a sign-in step returns a session. */
export function noteSignIn(): void {
  signInCompleted = true;
}

/** True once after a sign-in on this page load; later visits to the console stay put. */
export function takeSignIn(): boolean {
  const completed = signInCompleted;
  signInCompleted = false;
  return completed;
}

export function landingPathForRole(role: string | null | undefined): string {
  return role === 'PLATFORM_ADMIN' ? '/admin' : '/dashboard';
}

/** Sign-in failures rewritten so each one says how to recover. */
const LOGIN_ERROR_COPY: Record<string, string> = {
  INVALID_CREDENTIALS: 'Sai tài khoản hoặc mật khẩu. Nhập lại hoặc chọn Quên mật khẩu.',
  NETWORK_ERROR: 'Mất kết nối máy chủ. Kiểm tra mạng rồi bấm Đăng nhập lại.',
  AUTH_OTP_LOGIN_DISABLED: 'Chưa bật đăng nhập bằng OTP. Hãy dùng mật khẩu.',
};

export function loginErrorCopy(code: string | undefined, fallback: string): string {
  return (code && LOGIN_ERROR_COPY[code]) || fallback;
}
