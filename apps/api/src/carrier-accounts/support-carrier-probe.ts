import { Inject, Injectable } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { supportAccessRequired } from '../support-access/support-grant.guard';
import { readConnectResult } from './connect-result';
import { uuid } from './carrier-account-input';
import {
  accountProbe,
  CARRIER_PROBE,
  type CarrierProbes,
  classify,
  probeOnce,
} from './carrier-probe';
import { assertCarrierSupport, type CarrierSupport } from './carrier-support-access';
import { CarrierVault } from './carrier-vault';
import { PROBE_TIMEOUT_MS } from './connection-test.service';

@Injectable()
export class SupportCarrierProbe {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CARRIER_PROBE) private readonly probes: CarrierProbes,
    @Inject(CarrierVault) private readonly vault: CarrierVault
  ) {}

  result(actor: ActorContext, support: CarrierSupport, account: string, command: string) {
    return readConnectResult(this.db, support, actor, account, command);
  }

  // This is a diagnostic, never CAR-04's state-changing test/evidence path.
  async check(actor: ActorContext, support: CarrierSupport, id: string) {
    if (!actor.merchantId || !uuid.test(id)) throw supportAccessRequired();
    const merchant_id = actor.merchantId;
    const { account, version } = await this.db.$transaction(async (tx) => {
      await assertCarrierSupport(tx, actor, support, false);
      const account = await tx.carrierAccount.findFirst({
        where: { id, merchant_id, environment: { not: null } },
        select: {
          id: true,
          status: true,
          carrier_code: true,
          environment: true,
          external_account_ref: true,
          encrypted_credentials: true,
        },
      });
      if (!account?.environment) throw supportAccessRequired();
      if (!['TESTING', 'ACTIVE'].includes(account.status))
        throw new CanonicalApiException(
          409,
          'CARRIER_ACCOUNT_STATE_CONFLICT',
          'Trạng thái tài khoản không cho phép kiểm tra kết nối'
        );
      if (account.carrier_code === 'JT' && this.probes.jtCertificationPending) throw unavailable();
      const version = await tx.carrierCredentialVersion.findFirst({
        where: {
          merchant_id,
          account_id: id,
          id: account.encrypted_credentials,
          status: 'CURRENT',
          OR: [{ expires_at: null }, { expires_at: { gt: new Date() } }],
        },
        select: { id: true, ciphertext: true },
      });
      if (!version) throw unavailable();
      return { account, version };
    });
    const environment = account.environment as string;
    const probe = accountProbe(this.probes, account.carrier_code);
    if (!probe?.canProbe(environment, account.carrier_code)) throw unavailable();
    const ref = account.external_account_ref ?? '';
    const token = await this.db.$transaction(async (tx) => {
      await assertCarrierSupport(tx, actor, support, false);
      try {
        return this.vault.open(
          { merchant_id, account_id: id, version_id: version.id },
          version.ciphertext
        );
      } catch {
        // Vault errors can contain credential material. Preserve the diagnostic's closed outcome.
        return null;
      }
    });
    const recheckGrant = () =>
      this.db.$transaction(async (tx) => {
        await assertCarrierSupport(tx, actor, support, false);
      });
    // GHN checks at every page boundary. The other probes issue a single request.
    if (token !== null && account.carrier_code !== 'GHN') await recheckGrant();
    const input = {
      environment,
      carrierCode: account.carrier_code,
      shopId: ref || undefined,
      beforeRequest: recheckGrant,
    };
    const result =
      token === null
        ? classify({ kind: 'UNAVAILABLE' }, ref)
        : (await probeOnce(probe, () => token, input, ref, PROBE_TIMEOUT_MS)).result;
    await this.db.$transaction(async (tx) => {
      const current = await tx.carrierAccount.findFirst({
        where: {
          id,
          merchant_id,
          encrypted_credentials: version.id,
          environment,
          status: { in: ['TESTING', 'ACTIVE'] },
        },
        select: { id: true },
      });
      await assertCarrierSupport(tx, actor, support, false);
      if (!current) throw unavailable();
    });
    return { status: result.status, error_code: result.error_code };
  }
}

function unavailable() {
  return new CanonicalApiException(
    503,
    'CARRIER_VERIFICATION_UNAVAILABLE',
    'Chưa thể kiểm tra kết nối lúc này',
    true
  );
}
