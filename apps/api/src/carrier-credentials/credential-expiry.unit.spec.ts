import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { validateNotificationEnvelope } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { candidates, reconcileExpiry, shouldResolve } from './credential-expiry';
import { expiryEnvelope } from './credential-expiry-event';
import { assertFutureExpiry, rotateInput } from './credential-input';

const KEY = `rotate-${randomUUID()}`;
const TOKEN = 'sensitive-marker-token';

type Row = Record<string, unknown>;

/** In-memory stand-in for the rows the sweep touches; `where` filters match by equality. */
function fakeDb(account: Row, versions: Row[], scope: Row) {
  for (const v of versions) Object.assign(v, scope);
  const outbox: Row[] = [];
  const audits: Row[] = [];
  const match = (row: Row, where: Row) =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'OR') return true;
      if (v && typeof v === 'object' && 'not' in v) return row[k] !== (v as Row).not;
      if (v && typeof v === 'object' && 'in' in v)
        return ((v as Row).in as unknown[]).includes(row[k]);
      return (row[k] ?? null) === v;
    });
  const tx = {
    $queryRaw: async () => [{ ...account, at: new Date('2027-01-02T00:00:00Z') }],
    carrierCredentialVersion: {
      findMany: async () =>
        versions.filter(
          (v) => v.status === 'CURRENT' || (v.expiry_incident_id && !v.expiry_resolved_at)
        ),
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const hit = versions.filter((v) => match(v, where));
        for (const v of hit) Object.assign(v, data);
        return { count: hit.length };
      },
    },
    carrierAccount: { update: async ({ data }: { data: Row }) => Object.assign(account, data) },
    outboxEvent: {
      count: async ({ where }: { where: Row }) => outbox.filter((o) => match(o, where)).length,
      create: async ({ data }: { data: Row }) => outbox.push({ ...data }),
    },
    auditLog: { create: async ({ data }: { data: Row }) => audits.push(data) },
  };
  const db = { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) };
  return { db: db as unknown as PrismaService, outbox, audits };
}

const version = (n: number, expires: string): Row => ({
  id: randomUUID(),
  version: n,
  status: 'CURRENT',
  expires_at: new Date(expires),
  expiry_incident_id: null,
  expiry_resolved_at: null,
});

test('AC-CAR-05-06 expiry opens one incident, resolves after rotate + test, reopens anew', async () => {
  const merchant = randomUUID();
  const id = randomUUID();
  const v1 = version(1, '2027-01-01T00:00:00Z');
  const account: Row = { status: 'ACTIVE', current: v1.id };
  const { db, outbox, audits } = fakeDb(account, [v1], { merchant_id: merchant, account_id: id });

  assert.deepEqual(await reconcileExpiry(db, merchant, id), { expired: 1, resolved: 0 });
  assert.equal(account.status, 'EXPIRED');
  const first = v1.expiry_incident_id as string;
  assert.ok(first);
  assert.equal(audits.length, 1);
  assert.ok(!JSON.stringify(audits).includes(TOKEN));
  // A second pass changes nothing: once EXPIRED the version is not expired again.
  assert.deepEqual(await reconcileExpiry(db, merchant, id), { expired: 0, resolved: 0 });
  assert.equal(outbox.length, 1);

  // Rotation: v1 superseded, v2 current, account TESTING; no resolution before the test passes.
  Object.assign(v1, { status: 'SUPERSEDED' });
  const v2 = version(2, '2027-01-01T12:00:00Z');
  const { db: db2, outbox: out2 } = fakeDb(account, [v1, v2], {
    merchant_id: merchant,
    account_id: id,
  });
  out2.push(...outbox.map((o) => ({ ...o, status: 'PUBLISHED' })));
  Object.assign(account, { status: 'TESTING', current: v2.id });
  assert.deepEqual(await reconcileExpiry(db2, merchant, id), { expired: 0, resolved: 0 });

  // Successful test: ACTIVE on v2. v1 resolves; v2 (also past its date) opens a new incident.
  account.status = 'ACTIVE';
  assert.deepEqual(await reconcileExpiry(db2, merchant, id), { expired: 1, resolved: 1 });
  const [opening, resolution, reopening] = out2.map(
    (o) => validateNotificationEnvelope(o.payload).groupKey
  );
  assert.equal(opening, `${id}:expiring:${first}`);
  assert.equal(resolution, opening);
  assert.equal(reopening, `${id}:expiring:${v2.expiry_incident_id}`);
  assert.notEqual(v2.expiry_incident_id, first);
  assert.ok(String(out2[1].idempotency_key).includes(':resolve:'));
  assert.equal(account.status, 'EXPIRED');
});

