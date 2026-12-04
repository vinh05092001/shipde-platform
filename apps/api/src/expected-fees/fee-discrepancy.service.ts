import { Inject, Injectable } from '@nestjs/common';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { EFFECTIVE_STATUS } from '../rate-versions/rate-effective.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { ExpectedFeeService, type FeeSnapshot } from './expected-fee.service';
import { feeDiscrepancyReport, MAX_LINES } from './fee-discrepancy-rules';
import { vatRuleOf } from './fee-vat-rule';

const LINE_SELECT = {
  import_id: true,
  row_number: true,
  batch_ref: true,
  reported_on: true,
  charged_weight_g: true,
  fee_base_vnd: true,
  fee_surcharge_vnd: true,
  fee_cod_vnd: true,
  fee_insurance_vnd: true,
  fee_return_vnd: true,
  fee_vat_vnd: true,
  import: { select: { revision: true } },
} as const;

/**
 * FEAT-AUD-03 A1: one shipment's carrier statement fee components against its expected fee.
 * Read-only; session, permissions, order scope, rate card and tiers come from the FEAT-AUD-01
 * snapshot, and the statement lines are read in that same snapshot.
 */
@Injectable()
export class FeeDiscrepancyService {
  constructor(@Inject(ExpectedFeeService) private readonly fees: ExpectedFeeService) {}

  /** AC-AUD-03-04: the denial audit holds no correlation value, not even a client UUID. */
  read(actor: ActorContext, id: string) {
    return this.fees.readShipment(actor, id, null, 'FEE_DISCREPANCY_READ_DENIED', (s) =>
      this.report(s)
    );
  }

  private async report({ tx, actor, shipment, inputs }: FeeSnapshot) {
    const merchant_id = actor.merchantId as string;
    // D1: statement lines belong to the carrier account; it must be inside the actor's grants
    // (the FEAT-IMP-04 rule), or the shipment is refused like a foreign one.
    const user = await tx.user.findFirst({
      where: { id: actor.userId, merchant_id },
      select: {
        role: true,
        custom_role_id: true,
        store_scopes: true,
        warehouse_scopes: true,
        carrier_account_scopes: true,
      },
    });
    if (!user) return null;
    const { role, custom_role_id, ...scopes } = user;
    const scope = accountScope({ owner: role === 'OWNER' && !custom_role_id, ...scopes });
    const account = await tx.carrierAccount.findFirst({
      where: { AND: [{ id: shipment.carrier_account_id, merchant_id }, scope] },
      select: { id: true },
    });
    if (!account) return null;
    // D3: lines of this shop's STAGED imports on the shipment's carrier account, matched on the
    // normalized waybill (MAT-01, exact; both sides are upper-case). ERROR lines never count.
    const rows = await tx.carrierStatementImportLine.findMany({
      where: {
        merchant_id,
        waybill: shipment.tracking_code,
        status: { not: 'ERROR' },
        import: {
          merchant_id,
          carrier_account_id: shipment.carrier_account_id,
          status: 'STAGED',
        },
      },
      orderBy: [{ import: { revision: 'asc' } }, { row_number: 'asc' }],
      take: MAX_LINES + 1,
      select: LINE_SELECT,
    });
    const vat = vatRuleOf(await this.vatTerms(tx, merchant_id, shipment, inputs.rate_date));
    return feeDiscrepancyReport(inputs, shipment.current_status, rows, vat);
  }

  /**
   * D8 (A2): the distinct VAT terms of the shop's APPROVED versions on the shipment's carrier account
   * covering its rate date (both ends inclusive, an open end covers every later date: FEAT-RATE-04).
   * Every service counts (a shipment records none); two groups are enough to know they disagree.
   */
  private vatTerms(
    tx: FeeSnapshot['tx'],
    merchant_id: string,
    shipment: FeeSnapshot['shipment'],
    rateDate: string
  ) {
    const on = new Date(`${rateDate}T00:00:00.000Z`);
    return tx.rateContractVersion.groupBy({
      by: ['vat_rate_bps', 'prices_include_vat', 'vat_rounding'],
      where: {
        merchant_id,
        carrier_account_id: shipment.carrier_account_id,
        status: EFFECTIVE_STATUS,
        effective_from: { lte: on },
        OR: [{ effective_to: null }, { effective_to: { gte: on } }],
      },
      orderBy: [{ vat_rate_bps: 'asc' }, { prices_include_vat: 'asc' }, { vat_rounding: 'asc' }],
      take: 2,
    });
  }
}
