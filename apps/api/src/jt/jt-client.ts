import { createHash } from 'node:crypto';
import { jtOrigin, JT_PRODUCTION, type AppConfig } from '@shipde/config';
import type { ProbeInput, ProbeOutcome } from '../carrier-accounts/carrier-probe';
import type { AccountTarget } from '../ghn/ghn-credentials';
import { MAX_LABEL_BYTES } from '../labels/label-carrier-gateway';
import { authRefusalDetails, refusalDetails } from '../quotes/quote-refusal';
import { boundedText } from '../tracking-poll/ghn-tracking-answer';
import { parseJtShop, type JtShop, type OpenJtShop } from './jt-credentials';
import { JT_FEE_PATH, JT_QUOTE_GOODS, JT_QUOTE_PRODUCT, readJtFeeTotal } from './jt-quote-fee';

export const unknown = { kind: 'OUTCOME_UNKNOWN' } as const;
export const unsupported = { kind: 'NOT_SENT', failure_code: 'CARRIER_UNSUPPORTED' } as const;
export const unconfigured = {
  kind: 'NOT_SENT',
  failure_code: 'CARRIER_UNAVAILABLE',
  message: 'Chưa cấu hình khóa nền tảng J&T (J&T platform credentials not configured)',
} as const;
const unavailable = { kind: 'NOT_SENT', failure_code: 'CARRIER_UNAVAILABLE' } as const;
const auth = { kind: 'REJECTED', failure_code: 'CARRIER_AUTH_REQUIRED' } as const;
type Path =
  | '/order/addOrder'
  | '/order/cancelOrder'
  | '/order/printOrder'
  | '/logistics/trace'
  | typeof JT_FEE_PATH;
type Answer =
  | ((typeof unknown | typeof auth) & { refusal_message?: string })
  | typeof unsupported
  | typeof unavailable
  | { kind: 'OK'; data: unknown };
