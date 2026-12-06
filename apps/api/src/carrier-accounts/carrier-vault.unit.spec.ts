import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CarrierVault } from './carrier-vault';

test('AC-CAR-02-03 vault ciphertext can only be opened for its tenant, account and version', () => {
  const vault = new CarrierVault(randomBytes(32));
  const address = { merchant_id: randomUUID(), account_id: randomUUID(), version_id: randomUUID() };
  const token = randomBytes(32).toString('hex');
  const ciphertext = vault.seal(address, token);
  assert.ok(vault.open(address, ciphertext) === token);
  for (const field of Object.keys(address)) {
    assert.throws(() => vault.open({ ...address, [field]: randomUUID() }, ciphertext));
  }
});

test('AC-TRK-01-07 versioned webhook secret derivation preserves v1, isolates versions/accounts, and rejects invalid versions', () => {
  const vault = new CarrierVault(randomBytes(32));
  const accountA = randomUUID();
  const accountB = randomUUID();

  const v1Default = vault.webhookSecret(accountA);
  const v1Explicit = vault.webhookSecret(accountA, 1);
  const v1Upper = vault.webhookSecret(accountA.toUpperCase(), 1);
  const v2A = vault.webhookSecret(accountA, 2);
  const v2B = vault.webhookSecret(accountB, 2);

  assert.ok(v1Default.length === 32);
  assert.ok(v1Default.equals(v1Explicit), 'default version must match explicit v1');
  assert.ok(v1Default.equals(v1Upper), 'derivation must normalize account UUID case');
  assert.ok(!v1Default.equals(v2A), 'v2 must differ from v1 for the same account');
  assert.ok(!v2A.equals(v2B), 'v2 must differ across accounts');

  for (const invalidVersion of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => vault.webhookSecret(accountA, invalidVersion));
  }
  const unconfigured = new CarrierVault();
  assert.throws(() => unconfigured.webhookSecret(accountA, 1));
});
