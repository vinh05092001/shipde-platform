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
