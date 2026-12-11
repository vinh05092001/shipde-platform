import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ghnOrigin } from '@shipde/config';
import { object, positiveId, rows } from './ghn-mapping-build';

type Row = Record<string, unknown>;
type Request = typeof fetch;

const ROOT = '/shiip/public-api';
const LIMIT = 200;
const MAX_PAGES = 100;

async function dump(
  env: NodeJS.ProcessEnv,
  legacyOnly: boolean,
  request: Request
): Promise<Record<string, unknown>> {
  const origin = ghnOrigin(env.GHN_API_BASE_URL);
  const token = env.GHN_TOKEN?.trim();
  if (!origin) throw new Error('GHN_API_BASE_URL must be an official GHN gateway origin');
  if (!token || /[\r\n]/.test(token)) throw new Error('Set GHN_TOKEN in the environment');
  const headers = { Token: token, ShopId: positiveId(env.GHN_SHOP_ID) };
  const base = origin;

  async function get(path: string, query: Record<string, string> = {}): Promise<Row[]> {
    const url = new URL(ROOT + path, base);
    url.search = new URLSearchParams(query).toString();
    try {
      const response = await request(url, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error();
      return rows(object(await response.json()));
    } catch {
      // Do not print response data or exception text. Those are outside the URL/credential contract.
      throw new Error(`GHN master-data request failed: ${path}`);
    }
  }

  async function paged(path: string, parent: Record<string, string> = {}) {
    const all: Row[] = [];
    const seen = new Set<string>();
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const batch = await get(path, {
        ...parent,
        offset: String(page * LIMIT),
        limit: String(LIMIT),
      });
      for (const row of batch) {
        const id = positiveId(row._id);
        if (seen.has(id)) throw new Error('Duplicate GHN v3 ID across pages');
        seen.add(id);
        all.push(row);
      }
      if (batch.length < LIMIT) return all;
      if (batch.length > LIMIT) throw new Error('GHN returned an oversized page');
    }
    throw new Error('GHN master-data pagination limit reached');
  }

  async function byParent(items: Row[], idField: string, read: (id: string) => Promise<Row[]>) {
    const groups: Record<string, Row[]> = {};
    for (const item of items) {
      const id = positiveId(item[idField]);
      if (Object.hasOwn(groups, id)) throw new Error('Duplicate GHN parent');
      groups[id] = await read(id);
    }
    return groups;
  }

  // Old three-level files are evidence only. No route outside master-data is called.
  const provinces = await get('/master-data/province');
  if (!provinces.length) throw new Error('GHN returned no legacy provinces');
  const districts = await byParent(provinces, 'ProvinceID', (id) =>
    get('/master-data/district', { province_id: id })
  );
  const wards = await byParent(Object.values(districts).flat(), 'DistrictID', (id) =>
    get('/master-data/ward', { district_id: id })
  );
  const files: Record<string, unknown> = { provinces, districts, wards };
  if (!legacyOnly) {
    const v3Provinces = await paged('/v3/master-data/province/all');
    if (!v3Provinces.length) throw new Error('GHN returned no v3 provinces');
    files['v3-provinces'] = v3Provinces;
    files['v3-wards'] = await byParent(v3Provinces, '_id', (id) =>
      paged('/v3/master-data/ward/all-by-province-id', { province_id: id })
    );
  }
  return files;
}

export async function dumpMasterData(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  request: Request = fetch
) {
  const [output, mode] = argv;
  if (!output || argv.length > 2 || (mode !== undefined && mode !== '--legacy-only'))
    throw new Error('Usage: ghn-master-data-dump NEW_OUTPUT_DIR [--legacy-only]');
  const files = await dump(env, mode === '--legacy-only', request);
  await mkdir(output, { mode: 0o700 });
  for (const [name, value] of Object.entries(files))
    await writeFile(join(output, name + '.json'), JSON.stringify(value, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
}

if (/ghn-master-data-dump\.[jt]s$/.test(process.argv[1] ?? '')) {
  dumpMasterData(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'GHN master-data dump failed');
    process.exitCode = 1;
  });
}
