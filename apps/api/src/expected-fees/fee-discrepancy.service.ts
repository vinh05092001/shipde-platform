import { Inject, Injectable } from '@nestjs/common';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { EFFECTIVE_STATUS } from '../rate-versions/rate-effective.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { ExpectedFeeService, type FeeSnapshot } from './expected-fee.service';
import { feeDiscrepancyReport, MAX_LINES, type StatementFeeLine } from './fee-discrepancy-rules';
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
    // Resolve effective batches independently of the bounded history page. In particular, a
    // newer staged revision that removed this waybill still supersedes its old rows.
    const effective = await this.effectiveLines(tx, merchant_id, shipment);
    const vat = vatRuleOf(await this.vatTerms(tx, merchant_id, shipment, inputs.rate_date));
    return feeDiscrepancyReport(inputs, shipment.current_status, rows, vat, effective);
  }

  private async effectiveLines(
    tx: FeeSnapshot['tx'],
    merchantId: string,
    shipment: FeeSnapshot['shipment']
  ): Promise<StatementFeeLine[]> {
    const rows = await tx.$queryRaw<Array<Omit<StatementFeeLine, 'import'> & { revision: number }>>`
      SELECT l.import_id, l.row_number, l.batch_ref, l.reported_on, l.charged_weight_g,
             l.fee_base_vnd, l.fee_surcharge_vnd, l.fee_cod_vnd, l.fee_insurance_vnd,
             l.fee_return_vnd, l.fee_vat_vnd, i.revision
        FROM carrier_statement_import_lines l
        JOIN carrier_statement_imports i
          ON i.id = l.import_id AND i.merchant_id = l.merchant_id
       WHERE l.merchant_id = ${merchantId}::uuid
         AND i.carrier_account_id = ${shipment.carrier_account_id}::uuid
         AND l.waybill = ${shipment.tracking_code}
         AND l.status <> 'ERROR' AND i.status = 'STAGED'
         AND NOT EXISTS (
           SELECT 1
             FROM carrier_statement_imports newer
             JOIN carrier_statement_import_lines batch_line
               ON batch_line.import_id = newer.id AND batch_line.merchant_id = newer.merchant_id
            WHERE newer.merchant_id = i.merchant_id
              AND newer.carrier_account_id = i.carrier_account_id
              AND newer.status = 'STAGED'
              AND newer.revision > i.revision
              AND batch_line.batch_ref = l.batch_ref
              AND batch_line.status <> 'ERROR'
         )
       ORDER BY i.revision ASC, l.row_number ASC
       LIMIT ${MAX_LINES}
    `;
    return rows.map(({ revision, ...line }) => ({ ...line, import: { revision } }));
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
