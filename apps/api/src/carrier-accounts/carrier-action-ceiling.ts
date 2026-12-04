import type { Prisma } from '@prisma/client';
import { auditCorrelationId } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';

/**
 * FEAT-CAR-03 D-CMD1: the shop's permission-profile ceiling for carrier commands. Only the stored
 * value ACTION lets Ship Dễ act on the carrier account; OBSERVE, a legacy null and anything else
 * stop the command before dispatch. Actor, capability and command checks still follow under ACTION.
 */
export function permitsCarrierAction(profile: string | null | undefined): boolean {
  return profile === 'ACTION';
}

/** D-CMD2: the canonical refusal; the account is observe-only, so nothing was sent or recorded. */
export function actionNotPermitted(): CanonicalApiException {
  return new CanonicalApiException(
    409,
    'CARRIER_ACTION_NOT_PERMITTED',
    'Tài khoản hãng vận chuyển chỉ được phép theo dõi; Ship Dễ chưa được phép thao tác trên tài khoản này',
    false,
    'GRANT_CARRIER_ACTION'
  );
}

export type ActionDenial = {
  merchant_id: string;
  user_id: string;
  entity_type: string;
  entity_id: string;
  carrier_account_id: string;
  command: string;
  permission_profile: string | null;
  correlation_id: string;
};

/**
 * D-CMD3: commits one audit row for the refusal, then throws the canonical 409. The caller invokes
 * it after its planning transaction ended, so the row survives the refusal. Ids, the command name
 * and the stored profile only; the correlation id only when it is a UUID.
 */
export async function denyCarrierAction(
  client: { auditLog: Prisma.TransactionClient['auditLog'] },
  denial: ActionDenial
): Promise<never> {
  await client.auditLog.create({
    data: {
      merchant_id: denial.merchant_id,
      user_id: denial.user_id,
      actor: denial.user_id,
      action: 'CARRIER_ACTION_DENIED',
      entity_type: denial.entity_type,
      entity_id: denial.entity_id,
      new_value: {
        correlation_id: auditCorrelationId(denial.correlation_id),
        carrier_account_id: denial.carrier_account_id,
        command: denial.command,
        permission_profile: denial.permission_profile,
      },
    },
  });
  throw actionNotPermitted();
}
