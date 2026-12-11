import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { foldText } from '../addresses/address-text';
import {
  MAX_DATASET_BYTES,
  parseReferenceDataset,
  type Provenance,
} from '../addresses/reference-dataset';
import type { ReferenceUnit } from '../addresses/reference-units';
import {
  hasDuplicateKey,
  parseMappingSnapshot,
  sha256Hex,
  SNAPSHOT_FORMAT,
} from './mapping-snapshot';

type Legacy = { provinces: unknown; districts: unknown; wards: unknown };
type TwoTier = { provinces: unknown; wards: unknown };
type Row = Record<string, unknown>;
type Candidate = { id: string; name: string; keys: Set<string>; district?: string };
type Catalog = { provinces: Candidate[]; wards: Map<string, Candidate[]> };
export type MappingMetadata = {
  version: string;
  effectiveFrom: string;
  effectiveTo: string | null;
};
const ADMIN = /^(?:thanh pho|tinh|phuong|xa|thi tran|dac khu) /;

export function object(raw: unknown): Row {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Expected object');
  return raw as Row;
}

export function rows(raw: unknown): Row[] {
  if (!Array.isArray(raw)) {
    const envelope = object(raw);
    if (envelope.code !== 200) throw new Error('Invalid GHN envelope');
    // GHN answers `data: null` for a parent with no children (e.g. a staging test province).
    raw = envelope.data === null ? [] : envelope.data;
  }
  if (!Array.isArray(raw)) throw new Error('Expected GHN row array');
  return raw.map(object);
}

export function positiveId(raw: unknown): string {
  if (
    (typeof raw !== 'number' && typeof raw !== 'string') ||
    !/^[1-9]\d*$/.test(String(raw)) ||
    !Number.isSafeInteger(Number(raw))
  )
    throw new Error('Invalid GHN numeric ID');
  return String(raw);
}

function names(raw: unknown): string[] {
  if (raw == null) return [];
  if (!Array.isArray(raw) || raw.some((n) => typeof n !== 'string'))
    throw new Error('Invalid GHN aliases');
  return raw;
}

function candidate(
  id: string,
  raw: unknown,
  extensions: readonly string[],
  district?: string
): Candidate {
  if (typeof raw !== 'string' || !foldText(raw)) throw new Error('Invalid GHN name');
  const keys = new Set(
    [raw, ...extensions].flatMap((v) => {
      const name = foldText(v);
      return [name, name.replace(ADMIN, '')].filter(Boolean);
    })
  );
  return { id, name: raw, keys, district };
}

function assertUnique<T>(list: readonly T[], key: (item: T) => string) {
  if (new Set(list.map(key)).size !== list.length) throw new Error('Duplicate GHN identifier');
}

function groups(raw: unknown, parentIds: readonly string[]): Map<string, Row[]> {
  const input = object(raw);
  const expected = new Set(parentIds);
  if (
    Object.keys(input).length !== expected.size ||
    Object.keys(input).some((id) => !expected.has(id))
  )
    throw new Error('Missing or unexpected GHN parent group');
  return new Map(parentIds.map((id) => [id, rows(input[id])]));
}

function legacyCatalog(dump: Legacy): Catalog {
  const provinces = rows(dump.provinces).map((r) =>
    candidate(positiveId(r.ProvinceID), r.ProvinceName, names(r.NameExtension))
  );
  assertUnique(provinces, (p) => p.id);
  const districts = Array.from(
    groups(
      dump.districts,
      provinces.map((p) => p.id)
    )
  ).flatMap(([province, ds]) =>
    ds.map((d) => {
      if (d.ProvinceID !== undefined && positiveId(d.ProvinceID) !== province)
        throw new Error('GHN district belongs to another province');
      return { province, id: positiveId(d.DistrictID) };
    })
  );
  assertUnique(districts, (d) => d.id);
  const districtWards = groups(
    dump.wards,
    districts.map((d) => d.id)
  );
  const wards = new Map(provinces.map(({ id }) => [id, [] as Candidate[]]));
  for (const d of districts) {
    const list = (districtWards.get(d.id) ?? []).map((w) => {
      if (
        typeof w.WardCode !== 'string' ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(w.WardCode) ||
        (w.DistrictID !== undefined && positiveId(w.DistrictID) !== d.id)
      )
        throw new Error('Invalid GHN legacy ward');
      return candidate(w.WardCode, w.WardName, names(w.NameExtension), d.id);
    });
    assertUnique(list, (w) => w.id);
    wards.get(d.province)?.push(...list);
  }
  return { provinces, wards };
}

function active(raw: unknown): boolean {
  if (raw !== 1 && raw !== 2 && raw !== 10) throw new Error('Unknown GHN v3 status');
  return raw === 1;
}

