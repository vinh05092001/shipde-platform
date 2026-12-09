import { timingSafeEqual } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { uuid } from '../carrier-accounts/carrier-account-input';
import type { CarrierVault } from '../carrier-accounts/carrier-vault';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { isKeyVersionAccepted } from '../carrier-webhooks/carrier-webhooks.service';
import { signatureRejected } from '../carrier-webhooks/webhook-signature';
import { record } from '../ghn/ghn-client';
import type { AccountTarget } from '../ghn/ghn-credentials';
import type { PrismaService } from '../prisma/prisma.service';
import { WAYBILL, type CarrierLookupRequest } from '../shipment-create/carrier-create-gateway';
import type { CarrierCancelRequest } from '../shipment-cancel/cancel-gateway';
import { rfc3339 } from '../tracking-poll/rfc3339';
import { advanceShipmentStatus, applyCarrierScans } from '../tracking-poll/apply-scans';
import { isOwnReference } from './viettel-client';

const unresolved = { kind: 'UNKNOWN' } as const;
const unsupported = { kind: 'UNSUPPORTED' } as const;
const invalid = () =>
  new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu trạng thái Viettel Post không hợp lệ'
  );

function occurredAt(value: unknown) {
  if (typeof value !== 'string') return null;
  // The partner console also uses local Vietnam time in day/month/year format.
  const local = /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d:\d\d:\d\d)$/.exec(value);
  return rfc3339(local ? `${local[3]}-${local[2]}-${local[1]}T${local[4]}+07:00` : value);
}

/**
 * Claim and project each authenticated scan once, including callbacks that beat shipment creation.
 * D13: the shared intake helpers append the events and advance `current_status` and `delivered_at`
 * in the caller's transaction, exactly as the shared webhook processor does.
 */
export async function projectViettelHistory(
  tx: Prisma.TransactionClient,
  shipment_id: string,
  scope: { merchant_id: string; carrier_account_id: string; environment: string; waybill: string }
) {
  const scans = await tx.viettelPostStatusEvent.updateManyAndReturn({
    where: { ...scope, waybill: scope.waybill.toUpperCase(), projected: false },
    data: { projected: true },
    select: { raw_status: true, occurred_at: true },
  });
  if (!scans.length) return;
  const shipment = {
    id: shipment_id,
    merchant_id: scope.merchant_id,
    carrier_code: 'VIETTEL_POST' as const,
  };
  await applyCarrierScans(tx, shipment, scans, 'WEBHOOK');
  await advanceShipmentStatus(tx, shipment);
}

