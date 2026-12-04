import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type {
  ClaimStatusEnum,
  DiscrepancyStatusEnum,
  DiscrepancyTypeEnum,
  RoleEnum,
  ShipmentStatusEnum,
} from '@prisma/client';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

/** FEAT-DASH-03 HTTP fixtures: sessions, shipments, findings, claims and statement data. */
export function fixtures(app: NestExpressApplication, db: PrismaService) {
  async function session(
    merchant: string,
    role: RoleEnum,
    warehouse_scopes: string[] = [],
    custom_role_id: string | null = null
  ) {
    const user = await db.user.create({
      data: {
        merchant_id: merchant,
        full_name: 'Audit dashboard fixture',
        password_hash: 'fixture',
        role,
        status: 'active',
        store_scopes: ['*'],
        warehouse_scopes,
        custom_role_id,
      },
    });
    const sid = randomUUID();
    const { token } = signAccessToken(
      { sub: user.id, sid, mid: merchant, role, st: 'ACTIVE' },
      resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
      3600
    );
    const { SessionService } = await import('../session/session.service.js');
    await app
      .get(SessionService)
      .create({ sessionId: sid, userId: user.id, merchantId: merchant, token });
    return { token, userId: user.id };
  }

  async function shipment(
    merchant: string,
    account: string,
    status: ShipmentStatusEnum,
    warehouse_id: string | null = null
  ) {
    const code = `AUD-${randomUUID()}`;
    const order = await db.order.create({
      data: {
        merchant_id: merchant,
        order_code: code,
        recipient_name: 'Fixture',
        recipient_phone: '0000000000',
        recipient_province: 'Test',
        recipient_address: 'Test',
        created_at: new Date(),
      },
    });
    const row = await db.shipment.create({
      data: {
        merchant_id: merchant,
        order_id: order.id,
        order_code: code,
        carrier_code: 'GHN',
        carrier_account_id: account,
        tracking_code: code.toUpperCase(),
        current_status: status,
        warehouse_id,
      },
    });
    return row;
  }

  async function finding(
    s: { id: string; merchant_id: string; tracking_code: string },
    type: DiscrepancyTypeEnum,
    status: DiscrepancyStatusEnum,
    amount: bigint,
    merchant_id = s.merchant_id
  ) {
    await db.discrepancy.create({
      data: {
        merchant_id,
        shipment_id: s.id,
        tracking_code: s.tracking_code,
        type,
        status,
        amount,
      },
    });
  }

  async function claim(
    s: { id: string; merchant_id: string },
    status: ClaimStatusEnum,
    accepted: bigint,
    recovered: bigint,
    merchant_id = s.merchant_id
  ) {
    await db.claim.create({
      data: {
        merchant_id,
        shipment_id: s.id,
        claim_type: 'FEE',
        status,
        accepted_amount: accepted,
        recovered_amount: recovered,
        deadline_at: new Date(Date.now() + 86_400_000),
      },
    });
  }

  /** Statement rows (1 exact, 2 unmatched) and import lines (1 valid, 1 error) of one shop. */
  async function quality(shop: string, mine: string, matched: string, createdBy: string) {
    await db.carrierStatement.create({
      data: {
        merchant_id: shop,
        carrier_account_id: mine,
        period_start: new Date('2026-11-01'),
        period_end: new Date('2026-11-30'),
        checksum: randomUUID().replace(/-/g, ''),
        file_storage_key: `fixture/${randomUUID()}`,
        rows: {
          create: (['MATCHED_EXACT', 'UNMATCHED', 'UNMATCHED'] as const).map((match_status, i) => ({
            line_number: i + 1,
            tracking_code: 'FIXTURE',
            fee_type: 'COD',
            raw_data: {},
            match_status,
            matched_shipment_id: match_status === 'MATCHED_EXACT' ? matched : null,
          })),
        },
      },
    });
    const imp = await db.carrierStatementImport.create({
      data: {
        merchant_id: shop,
        carrier_account_id: mine,
        revision: 1,
        status: 'BLOCKED',
        file_name: 'fixture.csv',
        file_size_bytes: 1,
        file_sha256: '0'.repeat(64),
        storage_path: `fixture/${randomUUID()}`,
        mapping_version: 1,
        normalization_version: 1,
        line_count: 2,
        error_line_count: 1,
        warning_line_count: 0,
        batches: [],
        created_by: createdBy,
      },
    });
    await db.carrierStatementImportLine.createMany({
      data: (['VALID', 'ERROR'] as const).map((status, i) => ({
        import_id: imp.id,
        merchant_id: shop,
        row_number: i + 1,
        status,
        raw_payload: {},
        raw_sha256: '0'.repeat(64),
        // A non-ERROR line carries every reported value (FEAT-IMP-04 complete check).
        // An ERROR line carries its issues; a VALID line carries none (IMP-04 issues check).
        ...(status === 'ERROR'
          ? { issues: [{ field: 'waybill', code: 'REQUIRED', severity: 'ERROR' }] }
          : {
              waybill: `DQ-${i + 1}`,
              batch_ref: 'DQ',
              reported_on: new Date('2026-12-01T00:00:00Z'),
              cod_vnd: 0n,
              fee_base_vnd: 0n,
              fee_surcharge_vnd: 0n,
              fee_cod_vnd: 0n,
              fee_insurance_vnd: 0n,
              fee_return_vnd: 0n,
              fee_vat_vnd: 0n,
              fee_total_vnd: 0n,
            }),
      })),
    });
  }

  return { session, shipment, finding, claim, quality };
}
