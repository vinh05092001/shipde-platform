import type { GhnPartnerSettings } from '@shipde/config';
import { openCarrierToken } from './ghn-partner';
import type { PrismaService } from '../prisma/prisma.service';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type { CarrierVault } from '../carrier-accounts/carrier-vault';

export type AccountTarget = {
  merchant_id: string;
  carrier_account_id: string;
  carrier_code: string;
  environment: string;
};
export type GhnCredentials = { token: string; shopId: string };
export type OpenCredentials = (
  target: AccountTarget,
  mutation: boolean,
  capability?: 'SERVICEABILITY' | 'LOOKUP_BY_CLIENT_REF' | 'TRACKING_POLL' | 'QUOTE' | 'EDD'
) => Promise<
  | GhnCredentials
  | null
  | { kind: 'NOT_SENT'; failure_code: 'CARRIER_UNSUPPORTED' | 'CARRIER_UNAVAILABLE' }
>;

export function accountCredentials(
  db: PrismaService,
  vault: CarrierVault,
  registry: Pick<CapabilityRegistry, 'check'>,
  carrier: 'GHN' | 'GHTK' | 'VIETTEL_POST' = 'GHN',
  config: GhnPartnerSettings = {}
): OpenCredentials {
  return async (
    { merchant_id, carrier_account_id: account_id, carrier_code, environment },
    mutation,
    capability
  ) => {
    if (!vault.ready || carrier_code !== carrier) return null;
    return db.$transaction(
      async (tx) => {
        const account = await tx.carrierAccount.findFirst({
          where: {
            merchant_id,
            id: account_id,
            carrier_code: carrier,
            environment,
            status: 'ACTIVE',
            ...(mutation && { permission_profile: 'ACTION' }),
          },
          select: {
            external_account_ref: true,
            encrypted_credentials: true,
            credential_mode: true,
          },
        });
        if (
          !account ||
          // GHN and Viettel Post bind a numeric shop/inventory id; GHTK binds no shop reference.
          (carrier !== 'GHTK' && !/^[1-9]\d{0,31}$/.test(account.external_account_ref ?? ''))
        )
          return null;
        if (capability) {
          const decision = await registry.check(tx, { merchant_id, account_id, capability });
          if (!decision.allowed)
            return {
              kind: 'NOT_SENT' as const,
              failure_code:
                decision.outcome === 'TEMPORARILY_UNAVAILABLE'
                  ? ('CARRIER_UNAVAILABLE' as const)
                  : ('CARRIER_UNSUPPORTED' as const),
            };
        }
        const version = await tx.carrierCredentialVersion.findFirst({
          where: {
            merchant_id,
            account_id,
            id: account.encrypted_credentials,
            status: 'CURRENT',
            OR: [{ expires_at: null }, { expires_at: { gt: new Date() } }],
          },
          select: { id: true, ciphertext: true },
        });
        if (
          !version ||
          (account.credential_mode === 'PLATFORM_PARTNER') !==
            version.ciphertext.startsWith('PLATFORM_PARTNER:')
        )
          return null;
        return {
          shopId: account.external_account_ref ?? '',
          token: openCarrierToken(
            vault,
            { merchant_id, account_id, version_id: version.id },
            version.ciphertext,
            carrier,
            environment,
            config
          ),
        };
      },
      { isolationLevel: 'RepeatableRead' }
    );
  };
}
