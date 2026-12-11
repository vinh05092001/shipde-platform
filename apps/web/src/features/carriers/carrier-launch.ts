/**
 * Carriers whose catalog entry is visible but whose ShipDe integration is not yet verified end to end
 * on the carrier's sandbox. An active catalog entry does not turn on a merchant's integration.
 */
const COMING_SOON: Record<string, string> = {
  GHTK: 'Giao Hàng Tiết Kiệm',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};

export const CARRIER_LAUNCH_STATUS = 'Sắp ra mắt';

export function isComingSoon(code: string | null | undefined): boolean {
  return typeof code === 'string' && Object.hasOwn(COMING_SOON, code);
}

export function comingSoonNote(code: string): string {
  if (code === 'GHTK')
    return 'Bạn có thể kiểm tra token GHTK trong Tài khoản hãng vận chuyển. Gửi vận đơn qua ShipDe chưa ra mắt; danh mục dịch vụ chỉ để tham khảo.';
  const name = COMING_SOON[code] ?? 'hãng này';
  return `ShipDe chưa mở kết nối ${name} cho cửa hàng. Danh mục dịch vụ chỉ để tham khảo.`;
}
