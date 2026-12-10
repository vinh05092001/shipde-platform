import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const TARGET = '20261204070000_feat_bat_03_period_close';
const directory = fileURLToPath(new URL('../../../prisma/migrations/', import.meta.url));
const MERCHANT_ID = '00000000-0000-4000-8000-000000000003';
const PERIOD_ID = '00000000-0000-4000-8000-000000000031';
const ACTOR_ID = '00000000-0000-4000-8000-000000000032';

const migrationSql = (name: string) => readFile(join(directory, name, 'migration.sql'), 'utf8');

type Row = { action: string; reason_code: string | null; note: string | null };

const insertTransition = (pg: PGlite, row: Row, index: number) =>
  pg.query(
    `INSERT INTO audit_period_transitions
       (id, merchant_id, audit_period_id, action, reason_code, note, idempotency_key,
        request_hash, result_snapshot, actor_id)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, '{}'::jsonb, $8)`,
    [
      MERCHANT_ID,
      PERIOD_ID,
      row.action,
      row.reason_code,
      row.note,
      `bat03-migration-key-${index}`,
      'a'.repeat(64),
      ACTOR_ID,
    ]
  );

test('TEST-BAT-03-MIG: the transition CHECK requires a listed reason code and a note on every reopen', async () => {
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.ok(names.includes(TARGET), 'the FEAT-BAT-03 migration exists');

  const pg = new PGlite();
  try {
    for (const name of names.filter((entry) => entry <= TARGET)) {
      await pg.exec(await migrationSql(name));
    }
    // Only the CHECK constraints are under test: skip foreign-key triggers for the parent rows.
    await pg.exec('SET session_replication_role = replica');

    const rejected: Array<[string, Row]> = [
      [
        'reopen without a reason code',
        { action: 'REOPEN', reason_code: null, note: 'Bank correction' },
      ],
      ['reopen with an unlisted reason code', { action: 'REOPEN', reason_code: 'NOPE', note: 'x' }],
      ['reopen without a note', { action: 'REOPEN', reason_code: 'OTHER', note: null }],
      ['reopen with a blank note', { action: 'REOPEN', reason_code: 'OTHER', note: '   ' }],
      ['close with a reason code', { action: 'CLOSE', reason_code: 'OTHER', note: null }],
      ['close with a note', { action: 'CLOSE', reason_code: null, note: 'x' }],
      ['unknown action', { action: 'ARCHIVE', reason_code: null, note: null }],
    ];
    for (const [index, [name, row]] of rejected.entries()) {
      await assert.rejects(
        insertTransition(pg, row, index),
        /audit_period_transitions_values_check/,
        name
      );
    }

    const accepted: Row[] = [
      { action: 'CLOSE', reason_code: null, note: null },
      { action: 'REOPEN', reason_code: 'BANK_CORRECTION', note: 'Bank correction' },
    ];
    for (const [index, row] of accepted.entries()) {
      await insertTransition(pg, row, 100 + index);
    }
  } finally {
    await pg.close();
  }
});

test('FEAT-BAT-03 backfills the latest eligible staged revision at the historical close', async () => {
  const base = '20261205090200_feat_bat_02_settlement_batches';
  const pin = '20261211000000_feat_bat_03_pin_closed_statement';
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name <= base)
    .map((entry) => entry.name)
    .sort();
  const pg = new PGlite();
  try {
    for (const name of names) await pg.exec(await migrationSql(name));
    await pg.exec(`
      SET session_replication_role = replica;
      INSERT INTO audit_periods
        (id, merchant_id, carrier_account_id, period_start, period_end, status, created_by, closed_at, closed_by)
      VALUES
        ('${PERIOD_ID}', '${MERCHANT_ID}', '${ACTOR_ID}', '2026-11-01', '2026-11-30',
          'CLOSED', '${ACTOR_ID}', '2026-12-05T00:00:00Z', '${ACTOR_ID}');
      INSERT INTO settlement_batches
        (id, merchant_id, period_id, carrier_account_id, external_batch_ref, carrier_reported_amount_vnd, created_by)
      SELECT gen_random_uuid(), '${MERCHANT_ID}', '${PERIOD_ID}', '${ACTOR_ID}', ref, 100, '${ACTOR_ID}'
      FROM unnest(ARRAY['B-EXISTING', 'B-ONLY-LATE']) ref;
      INSERT INTO carrier_statement_imports
        (id, merchant_id, carrier_account_id, revision, status, file_name, file_size_bytes, file_sha256,
         storage_path, mapping_version, normalization_version, line_count, error_line_count,
         warning_line_count, batches, created_by, created_at)
      SELECT gen_random_uuid(), '${MERCHANT_ID}', '${ACTOR_ID}', r,
         CASE WHEN r = 3 THEN 'BLOCKED' ELSE 'STAGED' END,
         'fixture.csv', 1, lpad(r::text, 64, '0'), 'fixture.csv', 1, 1, 1, 0, 0,
         '[]'::jsonb, '${ACTOR_ID}',
         CASE WHEN r >= 4 THEN '2026-12-06T00:00:00Z' ELSE '2026-12-04T00:00:00Z' END::timestamptz
      FROM generate_series(1, 5) r;
      INSERT INTO carrier_statement_import_lines
        (id, import_id, merchant_id, row_number, status, raw_payload, raw_sha256, waybill,
         batch_ref, reported_on, cod_vnd, fee_base_vnd, fee_surcharge_vnd, fee_cod_vnd,
         fee_insurance_vnd, fee_return_vnd, fee_vat_vnd, fee_total_vnd)
      SELECT gen_random_uuid(), id, merchant_id, 1, 'VALID', '{}'::jsonb, repeat('a', 64), 'WB',
         CASE WHEN revision = 5 THEN 'B-ONLY-LATE' ELSE 'B-EXISTING' END,
         '2026-11-30', 100, 10, 0, 0, 0, 0, 0, 10
      FROM carrier_statement_imports;
      SET session_replication_role = origin;
    `);
    await pg.exec(await migrationSql(pin));
    const { rows } = await pg.query(`
      SELECT b.external_batch_ref, i.revision
      FROM settlement_batches b
      LEFT JOIN carrier_statement_imports i ON i.id = b.closed_statement_import_id
      ORDER BY b.external_batch_ref`);
    assert.deepEqual(rows, [
      { external_batch_ref: 'B-EXISTING', revision: 2 },
      { external_batch_ref: 'B-ONLY-LATE', revision: null },
    ]);
  } finally {
    await pg.close();
  }
});
