import type { CanonicalFieldError } from '../auth/auth.service';

export type WarehousePin = {
  latitude: string | null;
  longitude: string | null;
  location_source: 'OWNER_PIN' | null;
  location_pinned_at: Date | null;
};

type CoordinateInput = { latitude?: unknown; longitude?: unknown };

export function warehousePin(
  input: CoordinateInput,
  now = new Date()
): {
  errors: CanonicalFieldError[];
  data?: WarehousePin;
} {
  const { latitude, longitude } = input;
  if (latitude === undefined && longitude === undefined) return { errors: [] };
  const fail = (field: string, code: string, message: string) => ({
    errors: [{ field, code, message }],
  });
  if (latitude === null && longitude === null) {
    return {
      errors: [],
      data: { latitude: null, longitude: null, location_source: null, location_pinned_at: null },
    };
  }
  if (latitude == null || longitude == null) {
    return fail(
      'latitude',
      'COORDINATE_PAIR_REQUIRED',
      'Nhập cả vĩ độ và kinh độ, hoặc xóa cả hai.'
    );
  }
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 90) {
    return fail('latitude', 'INVALID_COORDINATE', 'Vĩ độ phải là số từ -90 đến 90.');
  }
  if (typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
    return fail('longitude', 'INVALID_COORDINATE', 'Kinh độ phải là số từ -180 đến 180.');
  }
  if (latitude < 8 || latitude > 24 || longitude < 102 || longitude > 118) {
    return fail(
      'latitude',
      'OUTSIDE_VIETNAM',
      'Vị trí kho phải nằm trong phạm vi tọa độ Việt Nam (vĩ độ 8–24, kinh độ 102–118).'
    );
  }
  return {
    errors: [],
    data: {
      latitude: latitude.toFixed(6),
      longitude: longitude.toFixed(6),
      location_source: 'OWNER_PIN',
      location_pinned_at: now,
    },
  };
}

type StoredPin = {
  latitude?: { toString(): string } | null;
  longitude?: { toString(): string } | null;
  location_source?: 'OWNER_PIN' | null;
  location_pinned_at?: Date | null;
};

/** Explicit serialization for both the API and audit JSON (Prisma Decimal is not plain JSON). */
export function warehousePinView(row: StoredPin) {
  return {
    latitude: row.latitude == null ? null : Number(row.latitude),
    longitude: row.longitude == null ? null : Number(row.longitude),
    location_source: row.location_source ?? null,
    location_pinned_at: row.location_pinned_at?.toISOString() ?? null,
  };
}
