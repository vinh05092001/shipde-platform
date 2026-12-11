import { PrismaClient } from '@prisma/client';
import { LICENSE, SOURCE, planWardPoints } from './parse';

const MAX_BYTES = 16 * 1024 * 1024;
const USAGE =
  'Usage: bun tools/ward-reference/import.ts LOCAL_JSON DATASET_VERSION ACTIVE_ADDRESS_REFERENCE';

export async function importWardPoints(
  db: PrismaClient,
  input: unknown,
  datasetVersion: string,
  addressReference: string
) {
  if (
    !/^[A-Za-z0-9._-]{1,64}$/.test(datasetVersion) ||
    !/^[A-Za-z0-9._+-]{1,64}$/.test(addressReference)
  )
    throw new Error(USAGE);

  return db.$transaction(
    async (tx) => {
      // Share the activation lock used by the address CLI. One import can't outlive the selected
      // active reference or race another operator import while validating and writing its rows.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('address_reference_activation'))`;
      const version = await tx.addressReferenceVersion.findFirst({
        where: { label: addressReference, status: 'ACTIVE' },
        select: { id: true },
      });
      if (!version) throw new Error('ACTIVE_REFERENCE_NOT_FOUND');
      const units = await tx.addressReferenceUnit.findMany({
        where: { version_id: version.id, level: 'WARD' },
        select: { code: true },
      });
      const { points, ...report } = planWardPoints(input, new Set(units.map(({ code }) => code)));
      if (points.length === 0) throw new Error('NO_MATCHING_WARD_POINTS');
      // One parameterized bulk upsert. Reimporting the same data preserves imported_at.
      const changed = await tx.$executeRaw`
      INSERT INTO ward_reference_points
        (ward_code, latitude, longitude, source, license, dataset_version)
      SELECT ward_code, latitude, longitude, ${SOURCE}, ${LICENSE}, ${datasetVersion}
      FROM jsonb_to_recordset(${JSON.stringify(points)}::jsonb)
        AS point(ward_code text, latitude numeric(9,6), longitude numeric(9,6))
      ON CONFLICT (ward_code) DO UPDATE SET
        latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude,
        source = EXCLUDED.source, license = EXCLUDED.license,
        dataset_version = EXCLUDED.dataset_version, imported_at = CURRENT_TIMESTAMP
      WHERE (ward_reference_points.latitude, ward_reference_points.longitude,
             ward_reference_points.source, ward_reference_points.license, ward_reference_points.dataset_version)
        IS DISTINCT FROM
            (EXCLUDED.latitude, EXCLUDED.longitude, EXCLUDED.source, EXCLUDED.license, EXCLUDED.dataset_version)
    `;
      return { datasetVersion, addressReference, matched: points.length, changed, ...report };
    },
    { maxWait: 10_000, timeout: 120_000 }
  );
}

const EXPECTED_ERRORS = new Set([
  USAGE,
  'INVALID_WARD_DATASET',
  'INVALID_OR_DUPLICATE_WARD_CODE',
  'ACTIVE_REFERENCE_NOT_FOUND',
  'NO_MATCHING_WARD_POINTS',
  'INVALID_LOCAL_FILE',
]);

async function main() {
  let db: PrismaClient | undefined;
  try {
    const [file, version, reference, ...extra] = process.argv.slice(2);
    if (!file || !version || !reference || extra.length) throw new Error(USAGE);
    if (!process.env.DATABASE_URL) throw new Error(USAGE);
    const source = Bun.file(file);
    if (!(await source.exists()) || source.size > MAX_BYTES) throw new Error('INVALID_LOCAL_FILE');
    const bytes = await source.slice(0, MAX_BYTES + 1).arrayBuffer();
    if (bytes.byteLength > MAX_BYTES) throw new Error('INVALID_LOCAL_FILE');
    const input: unknown = JSON.parse(new TextDecoder().decode(bytes));
    db = new PrismaClient();
    console.log(JSON.stringify(await importWardPoints(db, input, version, reference)));
  } catch (error) {
    // Do not emit driver errors or dataset contents (including connection configuration).
    console.error(
      error instanceof Error && EXPECTED_ERRORS.has(error.message)
        ? error.message
        : 'WARD_POINT_IMPORT_FAILED'
    );
    process.exitCode = 1;
  } finally {
    await db?.$disconnect();
  }
}

if (import.meta.main) await main();
