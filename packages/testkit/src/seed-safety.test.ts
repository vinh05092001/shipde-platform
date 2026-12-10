import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { fixtureExitCode, findDemoFixtures } from '../../../infra/docker/preflight-demo-seed.js';
import { seedDatabase, SEED_MERCHANT_ID, SEED_USERS } from '../../../infra/docker/seed.js';
import { seedReferenceData } from '../../../infra/docker/seed-reference.js';
import { createLocalTestDatabase } from './database.js';

const valid = {
  NODE_ENV: 'test',
  SHIPDE_ALLOW_DEMO_SEED: '1',
  DATABASE_URL: 'postgresql://localhost:5433/shipde_dev?schema=public',
};

test('demo guard refuses before constructing a Prisma client', async () => {
  const badEnvs = [
    { ...valid, SHIPDE_ALLOW_DEMO_SEED: undefined },
    { ...valid, SHIPDE_ALLOW_DEMO_SEED: 'true' },
    { ...valid, NODE_ENV: 'production' },
    { ...valid, NODE_ENV: undefined },
    { ...valid, DATABASE_URL: undefined },
    ...[
      'not-a-url',
      'mysql://localhost/shipde_dev',
      'postgresql://postgres.internal/shipde_dev',
      'postgresql://localhost.example.invalid/shipde_dev',
      'postgresql://127.0.0.1/shipde_prod',
      'postgresql://127.0.0.1/shipde_dev?host=postgres.internal',
      'postgresql://127.0.0.1/shipde_dev?%68ostaddr=192.0.2.1',
      'postgresql://127.0.0.1/shipde_dev?host=%2Fvar%2Frun%2Fpostgresql',
    ].map((DATABASE_URL) => ({ ...valid, DATABASE_URL })),
  ];
  let connections = 0;
  for (const env of badEnvs) {
    await assert.rejects(
      seedDatabase(env, () => {
        connections++;
        throw new Error('must not open a client');
      }),
      /Từ chối seed mẫu/
    );
  }
  assert.equal(connections, 0);
});

test('only permitted PostgreSQL URLs are handed unmodified to the connector', async () => {
  for (const DATABASE_URL of [
    valid.DATABASE_URL,
    'postgresql://127.0.0.1/shipde_test',
    'postgres://[::1]:5433/shipde_test',
  ]) {
    await assert.rejects(
      seedDatabase({ ...valid, DATABASE_URL }, (url) => {
        assert.equal(url, DATABASE_URL);
        throw new Error('test connection boundary');
      }),
      /test connection boundary/
    );
  }
});

test('the actual demo CLI exits 1 without printing the rejected DSN', () => {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../../../infra/docker/seed.ts', import.meta.url))],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...valid,
        DATABASE_URL: 'postgresql://hidden-host.invalid/shipde_dev',
      },
      timeout: 10_000,
    }
  );
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Từ chối seed mẫu/);
  assert.doesNotMatch(result.stderr + result.stdout, /hidden-host/);
});

test('the actual preflight CLI exits 2 when it cannot check', () => {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../../../infra/docker/preflight-demo-seed.ts', import.meta.url))],
    { encoding: 'utf8', env: { ...process.env, DATABASE_URL: '' }, timeout: 10_000 }
  );
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /Thiếu DATABASE_URL/);
  assert.equal(result.stdout, '');
});

test('reference-only seed is clean; demo and reserved-domain fixtures fail the read-only preflight', async () => {
  const db = await createLocalTestDatabase(PrismaClient, { TEST_DB: 'local', NODE_ENV: 'test' });
  try {
    const { prisma } = db;
    const clean = await findDemoFixtures(prisma);
    assert.equal(fixtureExitCode(clean), 0);
    for (let i = 0; i < 2; i++) {
      assert.ok((await seedReferenceData(prisma)).carriersCount > 0);
      assert.equal(await prisma.merchant.count(), 0);
      assert.equal(await prisma.user.count(), 0);
      assert.deepEqual(await findDemoFixtures(prisma), clean);
    }

    await seedDatabase(valid, () => ({ prisma, close: async () => {} }));
    const unrelated = await prisma.user.create({
      data: {
        email: 'preflight-only@EXAMPLE.INVALID',
        full_name: 'Fixture preflight',
        role: 'OWNER',
        password_hash: 'not-a-password-hash',
      },
      select: { id: true },
    });
    const report = await findDemoFixtures(prisma);
    assert.equal(fixtureExitCode(report), 1);
    assert.deepEqual(
      report.shops.map(({ id }) => id),
      [SEED_MERCHANT_ID]
    );
    assert.equal(report.users.length, SEED_USERS.length + 1);
    assert.ok(report.users.some(({ id }) => id === unrelated.id));
    assert.equal(report.carrierAccounts.length, 3);
    assert.equal(report.factors.length, 1);
    assert.ok(report.verificationTokens.length > 0);
    assert.doesNotMatch(JSON.stringify(report), /EXAMPLE.INVALID|password|credential|ciphertext/i);
    assert.deepEqual(await findDemoFixtures(prisma), report);
  } finally {
    await db.close();
  }
});
