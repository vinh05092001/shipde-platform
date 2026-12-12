import { BROWSER_API, readBrowserSession, sessionFetch } from '@/lib/session-transport';

export const sections = [
  ['ghn_production', 'GHN · Chính thức', 'Token đối tác', 'Mã cửa hàng đối tác'],
  ['ghn_sandbox', 'GHN · Thử nghiệm', 'Token đối tác', 'Mã cửa hàng đối tác'],
  ['jt_production', 'J&T · Chính thức', 'Khóa đối tác', 'Mã khách hàng đối tác'],
  ['jt_sandbox', 'J&T · Thử nghiệm', 'Khóa đối tác', 'Mã khách hàng đối tác'],
  ['google_maps_browser', 'Google Maps', 'Khóa dùng cho trình duyệt', null],
  ['ghn_station_lookup', 'Tra cứu bưu cục GHN', null, null],
  ['ghn_otp_linking', 'Kết nối GHN bằng mã xác nhận', null, null],
  ['maps_embed', 'Hiển thị Google Maps', null, null],
] as const;
export type Section = (typeof sections)[number];
export type Setting = {
  key: Section[0];
  revision: string | null;
  source: 'ENV' | 'DEFAULT' | 'PLATFORM' | 'CLEARED' | 'UNSET' | 'UNAVAILABLE';
  primary_suffix?: string | null;
  secondary_suffix?: string | null;
  enabled?: boolean;
};

const errorText = (status: number, code: unknown) => {
  if (status === 401) return 'Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.';
  if (code === 'MFA_FRESH_AUTH_REQUIRED')
    return 'Hãy đăng nhập lại và xác thực hai yếu tố trước khi tiếp tục.';
  if (status === 403) return 'Bạn không có quyền truy cập cài đặt nền tảng.';
  if (status === 409) return 'Cài đặt đã thay đổi. Hãy tải lại trang rồi thử lại.';
  if (status === 400) return 'Thông tin chưa hợp lệ. Hãy kiểm tra lại các trường.';
  return 'Chưa thể xử lý yêu cầu. Hãy thử lại sau.';
};

export async function settingsRequest<T>(
  session: string,
  path = '',
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal
): Promise<T> {
  if (session !== readBrowserSession()) throw new Error(errorText(401, null));
  let response: Response;
  try {
    response = await sessionFetch(`${BROWSER_API}/api/v1/admin/platform-settings${path}`, {
      method,
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers: {
        Authorization: `Bearer ${session}`,
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error(errorText(503, null));
  }
  const envelope = await response.json().catch(() => null);
  if (session !== readBrowserSession()) throw new Error(errorText(401, null));
  if (!response.ok || !envelope || !Object.hasOwn(envelope, 'data'))
    throw new Error(errorText(response.status, envelope?.error?.code ?? envelope?.code));
  return envelope.data as T;
}

export const checks = {
  VERIFIED: 'Đã xác minh quyền truy cập cửa hàng GHN. Chưa kiểm tra quyền tạo đơn.',
  DENIED: 'Hãng từ chối khóa hoặc không cấp quyền vào cửa hàng này.',
  UNAVAILABLE: 'Chưa kiểm tra được kết nối. Hãy thử lại sau.',
  UNSET: 'Chưa có khóa để kiểm tra.',
  TEST_ACCOUNT_REQUIRED:
    'Chưa thể xác minh J&T bằng khóa đối tác riêng. Cần tài khoản thử được J&T cấp.',
} as const;
