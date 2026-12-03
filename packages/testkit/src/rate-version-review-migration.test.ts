import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

// FEAT-RATE-03 D3: the database CHECK treats a note or source reference as blank exactly when
// JavaScript's String.prototype.trim() would leave nothing (the API's rule), not only spaces.
const TARGET = '20261203170000_feat_rate_03_rate_version_review';
const directory = fileURLToPath(new URL('../../../prisma/migrations/', import.meta.url));
const MERCHANT_ID = '00000000-0000-4000-8000-000000000301';
const ACCOUNT_ID = '00000000-0000-4000-8000-000000000302';
const AUTHOR = '00000000-0000-4000-8000-000000000303';
const REVIEWER = '00000000-0000-4000-8000-000000000304';
const LEGACY_ID = '00000000-0000-4000-8000-000000000305';

// Every character String.prototype.trim() removes, alone and mixed.
const BLANK = [
  '\t',
  '\n',
  '\r\n',
  '\v',
  '\f',
  ' ',
  ' \t\n ',
  '\u00a0',
  '\u1680',
  '\u2000\u200a',
  '\u2028\u2029',
  '\u202f',
  '\u205f',
  '\u3000',
  '\ufeff',
];

const pg = new PGlite();
const migrationSql = (name: string) => readFile(join(directory, name, 'migration.sql'), 'utf8');

before(async () => {
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.ok(names.includes(TARGET), 'the FEAT-RATE-03 migration exists');
  // Upgrade path (D3): a FEAT-RATE-02 database already holds a DRAFT whose source reference only
  // passed the old btrim CHECK; FEAT-RATE-03 must still apply over it.
  for (const name of names.filter((entry) => entry < TARGET)) {
    await pg.exec(await migrationSql(name));
  }
  await pg.query('INSERT INTO merchants (id, code, name, updated_at) VALUES ($1, $2, $3, now())', [
    MERCHANT_ID,
    'RATE03-MIGRATION',
    'Migration test shop',
  ]);
  await pg.query(
    `INSERT INTO carrier_accounts (id, merchant_id, carrier_code, label, encrypted_credentials)
     VALUES ($1, $2, 'GHN', 'rate03', 'unused')`,
    [ACCOUNT_ID, MERCHANT_ID]
  );
  await pg.query(
    `INSERT INTO rate_contract_versions
       (id, merchant_id, carrier_account_id, service_code, version, status, effective_from,
        source_reference, weight_rounding_step_g, vat_rate_bps, prices_include_vat, vat_rounding,
        created_by)
     VALUES ($1, $2, $3, 'STD', 1000, 'DRAFT', DATE '2026-12-01', $4, 100, 800, true, 'HALF_UP',
        $5)`,
    [LEGACY_ID, MERCHANT_ID, ACCOUNT_ID, '\u00a0', AUTHOR]
  );
  await pg.exec(await migrationSql(TARGET));
});

after(() => pg.close());

let nextVersion = 1;
async function insertVersion(sourceReference: string, status = 'DRAFT') {
  const version = nextVersion++;
  const pending = status === 'PENDING_REVIEW';
  const { rows } = await pg.query<{ id: string }>(
    `INSERT INTO rate_contract_versions
       (id, merchant_id, carrier_account_id, service_code, version, status, effective_from,
        source_reference, weight_rounding_step_g, vat_rate_bps, prices_include_vat, vat_rounding,
        created_by, submitted_by, submitted_at)
     VALUES (gen_random_uuid(), $1, $2, 'STD', $3, $4, DATE '2026-12-01', $5, 100, 800, true,
        'HALF_UP', $6, $7, $8)
     RETURNING id`,
    [
      MERCHANT_ID,
      ACCOUNT_ID,
      version,
      status,
      sourceReference,
      AUTHOR,
      pending ? AUTHOR : null,
      pending ? new Date() : null,
    ]
  );
  return rows[0].id;
}

const reject = (id: string, note: string) =>
  pg.query(
    `UPDATE rate_contract_versions
        SET status = 'REJECTED', reviewed_by = $2, reviewed_at = now(), review_note = $3
      WHERE id = $1`,
    [id, REVIEWER, note]
  );

const checkViolation = (constraint: string) => (error: unknown) => {
  const e = error as { code?: string; constraint?: string };
  return e.code === '23514' && e.constraint === constraint;
};

test('TEST-RATE-03-MIG-01: the review CHECK rejects a REJECTED row whose note is blank under trim()', async () => {
  for (const note of BLANK) {
    assert.equal(note.trim(), '', `the API treats ${JSON.stringify(note)} as blank`);
    const id = await insertVersion('HD-2026/01', 'PENDING_REVIEW');
    await assert.rejects(
      reject(id, note),
      checkViolation('rate_contract_versions_review_check'),
      JSON.stringify(note)
    );
  }
});

test('TEST-RATE-03-MIG-02: the review CHECK keeps a note with visible text, stored untrimmed', async () => {
  for (const note of ['Sai giá vùng', ' \tx\n', '\u00a0Giá cũ\u3000']) {
    const id = await insertVersion('HD-2026/02', 'PENDING_REVIEW');
    await reject(id, note);
    const { rows } = await pg.query<{ review_note: string }>(
      'SELECT review_note FROM rate_contract_versions WHERE id = $1',
      [id]
    );
    assert.equal(rows[0].review_note, note);
  }
});

test('TEST-RATE-03-MIG-03: the values CHECK rejects a source reference that is blank under trim()', async () => {
  for (const source of BLANK) {
    await assert.rejects(
      insertVersion(source),
      checkViolation('rate_contract_versions_values_check'),
      JSON.stringify(source)
    );
  }
  await insertVersion('\tHD-2026/03 ');
});

test('TEST-RATE-03-MIG-04: RATE-03 applies over a RATE-02 row blank only under trim(), which stays readable', async () => {
  const { rows } = await pg.query<{ status: string; source_reference: string }>(
    'SELECT status, source_reference FROM rate_contract_versions WHERE id = $1',
    [LEGACY_ID]
  );
  assert.deepEqual(rows, [{ status: 'DRAFT', source_reference: '\u00a0' }]);
  // The replacement CHECK is NOT VALID: every new write and update is still checked.
  await assert.rejects(
    pg.query(
      `UPDATE rate_contract_versions
          SET status = 'PENDING_REVIEW', submitted_by = $2, submitted_at = now()
        WHERE id = $1`,
      [LEGACY_ID, AUTHOR]
    ),
    checkViolation('rate_contract_versions_values_check')
  );
  await assert.rejects(
    insertVersion('\u00a0'),
    checkViolation('rate_contract_versions_values_check')
  );
});
