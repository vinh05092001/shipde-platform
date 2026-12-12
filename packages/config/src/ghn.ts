export const GHN_STAGING = 'https://dev-online-gateway.ghn.vn';
export const GHN_PRODUCTION = 'https://online-gateway.ghn.vn';

export interface GhnPartnerSettings {
  GHN_OTP_LINKING?: boolean;
  GHN_PARTNER_TOKEN_SANDBOX?: string;
  GHN_PARTNER_SHOP_ID_SANDBOX?: string;
  GHN_PARTNER_TOKEN_PRODUCTION?: string;
  GHN_PARTNER_SHOP_ID_PRODUCTION?: string;
}

export function ghnPartnerSettings(env: Record<string, string | undefined>): GhnPartnerSettings {
  const sandbox = ghnPartner(env, 'sandbox');
  const production = ghnPartner(env, 'production');
  return {
    GHN_OTP_LINKING: env.GHN_OTP_LINKING === 'true',
    GHN_PARTNER_TOKEN_SANDBOX: sandbox?.token,
    GHN_PARTNER_SHOP_ID_SANDBOX: sandbox?.shopId,
    GHN_PARTNER_TOKEN_PRODUCTION: production?.token,
    GHN_PARTNER_SHOP_ID_PRODUCTION: production?.shopId,
  };
}

type PartnerEnv = GhnPartnerSettings &
  Partial<
    Record<
      | `GHN_${'SANDBOX' | 'PRODUCTION'}_PARTNER_${'TOKEN' | 'SHOP_ID'}`
      | `GHN_PARTNER_${'TOKEN' | 'SHOP_ID'}_STAGING`,
      string
    >
  >;

export function ghnPartner(
  env: PartnerEnv | Record<string, string | undefined>,
  environment: string
) {
  if (environment !== 'production' && environment !== 'sandbox') return null;
  const tag = environment === 'production' ? 'PRODUCTION' : 'SANDBOX';
  // Select a whole pair. A partial override must never borrow the other half from an alias.
  const pairs = [
    [env[`GHN_${tag}_PARTNER_TOKEN`], env[`GHN_${tag}_PARTNER_SHOP_ID`]],
    [env[`GHN_PARTNER_TOKEN_${tag}`], env[`GHN_PARTNER_SHOP_ID_${tag}`]],
  ];
  if (tag === 'SANDBOX')
    pairs.push([env.GHN_PARTNER_TOKEN_STAGING, env.GHN_PARTNER_SHOP_ID_STAGING]);
  const [token, shopId] = pairs.find((pair) => pair.some((value) => value !== undefined)) ?? [];
  return token && /^[!-~]+$/.test(token) && shopId && /^[1-9]\d*$/.test(shopId)
    ? { token, shopId }
    : null;
}

/** Only credential destinations with a known account environment may receive shop tokens. */
export function ghnOrigin(raw: string | undefined) {
  const origin = (raw ?? GHN_STAGING).replace(/\/$/, '');
  if (origin !== GHN_STAGING && origin !== GHN_PRODUCTION) return null;
  return origin;
}
