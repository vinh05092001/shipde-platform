export interface QuoteComparisonRequest {
  origin: { province_code: string; district_code: string | null; ward_code: string };
  destination: { province_code: string; district_code: string | null; ward_code: string };
  parcel: {
    weight_gram: number;
    declared_value_vnd: number;
    length_cm?: number;
    width_cm?: number;
    height_cm?: number;
  };
  cod_amount_vnd: number;
  account_ids?: string[];
}

export interface QuoteComparisonDraft {
  originProvince: string;
  originDistrict: string;
  originWard: string;
  destProvince: string;
  destDistrict: string;
  destWard: string;
  weightGram: string;
  declaredValueVnd: string;
  codVnd: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
}

function parsePosInt(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

function parseNonNegInt(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** A rejected draft names the fields to mark, in form order (first one gets focus). */
export type QuoteComparisonBuildResult =
  | { ok: true; input: QuoteComparisonRequest }
  | { ok: false; error: string; fields: (keyof QuoteComparisonDraft)[] };

const blankOf = (draft: QuoteComparisonDraft, keys: (keyof QuoteComparisonDraft)[]) =>
  keys.filter((key) => draft[key].trim() === '');

export function buildQuoteComparisonRequest(
  draft: QuoteComparisonDraft,
  twoTier = false
): QuoteComparisonBuildResult {
  const op = draft.originProvince.trim();
  const od = draft.originDistrict.trim();
  const ow = draft.originWard.trim();
  if (!op || (!od && !twoTier) || !ow) {
    return {
      ok: false,
      error: 'Vui lòng nhập đủ mã tỉnh, quận/huyện và phường/xã điểm gửi.',
      fields: blankOf(draft, ['originProvince', 'originDistrict', 'originWard']),
    };
  }

  const dp = draft.destProvince.trim();
  const dd = draft.destDistrict.trim();
  const dw = draft.destWard.trim();
  if (!dp || (!dd && !twoTier) || !dw) {
    return {
      ok: false,
      error: 'Vui lòng nhập đủ mã tỉnh, quận/huyện và phường/xã điểm nhận.',
      fields: blankOf(draft, ['destProvince', 'destDistrict', 'destWard']),
    };
  }

  const weight_gram = parsePosInt(draft.weightGram);
  if (weight_gram === null) {
    return {
      ok: false,
      error: 'Khối lượng (gram) phải là số nguyên dương.',
      fields: ['weightGram'],
    };
  }

  const declared_value_vnd = parseNonNegInt(draft.declaredValueVnd);
  if (declared_value_vnd === null) {
    return {
      ok: false,
      error: 'Giá trị khai báo (VND) phải là số nguyên không âm.',
      fields: ['declaredValueVnd'],
    };
  }

  const cod_amount_vnd = parseNonNegInt(draft.codVnd);
  if (cod_amount_vnd === null) {
    return {
      ok: false,
      error: 'Tiền thu hộ COD (VND) phải là số nguyên không âm.',
      fields: ['codVnd'],
    };
  }

  const dims = [draft.lengthCm.trim(), draft.widthCm.trim(), draft.heightCm.trim()];
  const filled = dims.filter((d) => d !== '').length;
  if (filled > 0 && filled < 3) {
    return {
      ok: false,
      error: 'Nhập đủ cả 3 kích thước (dài, rộng, cao) hoặc để trống cả 3.',
      fields: blankOf(draft, ['lengthCm', 'widthCm', 'heightCm']),
    };
  }

  const parcel: QuoteComparisonRequest['parcel'] = { weight_gram, declared_value_vnd };
  if (filled === 3) {
    const length_cm = parsePosInt(dims[0]);
    const width_cm = parsePosInt(dims[1]);
    const height_cm = parsePosInt(dims[2]);
    if (length_cm === null || width_cm === null || height_cm === null) {
      const dimKeys = ['lengthCm', 'widthCm', 'heightCm'] as const;
      return {
        ok: false,
        error: 'Kích thước (cm) phải là số nguyên dương.',
        fields: dimKeys.filter((key) => parsePosInt(draft[key]) === null),
      };
    }
    parcel.length_cm = length_cm;
    parcel.width_cm = width_cm;
    parcel.height_cm = height_cm;
  }

  return {
    ok: true,
    input: {
      origin: { province_code: op, district_code: od || null, ward_code: ow },
      destination: { province_code: dp, district_code: dd || null, ward_code: dw },
      parcel,
      cod_amount_vnd,
    },
  };
}