export class ViettelStatus {
  constructor(
    private readonly db: PrismaService,
    private readonly vault: CarrierVault,
    private readonly registry: CapabilityRegistry,
    private readonly environment: string
  ) {}
  private scope(target: AccountTarget) {
    return {
      merchant_id: target.merchant_id,
      carrier_account_id: target.carrier_account_id,
      environment: this.environment,
      account: {
        carrier_code: 'VIETTEL_POST' as const,
        status: 'ACTIVE',
        environment: this.environment,
      },
    };
  }
  /**
   * D8 (FEAT-CAR-10 D10/D14): with no positive evidence, a lookup that can never be answered is
   * UNSUPPORTED so reconciliation goes to MANUAL at once. That is another environment or carrier,
   * an account that is no longer active here, or one refused status webhooks. A temporary
   * capability outage stays UNKNOWN and waits.
   */
  private async unanswered(target: AccountTarget) {
    const { merchant_id, carrier_account_id: account_id } = target;
    return this.db.$transaction(async (tx) => {
      const account = await tx.carrierAccount.findFirst({
        where: {
          merchant_id,
          id: account_id,
          carrier_code: 'VIETTEL_POST',
          environment: this.environment,
          status: 'ACTIVE',
        },
        select: { id: true },
      });
      if (!account) return unsupported;
      const decision = await this.registry.check(tx, {
        merchant_id,
        account_id,
        capability: 'STATUS_WEBHOOK',
      });
      return decision.allowed || decision.outcome === 'TEMPORARILY_UNAVAILABLE'
        ? unresolved
        : unsupported;
    });
  }
  async byReference(r: CarrierLookupRequest) {
    if (r.environment !== this.environment || r.carrier_code !== 'VIETTEL_POST') return unsupported;
    const rows = await this.db.viettelPostStatusEvent.groupBy({
      by: ['waybill'],
      where: { ...this.scope(r), client_reference: r.client_reference },
      orderBy: { waybill: 'asc' },
      take: 2,
    });
    if (!rows.length) return this.unanswered(r);
    const [{ waybill }] = rows;
    // D12: our own reference is never a waybill.
    if (rows.length > 1 || isOwnReference(waybill, r.client_reference)) return unresolved;
    // D14: a waybill also scanned under another reference cannot confirm either command.
    const conflict = await this.db.viettelPostStatusEvent.findFirst({
      where: {
        ...this.scope(r),
        waybill,
        client_reference: { not: r.client_reference },
        AND: [{ client_reference: { not: null } }],
      },
      select: { client_reference: true },
    });
    return conflict ? unresolved : { kind: 'FOUND', waybill_code: waybill };
  }
  async detail(r: CarrierCancelRequest) {
    if (r.environment !== this.environment || r.carrier_code !== 'VIETTEL_POST') return unsupported;
    // D15: a lookup that can no longer be answered goes to MANUAL even when earlier scans exist.
    const reachable = await this.unanswered(r);
    if (reachable.kind === 'UNSUPPORTED') return reachable;
    const rows = await this.db.viettelPostStatusEvent.findMany({
      where: { ...this.scope(r), waybill: r.tracking_code.toUpperCase() },
      orderBy: [{ occurred_at: 'desc' }, { raw_status: 'desc' }],
      take: 2,
      select: { raw_status: true, occurred_at: true },
    });
    const latest = rows[0];
    if (!latest) return unresolved;
    if (latest.occurred_at.getTime() === rows[1]?.occurred_at.getTime()) return unresolved;
    // Earlier active scans cannot resolve an ambiguous cancel or authorize another write.
    return latest.raw_status === '107' || latest.raw_status === '503'
      ? { kind: 'CANCELLED' }
      : unresolved;
  }
  async receive(id: string, versionText: unknown, raw: Buffer, nowMs = Date.now()) {
    if (!uuid.test(id) || typeof versionText !== 'string' || !/^[1-9]\d{0,5}$/.test(versionText))
      throw signatureRejected();
    const version = Number(versionText);
    const account_id = id.toLowerCase();
    let payload: Record<string, unknown>;
    try {
      payload = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
    } catch {
      throw invalid();
    }
    const token = payload.TOKEN;
    if (
      typeof token !== 'string' ||
      !/^[a-f0-9]{64}$/.test(token) ||
      !timingSafeEqual(Buffer.from(token, 'hex'), this.vault.webhookSecret(account_id, version))
    )
      throw signatureRejected();
    const data = record(payload.DATA);
    const rawWaybill = data.ORDER_NUMBER;
    const waybill =
      typeof rawWaybill === 'number' && Number.isSafeInteger(rawWaybill) && rawWaybill > 0
        ? String(rawWaybill)
        : rawWaybill;
    const reference = data.ORDER_REFERENCE;
    const when = occurredAt(data.ORDER_STATUSDATE);
    const status = String(data.ORDER_STATUS);
    if (
      typeof waybill !== 'string' ||
      !WAYBILL.test(waybill) ||
      !when ||
      when.getTime() > nowMs + 300_000 ||
      !['number', 'string'].includes(typeof data.ORDER_STATUS) ||
      !/^\d{3}$/.test(status)
    )
      throw invalid();
    // D12: a reference that is also the waybill is not evidence for any command.
    const client_reference =
      typeof reference === 'string' &&
      /^SD[0-9A-F]{32}$/.test(reference) &&
      !isOwnReference(waybill, reference)
        ? reference
        : null;
    if (waybill.toLowerCase().includes(token)) throw invalid();
    const receipt = await this.db.$transaction(
      async (tx) => {
        const account = await tx.carrierAccount.findFirst({
          where: {
            id: account_id,
            carrier_code: 'VIETTEL_POST',
            environment: this.environment,
            status: 'ACTIVE',
          },
          select: {
            merchant_id: true,
            webhook_secret_version: true,
            webhook_secret_previous_version: true,
            webhook_secret_previous_expires_at: true,
          },
        });
        if (!account || !isKeyVersionAccepted(account, version, nowMs)) throw signatureRejected();
        const { merchant_id } = account;
        if (
          !(
            await this.registry.check(tx, { merchant_id, account_id, capability: 'STATUS_WEBHOOK' })
          ).allowed
        )
          throw signatureRejected();
        const scope = {
          merchant_id,
          carrier_account_id: account_id,
          environment: this.environment,
          waybill: waybill.toUpperCase(),
        };
        const inserted = await tx.viettelPostStatusEvent.createMany({
          data: { ...scope, client_reference, raw_status: status, occurred_at: when },
          skipDuplicates: true,
        });
        const shipment = await tx.shipment.findFirst({
          where: {
            merchant_id,
            carrier_account_id: account_id,
            carrier_code: 'VIETTEL_POST',
            tracking_code: scope.waybill,
          },
          select: { id: true },
        });
        if (shipment) await projectViettelHistory(tx, shipment.id, scope);
        return {
          awaitingShipment: !!client_reference && !shipment,
          status: inserted.count ? ('ACCEPTED' as const) : ('DUPLICATE' as const),
        };
      },
      { isolationLevel: 'Serializable' }
    );
    // Persist positive evidence for reconciliation first. A redelivery also closes the race
    // where the callback and shipment creation could not yet see each other's transaction.
    if (receipt.awaitingShipment)
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Vận đơn đang được đồng bộ',
        true
      );
    return { status: receipt.status };
  }
}
