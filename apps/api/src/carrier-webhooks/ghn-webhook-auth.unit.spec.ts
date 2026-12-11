import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { ghnCallbackCredential, readGhnCallback, verifyGhnAuthorization } from './ghn-webhook-auth';

const account = randomUUID();
const vault = new CarrierVault(Buffer.alloc(32, 7));
const key = (id: string, version: number) => vault.webhookSecret(id, version);
const auth = (id: string, version: number) =>
  `Bearer v${version}.${ghnCallbackCredential(key(id, version)).toString('hex')}`;
const fails = (status: number) => (e: unknown) =>
  e instanceof CanonicalApiException && e.getStatus() === status;

test('GHN bearer is purpose-, account- and version-bound and rejects malformed headers', () => {
  const header = auth(account, 2);
  assert.equal(verifyGhnAuthorization(key, account.toUpperCase(), header).version, 2);
  for (const bad of [
    undefined,
    [header, header],
    header + ', ' + header,
    header.replace('v2.', 'v1.'),
    auth(randomUUID(), 2),
    'Bearer v2.' + key(account, 2).toString('hex'),
  ]) {
    assert.throws(() => verifyGhnAuthorization(key, account, bad), fails(401));
  }
});

test('the callback identity uses provider order code, event type and time, not financial fields', () => {
  const time = new Date();
  const body = {
    ShopID: 196560,
    OrderCode: 'GHN42',
    Type: 'switch_status',
    Status: 'delivered',
    Time: time.toISOString(),
  };
  const first = readGhnCallback(body, time.getTime());
  assert.match(first.eventId, /^ghn-[a-f0-9]{64}$/);
  assert.equal(first.shopId, 196560);
  assert.equal(readGhnCallback({ ...body, CODAmount: 29 }, time.getTime()).eventId, first.eventId);
  assert.notEqual(
    readGhnCallback({ ...body, Type: 'create' }, time.getTime()).eventId,
    first.eventId
  );
  for (const invalid of [
    { Type: 'cod' },
    { ShopID: '196560' },
    { Time: 'tomorrow' },
    { Status: 1 },
  ]) {
    assert.throws(() => readGhnCallback({ ...body, ...invalid }, time.getTime()), fails(400));
  }
});
