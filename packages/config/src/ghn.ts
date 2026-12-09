export const GHN_STAGING = 'https://dev-online-gateway.ghn.vn';
export const GHN_PRODUCTION = 'https://online-gateway.ghn.vn';

/** Only credential destinations with a known account environment may receive shop tokens. */
export function ghnOrigin(raw: string | undefined) {
  const origin = (raw ?? GHN_STAGING).replace(/\/$/, '');
  if (origin !== GHN_STAGING && origin !== GHN_PRODUCTION) return null;
  return origin;
}
