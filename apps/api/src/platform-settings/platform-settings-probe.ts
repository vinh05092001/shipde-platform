import { Injectable } from '@nestjs/common';
import { GHN_PRODUCTION, GHN_STAGING } from '@shipde/config';
import { GhnProbe } from '../carrier-accounts/carrier-probe';
import type { CarrierSetting, Value } from './platform-setting-values';

export type CheckResult = 'VERIFIED' | 'DENIED' | 'UNAVAILABLE' | 'UNSET' | 'TEST_ACCOUNT_REQUIRED';

@Injectable()
export class PlatformSettingsProbe {
  check(key: CarrierSetting, value: Value): Promise<CheckResult> {
    return checkPlatformCarrier(key, value);
  }
}

export async function checkPlatformCarrier(
  key: CarrierSetting,
  value: Value,
  fetcher?: ConstructorParameters<typeof GhnProbe>[1]
): Promise<CheckResult> {
  // The existing J&T probe requires a separate shop credential including a password.
  // A platform operator must not borrow a tenant's credential or fabricate probe success.
  if (key.startsWith('jt_')) return 'TEST_ACCOUNT_REQUIRED';
  const environment = key.endsWith('_production') ? 'production' : 'sandbox';
  const probe = new GhnProbe(
    {
      sandbox: GHN_STAGING + '/shiip/public-api',
      production: GHN_PRODUCTION + '/shiip/public-api',
    },
    fetcher,
    'GET'
  );
  const result = await probe.probe(
    { environment, token: value.primary, shopId: value.secondary },
    AbortSignal.timeout(5000)
  );
  if (result.kind === 'AUTHENTICATED') {
    if (value.secondary && result.shops.includes(value.secondary)) return 'VERIFIED';
    return result.truncated ? 'UNAVAILABLE' : 'DENIED';
  }
  return result.kind === 'REJECTED' ? 'DENIED' : 'UNAVAILABLE';
}