function twoTierCatalog(dump: TwoTier): Catalog {
  const provinceRows = rows(dump.provinces);
  const provinceIds = provinceRows.map((r) => positiveId(r._id));
  assertUnique(provinceIds, (id) => id);
  const group = groups(dump.wards, provinceIds);
  const wards = new Map<string, Candidate[]>();
  const wardIds = new Set<string>();
  const provinces: Candidate[] = [];
  for (const [i, p] of provinceRows.entries()) {
    const id = provinceIds[i] as string;
    if (p.type !== 'province' || positiveId(p.parent_id) !== '1')
      throw new Error('Invalid GHN v3 province');
    const province = candidate(id, p.name, [
      ...names(p.extension_names),
      ...names(p.NameExtension),
    ]);
    const provinceActive = active(p.status);
    if (provinceActive) provinces.push(province);
    const list: Candidate[] = [];
    for (const w of group.get(id) ?? []) {
      if (w.type !== 'ward' || positiveId(w.parent_id) !== id)
        throw new Error('GHN v3 ward belongs to another province');
      const wardId = positiveId(w._id);
      if (wardIds.has(wardId)) throw new Error('Duplicate GHN v3 ward ID');
      wardIds.add(wardId);
      const ward = candidate(wardId, w.name, [
        ...names(w.extension_names),
        ...names(w.NameExtension),
      ]);
      const wardActive = active(w.status);
      if (provinceActive && wardActive) list.push(ward);
    }
    wards.set(id, list);
  }
  return { provinces, wards };
}

const ADMIN_EXACT = /^(?:thành phố|tỉnh|phường|xã|thị trấn|đặc khu) /;
const exact = (v: string) =>
  v.normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ').replace(ADMIN_EXACT, '');

function match(unit: ReferenceUnit, options: readonly Candidate[]): Candidate[] {
  const keys = [unit.name, ...(unit.aliases ?? [])].map(foldText).filter(Boolean);
  return options.filter((candidate) => keys.some((key) => candidate.keys.has(key)));
}

/** v3 assignment: a folded tie ("Văn Lang" vs "Văn Lăng") keeps only exact-diacritic names. */
function matchV3(unit: ReferenceUnit, options: readonly Candidate[]): Candidate[] {
  const folded = match(unit, options);
  if (folded.length < 2) return folded;
  const wanted = new Set([unit.name, ...(unit.aliases ?? [])].map(exact));
  const accented = folded.filter((candidate) => wanted.has(exact(candidate.name)));
  return accented.length > 0 ? accented : folded;
}

