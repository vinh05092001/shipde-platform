export const WARD_COORDINATE_ATTRIBUTION = 'Toạ độ phường/xã: © Open Admin Data, CC BY 4.0';

export type CoordinateDraft = { latitude: string; longitude: string };

const DECIMAL = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;

export function coordinatePair(
  draft: CoordinateDraft
): { latitude: number; longitude: number } | { latitude: null; longitude: null } | null {
  const lat = draft.latitude.trim();
  const lng = draft.longitude.trim();
  if (!lat && !lng) return { latitude: null, longitude: null };
  if (!DECIMAL.test(lat) || !DECIMAL.test(lng)) return null;
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (latitude < 8 || latitude > 24 || longitude < 102 || longitude > 118) return null;
  return { latitude, longitude };
}

/** Accept the copied latitude, longitude pair, not URLs or locale-ambiguous number lists. */
export function parsePastedCoordinates(text: string): CoordinateDraft | null {
  const parts = text.split(',').map((part) => part.trim());
  if (parts.length !== 2) return null;
  const [latitude, longitude] = parts;
  const draft = { latitude, longitude };
  return latitude && longitude && coordinatePair(draft) ? draft : null;
}

export function locationDraft(
  warehouse?: { latitude?: number | null; longitude?: number | null } | null
): CoordinateDraft {
  return {
    latitude: warehouse?.latitude == null ? '' : String(warehouse.latitude),
    longitude: warehouse?.longitude == null ? '' : String(warehouse.longitude),
  };
}
