import type { PlatformSettingsRuntime } from '../platform-settings/platform-settings-runtime';
import type { PrismaService } from '../prisma/prisma.service';
export type PartnerSettings = Pick<PlatformSettingsRuntime, 'ghnPartner'>;
import type { CarrierVault } from '../carrier-accounts/carrier-vault';

export const partnerRef = (environment: string, shopId: string) =>
  `PLATFORM_PARTNER:${environment}:${shopId}`;

export async function openCarrierToken(
  vault: CarrierVault,
  address: Parameters<CarrierVault['open']>[0],
  ciphertext: string,
  carrier: string,
  environment: string,
  settings?: PartnerSettings,
  db?: Pick<PrismaService, 'platformSetting'>
) {
  if (!ciphertext.startsWith('PLATFORM_PARTNER:')) return vault.open(address, ciphertext);
  const partner = carrier === 'GHN' && (await settings?.ghnPartner(environment, db));
  if (!partner || ciphertext !== partnerRef(environment, partner.shopId))
    throw new Error('Partner credential unavailable');
  return partner.token;
}
