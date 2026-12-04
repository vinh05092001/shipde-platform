import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true' (CI copies
 * .env.example and does not export DATABASE_URL). Never on CI=1 alone; otherwise fail closed.
 */
export function resolveDatabaseUrl(previous: string | undefined): string {
  const url =
    previous
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !url ||
    !parsed ||
    !parsed.protocol.startsWith('postgres') ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  ) {
    throw new Error('[FAIL_CLOSED] Manual match Supertests require a PostgreSQL DATABASE_URL.');
  }
  return url;
}

/** Per-run fixtures of one shop for the FEAT-MAT-03 HTTP suite; every key is unique per run. */
export class ManualMatchFixture {
  readonly lines: Record<string, string> = {};

  constructor(
    private readonly app: NestExpressApplication,
    private readonly db: PrismaService,
    private readonly shop: string
  ) {}

  async session(merchant: string, role: RoleEnum, warehouses = ['*']) {
    const user = await this.db.user.create({
      data: {
        merchant_id: merchant,
        full_name: 'Manual match fixture',
        password_hash: 'fixture',
        role,
        status: 'active',
        store_scopes: ['*'],
        warehouse_scopes: warehouses,
        carrier_account_scopes: ['*'],
      },
    });
    const sid = randomUUID();
    const { token } = signAccessToken(
      { sub: user.id, sid, mid: merchant, role, st: 'ACTIVE' },
      resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
      3600
    );
    const { SessionService } = await import('../session/session.service.js');
    await this.app
      .get(SessionService)
      .create({ sessionId: sid, userId: user.id, merchantId: merchant, token });
    return { token, sid };
  }

  async warehouse(code: string) {
    const row = await this.db.warehouse.create({
      data: {
        merchant_id: this.shop,
        code: `${code}-${randomUUID()}`,
        name: code,
        contact_name: 'Fixture',
        contact_phone: '0',
        address_line: 'Fixture',
        district: 'Fixture',
        city: 'Fixture',
        address_json: {},
      },
    });
    return row.id;
  }

  async account(warehouse_id: string) {
    const row = await this.db.carrierAccount.create({
      data: {
        merchant_id: this.shop,
        carrier_code: 'GHN',
        label: randomUUID(),
        encrypted_credentials: 'fixture',
        environment: 'sandbox',
        warehouse_id,
      },
    });
    return row.id;
  }

  async shipment(carrierAccount: string, warehouseId: string) {
    const code = `MAT03-${randomUUID()}`;
    const order = await this.db.order.create({
      data: {
        merchant_id: this.shop,
        order_code: code,
        recipient_name: 'Fixture',
        recipient_phone: '0000000000',
        recipient_province: 'Test',
        recipient_address: 'Test',
        created_at: new Date(),
      },
    });
    const row = await this.db.shipment.create({
      data: {
        merchant_id: this.shop,
        order_id: order.id,
        order_code: code,
        carrier_code: 'GHN',
        carrier_account_id: carrierAccount,
        tracking_code: code.toUpperCase(),
        current_status: 'DELIVERED',
        warehouse_id: warehouseId,
      },
    });
    return row.id;
  }

  /**
   * One import per status; the first BLOCKED line is an ERROR; IMP-04 CHECK constraints hold.
   * Returns the import id (A2 reads the queue per import).
   */
  async statementImport(account: string, status: 'STAGED' | 'BLOCKED', keys: string[]) {
    const row = await this.db.carrierStatementImport.create({
      data: {
        merchant_id: this.shop,
        carrier_account_id: account,
        revision: status === 'STAGED' ? 1 : 2,
        status,
        file_name: 'fixture.csv',
        file_size_bytes: 10,
        file_sha256: randomUUID().replace(/-/g, '').padEnd(64, '0'),
        storage_path: `s3://fixture/${randomUUID()}`,
        mapping_version: 1,
        normalization_version: 1,
        line_count: keys.length,
        error_line_count: status === 'BLOCKED' ? 1 : 0,
        warning_line_count: 0,
        batches: [],
        created_by: randomUUID(),
      },
    });
    for (const [i, key] of keys.entries()) {
      const error = status === 'BLOCKED' && i === 0;
      const amounts = {
        cod_vnd: 0n,
        fee_base_vnd: 1000n,
        fee_surcharge_vnd: 0n,
        fee_cod_vnd: 0n,
        fee_insurance_vnd: 0n,
        fee_return_vnd: 0n,
        fee_vat_vnd: 0n,
        fee_total_vnd: 1000n,
      };
      const line = await this.db.carrierStatementImportLine.create({
        data: {
          import_id: row.id,
          merchant_id: this.shop,
          row_number: i + 1,
          status: error ? 'ERROR' : 'VALID',
          raw_payload: {},
          raw_sha256: '0'.repeat(64),
          waybill: `WB-${key.toUpperCase()}`,
          batch_ref: 'B1',
          reported_on: new Date('2026-11-30'),
          ...(error
            ? { issues: [{ field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'ERROR' }] }
            : amounts),
        },
      });
      this.lines[key] = line.id;
    }
    return row.id;
  }
}
