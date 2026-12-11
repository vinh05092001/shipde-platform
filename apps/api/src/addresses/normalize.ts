import { foldText, readUnit } from './address-text';
import {
  REFERENCE_UNITS,
  REFERENCE_VERSION,
  type ReferenceUnit,
  type UnitLevel,
} from './reference-units';

export interface AddressInput {
  province: string;
  district?: string | null;
  ward?: string | null;
}

export interface UnitRef {
  code: string;
  name: string;
}

export interface AddressCandidate {
  province: UnitRef;
  district: UnitRef | null;
  ward: UnitRef | null;
}

export interface NormalizeResult {
  status: 'MATCHED' | 'AMBIGUOUS' | 'NOT_FOUND';
  requires_confirmation: boolean;
  unmatched_level: UnitLevel | null;
  candidates: AddressCandidate[];
  reference_version: string;
}

/** Upper bound on returned candidates so a vague input cannot list a whole province. */
export const MAX_CANDIDATES = 10;

function unitKeys(unit: ReferenceUnit): Set<string> {
  const keys = new Set<string>();
  for (const raw of [unit.name, ...(unit.aliases ?? [])]) {
    const folded = foldText(raw);
    keys.add(folded).add(folded.replace(/ /g, ''));
  }
  return keys;
}

const ref = (unit: ReferenceUnit): UnitRef => ({
  code: unit.code,
  name: `${unit.type} ${unit.name}`,
});

/**
 * Matches structured province/district/ward text against the reference set. Deterministic: the
 * same input and reference set always give the same candidates in code order. A district is
 * optional, and a ward may be searched across the whole province when the district is omitted.
 */
export function normalizeAddress(
  input: AddressInput,
  units: readonly ReferenceUnit[] = REFERENCE_UNITS,
  referenceVersion: string = REFERENCE_VERSION
): NormalizeResult {
  const byCode = new Map(units.map((unit) => [unit.code, unit]));
  const find = (level: UnitLevel, raw: string, parents: Set<string>) => {
    const readings = readUnit(raw);
    return units.filter(
      (unit) =>
        unit.level === level &&
        (level === 'PROVINCE' || parents.has(unit.parent ?? '')) &&
        readings.some(
          ({ type, keys }) =>
            (type === null || type === unit.type) &&
            [...unitKeys(unit)].some((key) => keys.has(key))
        )
    );
  };
  const result = (
    candidates: AddressCandidate[],
    unmatched: UnitLevel | null = null
  ): NormalizeResult => ({
    status: unmatched ? 'NOT_FOUND' : candidates.length === 1 ? 'MATCHED' : 'AMBIGUOUS',
    requires_confirmation: candidates.length > 1,
    unmatched_level: unmatched,
    candidates: candidates.slice(0, MAX_CANDIDATES),
    reference_version: referenceVersion,
  });
  const given = (value: string | null | undefined): value is string => !!value?.trim();

  const provinces = find('PROVINCE', input.province, new Set());
  if (!provinces.length) return result([], 'PROVINCE');

  // A release without districts (D11.9) keeps the district text but never matches it (D12.4),
  // the same rule the save path applies, so a preview and the save agree.
  const hasDistricts = units.some((unit) => unit.level === 'DISTRICT');
  let districts: ReferenceUnit[] | null = null;
  if (hasDistricts && given(input.district)) {
    districts = find('DISTRICT', input.district, new Set(provinces.map((p) => p.code)));
    if (!districts.length) return result([], 'DISTRICT');
  }

  let picked: ReferenceUnit[];
  if (given(input.ward)) {
    // Without a district, a ward may hang off any district of the province, or the province itself.
    const parents = districts
      ? districts.map((d) => d.code)
      : [
          ...provinces.map((p) => p.code),
          ...units
            .filter((u) => u.level === 'DISTRICT' && provinces.some((p) => p.code === u.parent))
            .map((u) => u.code),
        ];
    picked = find('WARD', input.ward, new Set(parents));
    if (!picked.length) return result([], 'WARD');
  } else {
    picked = districts ?? provinces;
  }

  const candidates = picked.map((leaf) => {
    const chain: Partial<Record<UnitLevel, ReferenceUnit>> = {};
    for (let unit: ReferenceUnit | undefined = leaf; unit; unit = byCode.get(unit.parent ?? '')) {
      chain[unit.level] = unit;
    }
    return {
      province: ref(chain.PROVINCE as ReferenceUnit),
      district: chain.DISTRICT ? ref(chain.DISTRICT) : null,
      ward: chain.WARD ? ref(chain.WARD) : null,
    };
  });
  const order = (c: AddressCandidate) =>
    [c.province.code, c.district?.code ?? '', c.ward?.code ?? ''].join('/');
  candidates.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
  return result(candidates);
}
