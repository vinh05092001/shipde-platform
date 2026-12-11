import { JtClient } from './jt-client';
import { JtGateways } from './jt-gateways';

export const platform = { JT_API_ACCOUNT: 'demo-account', JT_PRIVATE_KEY: 'demo-key' };
export const shop = { customerCode: 'demo-customer', password: 'demo & mật+' };
export const r = {
  merchant_id: 'merchant',
  carrier_account_id: 'account',
  carrier_code: 'JT' as const,
  environment: 'sandbox',
  client_reference: 'SDCREATE',
  create_reference: 'SDCREATE',
  tracking_code: 'JT42',
  weight_gram: 550,
  length_cm: 10,
  width_cm: 6,
  height_cm: 5,
  declared_value_vnd: 30000,
  cod_vnd: 20000,
  fee_payer: 'RECIPIENT',
  note: null,
  sender: {
    contact_name: 'Sender',
    contact_phone: '000',
    city: 'Tỉnh A',
    district: '',
    ward: 'Phường A',
    address_line: 'A',
  },
  recipient: {
    recipient_name: 'Receiver',
    recipient_phone: '001',
    recipient_address: 'B',
    recipient_province: 'B',
    recipient_ward: 'Ward',
    items: [{ name: 'Box', quantity: 1 }],
  },
  recipient_address: {
    mapping_version: 'sample',
    province: 'Tỉnh B',
    district: null,
    ward: 'Phường B',
  },
};
export const signal: AbortSignal = new AbortController().signal;
export const ok = (data: unknown): Response => Response.json({ code: '1', data });
export const unknown = { kind: 'OUTCOME_UNKNOWN' };
export const pdf = Buffer.from('%PDF-1.4\nfixture').toString('base64');
export function fixture(
  reply: (init: RequestInit) => Response | Promise<Response>,
  timeout = 2000
) {
  const calls: {
    url: string;
    headers: Headers;
    init: RequestInit;
    body: Record<string, unknown>;
  }[] = [];
  const client = new JtClient(
    platform,
    async () => shop,
    async (url, init) => {
      const json = new URLSearchParams(String(init.body)).get('bizContent')!;
      calls.push({ url, headers: new Headers(init.headers), init, body: JSON.parse(json) });
      return reply(init);
    },
    timeout
  );
  return { client, calls, gateway: new JtGateways(client) };
}
