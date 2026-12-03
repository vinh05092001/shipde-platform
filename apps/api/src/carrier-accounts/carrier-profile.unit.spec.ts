import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { profileInput } from './carrier-account-input';

test('AC-CAR-03-03 accepts only a UUID and the two documented profile values', () => {
  const id = randomUUID();
  for (const permission_profile of ['OBSERVE', 'ACTION']) {
    assert.equal(profileInput(id, { permission_profile }), permission_profile);
  }
  for (const [target, body] of [
    ['sensitive-marker', { permission_profile: 'ACTION' }],
    [id, null],
    [id, {}],
    [id, { permission_profile: 'sensitive-marker' }],
    [id, { permission_profile: 'ACTION', merchant_id: 'sensitive-marker' }],
  ] as const) {
    assert.throws(
      () => profileInput(target, body),
      (err) =>
        err instanceof CanonicalApiException &&
        err.getStatus() === 400 &&
        !JSON.stringify(err.getResponse()).includes('sensitive-marker')
    );
  }
});
