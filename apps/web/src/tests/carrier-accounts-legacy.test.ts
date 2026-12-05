// FEAT-CAR-02 AC-CAR-02-12: the prototype /api/carrier-accounts route is closed (D8).
import * as assert from 'node:assert';
import { NextRequest } from 'next/server';
import { GET, POST } from '../app/api/carrier-accounts/route';
import { db } from '../server/db';

const url = 'http://localhost/api/carrier-accounts';

function post(body: unknown) {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function expectRetired(res: Response) {
  assert.strictEqual(res.status, 410);
  assert.strictEqual(res.headers.get('cache-control'), 'private, no-store');
  const body = await res.json();
  assert.strictEqual(body.error.code, 'ENDPOINT_RETIRED');
  assert.strictEqual(body.error.retryable, false);
  assert.strictEqual(body.meta.correlation_id, res.headers.get('x-correlation-id'));
  assert.ok(!('data' in body), 'no account listing or simulated account is returned');
}

async function run() {
  const before = JSON.stringify(db.carrierAccounts);
  await expectRetired(await GET());
  const [first] = db.carrierAccounts;
  const requests = [
    { action: 'TOGGLE_TIER', account_id: first.id },
    { action: 'TOGGLE_TIER', carrier_code: first.carrier_code },
    { action: 'CONNECT_CARRIER', carrier_code: 'GHN', token: 'synthetic-token-1234' },
    { action: 'UNKNOWN' },
  ];
  // Next passes the request; the closed route must ignore it whatever it contains.
  const handle = POST as unknown as (req: NextRequest) => Promise<Response>;
  for (const body of requests) await expectRetired(await handle(post(body)));
  // No memory mutation: no tier escalation and no simulated successful connection.
  assert.strictEqual(JSON.stringify(db.carrierAccounts), before);
  console.log('AC-CAR-02-12 legacy carrier-accounts route closed: pass');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