test('AC-CAR-05-06 resolution waits for a queued opening row', async () => {
  const merchant = randomUUID();
  const id = randomUUID();
  const v1 = version(1, '2027-01-01T00:00:00Z');
  const account: Row = { status: 'ACTIVE', current: v1.id };
  const { db, outbox } = fakeDb(account, [v1], { merchant_id: merchant, account_id: id });
  await reconcileExpiry(db, merchant, id);
  account.status = 'REVOKED';
  Object.assign(outbox[0], { status: 'PENDING' });
  assert.deepEqual(await reconcileExpiry(db, merchant, id), { expired: 0, resolved: 0 });
  Object.assign(outbox[0], { status: 'PUBLISHED' });
  assert.deepEqual(await reconcileExpiry(db, merchant, id), { expired: 0, resolved: 1 });
});

test('AC-CAR-05-06 envelope is a valid EVT-COM-09-02 opening and resolution', () => {
  const incident = {
    merchant_id: randomUUID(),
    account_id: randomUUID(),
    version_id: randomUUID(),
    incident_id: randomUUID(),
    expires_at: new Date('2027-01-01T00:00:00Z'),
  };
  const open = expiryEnvelope(incident, new Date(), false);
  assert.equal(open.envelope.payload.expires_at, '2027-01-01T00:00:00.000Z');
  assert.ok(open.key.includes(':notify:'));
  const done = expiryEnvelope(incident, new Date(), true);
  assert.equal(
    done.envelope.target_group_key,
    validateNotificationEnvelope(open.envelope).groupKey
  );
});

test('AC-CAR-05-06 declared expiry is parsed strictly and must lie ahead', () => {
  const id = randomUUID();
  const body = (expires_at: unknown) => ({ credential: { token: TOKEN }, expires_at });
  const at = rotateInput(id, body('2027-03-01T07:00:00+07:00'), KEY).expires_at;
  assert.equal(at?.toISOString(), '2027-03-01T00:00:00.000Z');
  for (const bad of ['2027-02-30T00:00:00Z', '2027-01-01', '2027-01-01T24:00:00Z', 1, null]) {
    assert.throws(
      () => rotateInput(id, body(bad), KEY),
      (err) =>
        err instanceof CanonicalApiException &&
        err.fields?.[0]?.field === 'expires_at' &&
        !JSON.stringify(err.getResponse()).includes(TOKEN)
    );
  }
  const now = new Date('2027-01-01T00:00:00Z');
  assertFutureExpiry(null, now);
  assertFutureExpiry(new Date('2027-01-02T00:00:00Z'), now);
  assert.throws(() => assertFutureExpiry(now, now), CanonicalApiException);
  assert.throws(() => assertFutureExpiry(new Date('2040-01-01T00:00:00Z'), now));
});

test('AC-CAR-05-06 a never-resolvable open incident is no sweep candidate', () => {
  const open = { ...version(1, '2027-01-01T00:00:00Z'), expiry_incident_id: randomUUID() };
  // EXPIRED and never rotated: the incident stays open and must not take a sweep slot.
  assert.equal(shouldResolve('EXPIRED', open as never), false);
  assert.equal(shouldResolve('TESTING', { ...open, status: 'SUPERSEDED' } as never), false);
  const sql = candidates(Prisma.empty, 500).text.replace(/\s+/g, ' ');
  // The open-incident branch carries the same rule as shouldResolve, and the order is random.
  assert.ok(
    sql.includes(
      "v.expiry_incident_id IS NOT NULL AND v.expiry_resolved_at IS NULL AND (a.status = 'REVOKED' OR (v.status <> 'CURRENT' AND a.status IN ('ACTIVE', 'DEGRADED')))"
    )
  );
  assert.ok(/ORDER BY random\(\) LIMIT \$\d+$/.test(sql.trim()));
});
