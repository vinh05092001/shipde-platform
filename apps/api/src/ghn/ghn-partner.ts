import { ghnPartner, type GhnPartnerSettings } from '@shipde/config';
import type { CarrierVault } from '../carrier-accounts/carrier-vault';

export const partnerRef = (environment: string, shopId: string) =>
  `PLATFORM_PARTNER:${environment}:${shopId}`;

export function openCarrierToken(
  vault: CarrierVault,
  address: Parameters<CarrierVault['open']>[0],
  ciphertext: string,
  carrier: string,
  environment: string,
  config: GhnPartnerSettings
) {
  if (!ciphertext.startsWith('PLATFORM_PARTNER:')) return vault.open(address, ciphertext);
  const partner = carrier === 'GHN' && ghnPartner(config, environment);
  if (!partner || ciphertext !== partnerRef(environment, partner.shopId))
    throw new Error('Partner credential unavailable');
  return partner.token;
}
