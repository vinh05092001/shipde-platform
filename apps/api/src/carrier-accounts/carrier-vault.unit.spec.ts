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
