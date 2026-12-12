import { Inject, Injectable } from '@nestjs/common';
import { CanonicalApiException as ApiError } from '../auth/auth.service';
import { accountId } from '../carrier-credentials/credential-input';
import {
  accountScope,
  assertLiveSession,
  forbidden,
  loadGrants,
} from '../carrier-accounts/carrier-account-scope';
import { PlatformSettingsRuntime } from '../platform-settings/platform-settings-runtime';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { GhnClient } from './ghn-client';
import { stationUnavailable } from './ghn-stations';

export const STATION_READ = 'iam:carrier_catalog:read';

@Injectable()
export class CarrierStationsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(GhnClient) private readonly ghn: GhnClient | null,
    @Inject(PlatformSettingsRuntime) private readonly settings: PlatformSettingsRuntime
  ) {}

  async list(actor: ActorContext, id: string, district: unknown, ward: unknown) {
    const merchant_id = actor.merchantId;
    if (!merchant_id) return forbidden();
    const account = await this.db.$transaction(
      async (tx) => {
        await assertLiveSession(tx, actor);
        const permissions = await this.rbac.getActorPermissions(actor, tx);
        const grants = await loadGrants(tx, actor, new Set(permissions), STATION_READ);
        return tx.carrierAccount.findFirst({
          where: { AND: [{ id: accountId(id), merchant_id }, accountScope(grants)] },
          select: { id: true, carrier_code: true, environment: true },
        });
      },
      { isolationLevel: 'RepeatableRead' }
    );
    if (!account)
      throw new ApiError(404, 'CARRIER_ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản hãng');
    if (account.carrier_code !== 'GHN')
      throw new ApiError(
        409,
        'CARRIER_STATIONS_UNSUPPORTED',
        'Hãng này chưa hỗ trợ tra cứu bưu cục'
      );
    if (
      typeof district !== 'string' ||
      !/^[1-9]\d*$/.test(district) ||
      Number(district) > 2147483647 ||
      (ward !== undefined && (typeof ward !== 'string' || !/^\S{1,64}$/u.test(ward)))
    ) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Mã quận/huyện hoặc phường/xã không hợp lệ');
    }
    const enabled = await this.settings.flag('ghn_station_lookup').catch(() => {
      throw stationUnavailable();
    });
    if (!enabled) throw new ApiError(503, 'STATION_LOOKUP_DISABLED', 'Tra cứu bưu cục đang tắt');
    if (!this.ghn || !account.environment) throw stationUnavailable();
    return this.ghn.stations.list(
      {
        merchant_id,
        carrier_account_id: account.id,
        carrier_code: account.carrier_code,
        environment: account.environment,
      },
      Number(district),
      ward
    );
  }
}
