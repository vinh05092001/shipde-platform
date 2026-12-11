const DECIMAL = /^-?\d+(?:\.\d+)?$/;
export const SOURCE = 'Open Admin Data';
export const LICENSE = 'CC BY 4.0';

type Point = { ward_code: string; latitude: string; longitude: string };
type RecordLike = Record<string, unknown>;

const record = (value: unknown): RecordLike | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordLike) : null;

function coordinate(value: unknown, min: number, max: number): string | null {
  if (typeof value !== 'string' || !DECIMAL.test(value)) return null;
  const number = Number(value);
  return number >= min && number <= max ? number.toFixed(6) : null;
}

/** The published array uses code.id and geo.lat / geo.lon decimal strings. Keep leading zeros. */
export function planWardPoints(input: unknown, knownCodes: ReadonlySet<string>) {
  if (!Array.isArray(input) || input.length === 0) throw new Error('INVALID_WARD_DATASET');
  const seen = new Set<string>();
  const points: Point[] = [];
  const matched = new Set<string>();
  const unmatched: string[] = [];
  const missingCoordinates: string[] = [];
  for (const entry of input) {
    const row = record(entry);
    const code = record(row?.code)?.id;
    if (
      typeof code !== 'string' ||
      !/^\d{5}$/.test(code) ||
      row?.id !== code ||
      row.level !== 2 ||
      seen.has(code)
    ) {
      throw new Error('INVALID_OR_DUPLICATE_WARD_CODE');
    }
    seen.add(code);
    if (!knownCodes.has(code)) unmatched.push(code);
    const geo = record(row.geo);
    const latitude = coordinate(geo?.lat, 8, 24);
    const longitude = coordinate(geo?.lon, 102, 118);
    if (latitude === null || longitude === null) {
      missingCoordinates.push(code);
    } else if (knownCodes.has(code)) {
      points.push({ ward_code: code, latitude, longitude });
      matched.add(code);
    }
  }
  return {
    points,
    unmatched: unmatched.sort(),
    missingCoordinates: missingCoordinates.sort(),
    missingCodes: [...knownCodes].filter((code) => !matched.has(code)).sort(),
  };
}
