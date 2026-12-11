import { createHash } from 'node:crypto';
import { redactSensitiveData } from '@shipde/config';
import type { components } from '@shipde/contracts';
import { CanonicalApiException as ApiError } from '../auth/auth.service';
import { boundedText } from '../tracking-poll/ghn-tracking-answer';
import type { AccountTarget, GhnCredentials, OpenCredentials } from './ghn-credentials';

type Result = components['schemas']['CarrierStationResponse'];
type Get = (account: GhnCredentials, path: string, signal: AbortSignal) => Promise<Response>;
const DAY = 24 * 60 * 60 * 1000;
const textOrNull = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);

export function stationUnavailable() {
  return new ApiError(503, 'CARRIER_UNAVAILABLE', 'Chưa thể tra cứu bưu cục GHN', true);
}

function coordinate(value: unknown, bound: number): value is number {
  return typeof value === 'number' && Math.abs(value) <= bound;
}

function project(row: unknown): Result['stations'] {
  if (!row || typeof row !== 'object') return [];
  const station = row as Record<string, unknown>;
  const { locationId: id, latitude: lat, longitude: lng } = station;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return [];
  if (!coordinate(lat, 90) || !coordinate(lng, 180)) return [];
  return [
    {
      id,
      name: textOrNull(station.locationName),
      address: textOrNull(station.address),
      ward: textOrNull(station.wardName),
      district: textOrNull(station.districtName),
      province: textOrNull(station.provinceName),
      lat,
      lng,
    },
  ];
}

async function decode(res: Response, token: string) {
  if (![200, 400, 422].includes(res.status)) {
    await res.body?.cancel();
    throw stationUnavailable();
  }
  const body = await boundedText(res);
  if (!body || body.includes(token)) throw stationUnavailable();
  const envelope = JSON.parse(body);
  if (envelope?.code !== res.status) throw stationUnavailable();
  if (res.status === 422 && envelope.code_message === 'SECURITY_CHECK_FAILED')
    throw new ApiError(
      422,
      'CARRIER_STATION_PERMISSION_REQUIRED',
      'GHN chưa cấp quyền tra bưu cục cho tài khoản này — liên hệ GHN để mở'
    );
  if (
    res.status === 400 &&
    ['USER_ERR_COMMON', 'STATION_INVALID'].includes(envelope.code_message)
  ) {
    const message = textOrNull(envelope.message);
    if (message && !message.includes(token) && redactSensitiveData(message) === message)
      throw new ApiError(400, 'CARRIER_REJECTED', message);
  }
  if (res.status !== 200 || !Array.isArray(envelope.data) || envelope.data.length > 50)
    throw stationUnavailable();
  return (envelope.data as unknown[]).flatMap(project);
}

export class GhnStationClient {
  private readonly cache = new Map<string, { result: Result; expires: number }>();
  constructor(
    private readonly environment: string,
    private readonly credentials: OpenCredentials,
    private readonly get: Get,
    private readonly timeoutMs: number
  ) {}

  async list(target: AccountTarget, district: number, ward?: string): Promise<Result> {
    if (target.carrier_code !== 'GHN' || target.environment !== this.environment)
      throw stationUnavailable();
    try {
      const signal = AbortSignal.timeout(this.timeoutMs);
      const account = await this.credentials(target, false);
      if (!account || 'kind' in account) throw stationUnavailable();
      // Check the current credential even on hits. Rotation and shop changes invalidate the key.
      const fingerprint = createHash('sha256').update(account.token).digest('hex');
      const key = JSON.stringify([
        target.merchant_id,
        target.carrier_account_id,
        account.shopId,
        fingerprint,
        district,
        ward,
      ]);
      const cached = this.cache.get(key);
      if (cached && cached.expires > Date.now()) return cached.result;
      const params = new URLSearchParams({
        district_id: String(district),
        offset: '0',
        limit: '50',
      });
      if (ward !== undefined) params.set('ward_code', ward);
      const response = await this.get(account, 'station/get?' + params, signal);
      const stations = await decode(response, account.token);
      const now = Date.now();
      const result: Result = {
        stations,
        source: 'GHN station/get',
        fetched_at: new Date(now).toISOString(),
      };
      this.cache.delete(key);
      const oldest = this.cache.keys().next();
      if (this.cache.size >= 256 && !oldest.done) this.cache.delete(oldest.value);
      this.cache.set(key, { result, expires: now + DAY });
      return result;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw stationUnavailable();
    }
  }
}
