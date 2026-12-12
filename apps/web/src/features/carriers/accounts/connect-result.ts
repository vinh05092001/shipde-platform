import { sessionFetch } from '@/lib/session-transport';
import { decodeAccepted, type TestOutcome } from '../connection-test/api';
import { ERROR_LABEL } from '../connection-test/labels';
import { API_BASE, headers, isObject, supportAccountsUrl } from './api';
import type { ConnectCarrier, Environment } from './form';

type ConnectIdentity = {
  resource_id: string;
  alias: string;
  carrier: ConnectCarrier;
  environment: Environment;
};

export type TokenReceipt = ConnectIdentity & { method?: 'token'; command_id: string };
export type ConnectReceipt =
  | TokenReceipt
  | (ConnectIdentity & { method: 'ghn-otp'; carrier: 'GHN' });

export async function readConnectResult(
  token: string | null,
  receipt: TokenReceipt,
  signal: AbortSignal,
  supportShopId?: string
): Promise<TestOutcome | 'expired' | 'forbidden' | 'not-found' | 'unreadable'> {
  try {
    const base = supportShopId
      ? supportAccountsUrl(supportShopId)
      : `${API_BASE}/api/v1/carrier-accounts`;
    const path = `${base}/${receipt.resource_id}/connect-result/${receipt.command_id}`;
    const res = await sessionFetch(path, {
      headers: headers(token),
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (res.status === 401) return 'expired';
    if (res.status === 403) return 'forbidden';
    if (res.status === 404) return 'not-found';
    if (res.status !== 200) return 'unreadable';
    const body: unknown = await res.json();
    if (!isObject(body) || !isObject(body.data) || body.data.command_id !== receipt.command_id)
      return 'unreadable';
    return decodeAccepted(body, receipt.resource_id) ?? 'unreadable';
  } catch {
    return 'unreadable';
  }
}

export function connectResultText(
  outcome: Extract<TestOutcome, { kind: 'done' }>,
  { carrier, environment }: Pick<ConnectReceipt, 'carrier' | 'environment'>
) {
  if (outcome.status === 'SUCCEEDED') {
    const { capabilities } = outcome.result;
    if (!capabilities.includes('AUTHENTICATE')) return 'Chưa có xác nhận token từ hãng.';
    return carrier === 'GHN' && capabilities.includes('SHOP_ACCESS')
      ? 'GHN đã xác nhận token và quyền truy cập cửa hàng. Chưa kiểm tra quyền gửi vận đơn.'
      : `${carrier} đã xác nhận token. Chưa kiểm tra quyền gửi vận đơn.`;
  }
  const code = outcome.result.error_code;
  if (code === 'CARRIER_AUTH_REQUIRED')
    return environment === 'production'
      ? 'Hãng không chấp nhận token. Kiểm tra token còn hiệu lực. Nếu dùng token thử nghiệm, hãy chọn môi trường Thử nghiệm trong Nâng cao.'
      : 'Hãng không chấp nhận token. Kiểm tra bạn đang dùng token của môi trường Thử nghiệm.';
  return code ? ERROR_LABEL[code] : 'Chưa xác minh được kết nối.';
}