function assign(units: readonly ReferenceUnit[], options: (unit: ReferenceUnit) => Candidate[]) {
  const candidates = new Map(units.map((unit) => [unit.code, options(unit)]));
  const counts = new Map<string, number>();
  for (const matches of candidates.values()) {
    for (const { id } of matches) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  function only(code: string) {
    const matches = candidates.get(code) ?? [];
    const first = matches[0];
    return matches.length === 1 && first && counts.get(first.id) === 1 ? first : null;
  }
  return { candidates, only };
}

function summarize(c: Candidate) {
  return { id: c.id, name: c.name, ...(c.district ? { district_id: c.district } : {}) };
}

export function buildMapping(
  bytes: Uint8Array,
  provenance: Provenance,
  legacyDump: Legacy,
  twoTierDump: TwoTier | null,
  meta: MappingMetadata
) {
  const canonical = parseReferenceDataset(bytes, provenance);
  const legacy = legacyCatalog(legacyDump);
  const v3 = twoTierDump ? twoTierCatalog(twoTierDump) : null;
  const provinces = canonical.units.filter((u) => u.level === 'PROVINCE');
  const wards = canonical.units.filter((u) => u.level === 'WARD');
  const p = assign(provinces, (unit) => matchV3(unit, v3?.provinces ?? []));
  const w = assign(wards, (unit) => {
    const parent = p.only(unit.parent ?? '');
    return parent ? matchV3(unit, v3?.wards.get(parent.id) ?? []) : [];
  });

  const entries: {
    level: 'PROVINCE' | 'WARD';
    canonical_code: string;
    carrier_identifier: string;
  }[] = [];
  const unresolved = canonical.units.flatMap((u) => {
    if (u.level === 'DISTRICT') throw new Error('Expected two-tier reference');
    const resolved = u.level === 'PROVINCE' ? p : w;
    const selected = resolved.only(u.code);
    if (selected) {
      entries.push({ level: u.level, canonical_code: u.code, carrier_identifier: selected.id });
      return [];
    }
    const matches = resolved.candidates.get(u.code) ?? [];
    const provinceCode = u.level === 'PROVINCE' ? u.code : u.parent;
    const province = provinces.find((item) => item.code === provinceCode);
    const legacyProvinces = province ? match(province, legacy.provinces) : [];
    const legacyCandidates =
      u.level === 'PROVINCE'
        ? legacyProvinces
        : legacyProvinces.flatMap((item) => match(u, legacy.wards.get(item.id) ?? []));
    const reason = !v3
      ? 'TWO_TIER_SOURCE_REQUIRED'
      : u.level === 'WARD' && !p.only(u.parent ?? '')
        ? 'PARENT_UNRESOLVED'
        : matches.length > 0
          ? 'AMBIGUOUS'
          : 'UNMATCHED';
    return [
      {
        level: u.level,
        code: u.code,
        name: u.name,
        province_code: u.parent,
        reason,
        candidates: matches.map(summarize),
        legacy_candidates: legacyCandidates.map(summarize),
      },
    ];
  });
  entries.sort(
    (a, b) =>
      a.level.localeCompare(b.level, 'en') || a.canonical_code.localeCompare(b.canonical_code, 'en')
  );

  // An empty/country-only mapping isn't usable for booking; don't publish one.
  const snapshot = entries.some((e) => e.level === 'WARD')
    ? {
        format: SNAPSHOT_FORMAT,
        carrier_code: 'GHN',
        version: meta.version,
        effective_from: meta.effectiveFrom,
        effective_to: meta.effectiveTo,
        entries,
      }
    : null;
  const snapshotBytes = snapshot ? Buffer.from(JSON.stringify(snapshot, null, 2) + '\n') : null;
  const sha = snapshotBytes ? sha256Hex(snapshotBytes) : null;
  if (snapshotBytes && sha)
    parseMappingSnapshot(snapshotBytes, { source: 'ghn-master-data-v3', expectedSha256: sha });
  return {
    snapshotBytes,
    report: {
      canonical_sha256: canonical.sha256,
      snapshot_sha256: sha,
      matched: entries.length,
      unresolved,
    },
  };
}

async function readJson(path: string) {
  const bytes = await readFile(path);
  if (bytes.length > MAX_DATASET_BYTES) throw new Error('GHN file too large');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const value: unknown = JSON.parse(text);
  if (hasDuplicateKey(text)) throw new Error('Duplicate JSON key in GHN dump');
  return value;
}

async function readV3(dir: string): Promise<TwoTier | null> {
  const provinces = await readJson(join(dir, 'v3-provinces.json')).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
  const wards = await readJson(join(dir, 'v3-wards.json')).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
  if (provinces === undefined && wards === undefined) return null;
  if (provinces === undefined || wards === undefined) throw new Error('Incomplete v3 dump');
  return { provinces, wards };
}

async function main(argv: string[]) {
  const [dir, canonical, expectedSha256, output, version, effectiveFrom, effectiveTo] = argv;
  if (
    argv.length < 6 ||
    argv.length > 7 ||
    !dir ||
    !canonical ||
    !expectedSha256 ||
    !output ||
    !version ||
    !effectiveFrom
  )
    throw new Error(
      'Usage: ghn-mapping-build DUMP_DIR REFERENCE_JSON REFERENCE_SHA256 NEW_OUT_DIR VERSION FROM [TO]'
    );
  const [provinces, districts, wards, v3, bytes] = await Promise.all([
    readJson(join(dir, 'provinces.json')),
    readJson(join(dir, 'districts.json')),
    readJson(join(dir, 'wards.json')),
    readV3(dir),
    readFile(canonical),
  ]);
  const { snapshotBytes, report } = buildMapping(
    bytes,
    {
      source: 'thanglequoc/vietnamese-provinces-database@v2.1.0',
      datasetVersion: 'v2.1.0',
      expectedSha256,
      importer: 'ghn-mapping-build',
    },
    { provinces, districts, wards },
    v3,
    { version, effectiveFrom, effectiveTo: effectiveTo ?? null }
  );
  await mkdir(output, { mode: 0o700 }); // New output only; never overwrite a reviewed snapshot.
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', {
    flag: 'wx',
  });
  if (snapshotBytes) await writeFile(join(output, 'snapshot.json'), snapshotBytes, { flag: 'wx' });
  console.log(
    JSON.stringify({
      matched: report.matched,
      unresolved: report.unresolved.length,
      snapshot_sha256: report.snapshot_sha256,
    })
  );
  if (!snapshotBytes || report.unresolved.length > 0) process.exitCode = 2;
}

if (/ghn-mapping-build\.[jt]s$/.test(process.argv[1] ?? '')) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'GHN mapping build failed');
    process.exitCode = 1;
  });
}
