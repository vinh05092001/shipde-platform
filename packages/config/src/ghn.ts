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
  return {
    GHN_OTP_LINKING: env.GHN_OTP_LINKING === 'true',
    GHN_PARTNER_TOKEN_SANDBOX: env.GHN_PARTNER_TOKEN_SANDBOX ?? env.GHN_PARTNER_TOKEN_STAGING,
    GHN_PARTNER_SHOP_ID_SANDBOX: env.GHN_PARTNER_SHOP_ID_SANDBOX ?? env.GHN_PARTNER_SHOP_ID_STAGING,
    GHN_PARTNER_TOKEN_PRODUCTION: env.GHN_PARTNER_TOKEN_PRODUCTION,
    GHN_PARTNER_SHOP_ID_PRODUCTION: env.GHN_PARTNER_SHOP_ID_PRODUCTION,
  };
}

export function ghnPartner(config: GhnPartnerSettings, environment: string) {
  if (environment !== 'production' && environment !== 'sandbox') return null;
  const env = environment === 'production' ? 'PRODUCTION' : 'SANDBOX';
  const token = config[`GHN_PARTNER_TOKEN_${env}`];
  const shopId = config[`GHN_PARTNER_SHOP_ID_${env}`];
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
