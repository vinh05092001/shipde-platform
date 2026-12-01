import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { QUEUE_SMOKE_EVENT_TYPE } from '@shipde/contracts';

const TARGET = '20261128000000_feat_com_09_notifications';
const directory = fileURLToPath(new URL('../../../prisma/migrations/', import.meta.url));
const MERCHANT_ID = '00000000-0000-4000-8000-000000000001';
const PROTECTED = { security_alerts: true, create_unknown: true, claim_deadline_warning: true };

const migrationSql = (name: string) => readFile(join(directory, name, 'migration.sql'), 'utf8');

// Synthetic rows saved before the migration, and what each must hold after it.
const legacyRows = [
  {
    name: 'protected subscriptions and both channels off',
    before: {
      channels: { email: false, in_app: false, push: true },
      digest_window_minutes: 30,
      subscriptions: {
        security_alerts: false,
        create_unknown: false,
        claim_deadline_warning: false,
        delivery_fail: false,
        cod_overdue: true,
      },
    },
    after: {
      channels: { email: false, in_app: false, push: true },
      digest_window_minutes: 30,
      subscriptions: { ...PROTECTED, delivery_fail: false, cod_overdue: true },
    },
  },
  {
    name: 'one protected subscription off, the others not stored',
    before: { subscriptions: { create_unknown: false, abnormal_return: false } },
    after: { subscriptions: { ...PROTECTED, abnormal_return: false } },
  },
  {
    name: 'no stored subscriptions',
    before: { channels: { email: true } },
    after: { channels: { email: true }, subscriptions: PROTECTED },
  },
  // No stored preferences: the API keeps using its defaults.
  { name: 'no stored preferences', before: null, after: null },
];

test('TEST-COM-09-14: the migration turns on protected subscriptions and keeps other preferences and queued events', async () => {
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.ok(names.includes(TARGET), 'the FEAT-COM-09 migration exists');

  const pg = new PGlite();
  try {
    for (const name of names.filter((entry) => entry < TARGET)) {
      await pg.exec(await migrationSql(name));
    }
    await pg.query(
      'INSERT INTO merchants (id, code, name, updated_at) VALUES ($1, $2, $3, now())',
      [MERCHANT_ID, 'COM09-MIGRATION', 'Migration test shop']
    );
    for (const [index, row] of legacyRows.entries()) {
      await pg.query(
        `INSERT INTO users
           (id, merchant_id, email, password_hash, full_name, role, updated_at, notification_preferences)
         VALUES (gen_random_uuid(), $1, $2, 'unused', 'Test user', 'OWNER', now(), $3::text::jsonb)`,
        [
          MERCHANT_ID,
          `legacy-${index}@example.invalid`,
          row.before === null ? null : JSON.stringify(row.before),
        ]
      );
    }

    // Queued smoke events saved before the migration, including a key at the old 128-character limit.
    for (const [status, key] of [
      ['PENDING', 'k'.repeat(128)],
      ['FAILED', null],
    ]) {
      await pg.query(
        `INSERT INTO outbox_events
           (id, event_type, payload, correlation_id, status, attempts, last_error, idempotency_key)
         VALUES (gen_random_uuid(), $1, '{"legacy": true}', $2, $3::"OutboxStatusEnum", 2, 'legacy error', $4)`,
        [QUEUE_SMOKE_EVENT_TYPE, `legacy-${status}`, status, key]
      );
    }
    const queued = () => pg.query('SELECT * FROM outbox_events ORDER BY correlation_id');
    const queuedBefore = (await queued()).rows;
    assert.equal(queuedBefore.length, 2);

    await pg.exec(await migrationSql(TARGET));

    assert.deepEqual((await queued()).rows, queuedBefore, 'queued events are unchanged');
    const { rows } = await pg.query<{ email: string; preferences: unknown }>(
      'SELECT email, notification_preferences AS preferences FROM users'
    );
    assert.equal(rows.length, legacyRows.length);
    for (const [index, row] of legacyRows.entries()) {
      const saved = rows.find(({ email }) => email === `legacy-${index}@example.invalid`);
      assert.ok(saved, row.name);
      assert.deepEqual(saved.preferences, row.after, row.name);
    }
  } finally {
    await pg.close();
  }
});
