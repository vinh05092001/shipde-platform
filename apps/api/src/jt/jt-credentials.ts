import type { CarrierVault } from '../carrier-accounts/carrier-vault';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type { AccountTarget } from '../ghn/ghn-credentials';
import type { PrismaService } from '../prisma/prisma.service';

export type JtShop = { customerCode: string; password: string };
export type OpenJtShop = (
  target: AccountTarget,
  mutation: boolean,
  tracking?: boolean
) => Promise<JtShop | 'UNSUPPORTED' | null>;

export function parseJtShop(plaintext: string, reference?: string | null): JtShop | null {
  try {
    const { customerCode, password } = JSON.parse(plaintext);
    if (
      typeof customerCode !== 'string' ||
      !customerCode.trim() ||
      (reference && reference !== customerCode) ||
      typeof password !== 'string' ||
      !password.length
    )
      return null;
    return { customerCode, password };
  } catch {
    return null;
  }
}

export function openJtShop(
  db: PrismaService,
  vault: CarrierVault,
  registry: CapabilityRegistry
): OpenJtShop {
  return async (
    { merchant_id, carrier_account_id: account_id, carrier_code, environment },
    mutation,
    tracking
  ) => {
    if (!vault.ready || carrier_code !== 'JT') return null;
    return db.$transaction(
      async (tx) => {
        const account = await tx.carrierAccount.findFirst({
          where: {
            merchant_id,
            id: account_id,
            carrier_code,
            environment,
            status: 'ACTIVE',
            ...(mutation && { permission_profile: 'ACTION' }),
          },
          select: { external_account_ref: true, encrypted_credentials: true },
        });
        if (!account) return tracking ? 'UNSUPPORTED' : null;
        if (tracking) {
          const decision = await registry.check(tx, {
            merchant_id,
            account_id,
            capability: 'TRACKING_POLL',
          });
          if (!decision.allowed)
            return decision.outcome === 'TEMPORARILY_UNAVAILABLE' ? null : 'UNSUPPORTED';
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
        if (!version) return null;
        return parseJtShop(
          vault.open({ merchant_id, account_id, version_id: version.id }, version.ciphertext),
          account.external_account_ref
        );
      },
      { isolationLevel: 'RepeatableRead' }
    );
  };
}