type Config = Pick<AppConfig, 'JT_API_ACCOUNT' | 'JT_PRIVATE_KEY' | 'JT_API_BASE_URL'>;
type PlatformAuth = { apiAccount: string; key: string };
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
const isMutation = (path: Path) => path === '/order/addOrder' || path === '/order/cancelOrder';
const md5 = (text: string) => createHash('md5').update(text, 'utf8');
export const object = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export class JtClient {
  private readonly origin: string;
  readonly environment: string;
  constructor(
    private readonly config: Config,
    private readonly open: OpenJtShop,
    private readonly send: Fetch = (url, init) => fetch(url, init),
    private readonly timeoutMs = 7000,
    private readonly loadAuth?: (environment: string) => Promise<PlatformAuth | null>,
    private readonly isConfigured?: () => boolean
  ) {
    const origin = jtOrigin(config.JT_API_BASE_URL);
    if (!origin) throw new Error('Invalid JT_API_BASE_URL');
    this.origin = origin;
    this.environment = origin === JT_PRODUCTION ? 'production' : 'sandbox';
  }

  get configured() {
    return (
      this.isConfigured?.() ??
      !!(this.config.JT_API_ACCOUNT?.trim() && this.config.JT_PRIVATE_KEY?.trim())
    );
  }

  async shop(target: AccountTarget, mutation: boolean, tracking = false) {
    if (!this.configured || target.carrier_code !== 'JT' || target.environment !== this.environment)
      return null;
    return this.open(target, mutation, tracking).catch(() => null);
  }

  async call(
    target: AccountTarget,
    path: Path,
    body: Record<string, unknown>,
    parent?: AbortSignal
  ): Promise<Answer> {
    if (!this.configured) return unconfigured;
    if (target.carrier_code !== 'JT' || target.environment !== this.environment) return unsupported;
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
    const shop = await this.shop(target, isMutation(path), path === '/logistics/trace');
    if (shop === 'UNSUPPORTED') return unsupported;
    if (signal.aborted) return unavailable;
    return shop ? this.request(shop, path, body, signal) : unavailable;
  }

  async request(
    shop: JtShop,
    path: Path,
    body: Record<string, unknown>,
    parent: AbortSignal
  ): Promise<Answer> {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(this.timeoutMs)]);
    if (signal.aborted) return unavailable;
    let chosen: PlatformAuth | null;
    let onAbort: (() => void) | undefined;
    try {
      const { JT_API_ACCOUNT, JT_PRIVATE_KEY } = this.config;
      chosen = this.loadAuth
        ? await Promise.race([
            new Promise<null>((resolve) => {
              onAbort = () => resolve(null);
              signal.addEventListener('abort', onAbort, { once: true });
            }),
            this.loadAuth(this.environment),
          ])
        : JT_API_ACCOUNT && JT_PRIVATE_KEY
          ? { apiAccount: JT_API_ACCOUNT, key: JT_PRIVATE_KEY }
          : null;
    } catch {
      return unavailable;
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
    if (signal.aborted) return unavailable;
    if (!chosen) return unconfigured;
    const { apiAccount, key } = chosen;
    try {
      const passwordHash = md5(shop.password + 'jadada236t2')
        .digest('hex')
        .toUpperCase();
      const businessDigest = md5(shop.customerCode + passwordHash + key).digest('base64');
      const json = JSON.stringify({ ...body, ...shop, digest: businessDigest });
      const digest = md5(json + key).digest('base64');
      const response = await this.send(this.origin + '/webopenplatformapi/api' + path, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          apiAccount,
          digest,
          timestamp: String(Date.now()),
        },
        body: new URLSearchParams({ bizContent: json }).toString(),
      });
      const httpAuth = response.status === 401 || response.status === 403;
      const privateValues = [
        key,
        apiAccount,
        shop.customerCode,
        shop.password,
        passwordHash,
        businessDigest,
        digest,
      ];
      if (httpAuth && path === JT_FEE_PATH)
        return { ...auth, ...(await authRefusalDetails(response, 'msg', privateValues)) };
      if (httpAuth && !isMutation(path)) {
        await response.body?.cancel();
        return auth;
      }
      if (!response.ok && !httpAuth && response.status !== 400 && response.status !== 422) {
        await response.body?.cancel();
        return unknown;
      }
      const limit =
        path === '/order/printOrder' ? Math.ceil(MAX_LABEL_BYTES / 3) * 4 + 8192 : undefined;
      const text = await boundedText(response, limit);
      if (!text || signal.aborted) return unknown;
      const envelope = object(JSON.parse(text));
      const details =
        path === JT_FEE_PATH && envelope.code !== undefined
          ? refusalDetails(envelope.msg, privateValues)
          : {};
      if (envelope.code === 145003031 || envelope.code === '145003031')
        return { ...auth, ...details };
      // A duplicate txlogisticId may describe an existing shipment. Unknown codes also require reconciliation.
      if (
        !response.ok ||
        (envelope.code !== 1 && envelope.code !== '1') ||
        !Object.hasOwn(envelope, 'data')
      )
        return { ...unknown, ...details };
      // Never let a reflected credential become a waybill, scan or document.
      const data = envelope.data;
      const serialized = JSON.stringify(data);
      if (
        [key, shop.password, apiAccount, digest, businessDigest].some((secret) =>
          serialized.includes(JSON.stringify(secret))
        )
      )
        return unknown;
      return { kind: 'OK', data };
    } catch {
      return unknown;
    }
  }

  async probe(input: ProbeInput, signal: AbortSignal): Promise<ProbeOutcome> {
    if (!this.configured || input.environment !== this.environment) return { kind: 'UNAVAILABLE' };
    const shop = parseJtShop(input.token, input.shopId);
    if (!shop) return { kind: 'INVALID_RESPONSE' };
    const result = await this.request(
      shop,
      JT_FEE_PATH,
      {
        weight: 0.5,
        selfAddress: 1,
        isInsured: 0,
        goodsValue: 0,
        goodsType: JT_QUOTE_GOODS,
        productType: JT_QUOTE_PRODUCT,
        sender: { prov: 'Hà Nội', area: 'Phường Hoàn Kiếm' },
        receiver: { prov: 'Thành phố Hồ Chí Minh', area: 'Phường Sài Gòn' },
      },
      signal
    );
    if (result.kind === 'REJECTED') return { kind: 'REJECTED' };
    if (result.kind !== 'OK') return { kind: signal.aborted ? 'TIMEOUT' : 'UNAVAILABLE' };
    return readJtFeeTotal(result.data) !== null
      ? { kind: 'ACCOUNT_VERIFIED' }
      : { kind: 'INVALID_RESPONSE' };
  }
}
