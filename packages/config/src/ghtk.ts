export const GHTK_STAGING = 'https://services-staging.ghtklab.com';
export const GHTK_PRODUCTION = 'https://services.giaohangtietkiem.vn';

export function ghtkOrigin(raw: string | undefined) {
  const origin = (raw ?? GHTK_STAGING).replace(/\/$/, '');
  return origin === GHTK_STAGING || origin === GHTK_PRODUCTION ? origin : null;
}
