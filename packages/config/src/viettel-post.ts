export const VTP_DEVELOPMENT = 'https://partnerdev.viettelpost.vn';
export const VTP_PRODUCTION = 'https://partner.viettelpost.vn';

export function viettelPostOrigin(raw: string | undefined) {
  const origin = (raw || VTP_DEVELOPMENT).replace(/\/$/, '');
  return origin === VTP_DEVELOPMENT || origin === VTP_PRODUCTION ? origin : null;
}
