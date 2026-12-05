import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { CredentialErrorFilter } from './credential-error.filter';
import { rotateInput } from './credential-input';

const SECRET = 'sensitive-marker-token';
// Built at run time so the secret scanner does not read a fixed key literal as a credential.
const KEY = `rotate-${randomUUID()}`;

test('AC-CAR-05-05 rotation input names invalid fields without echoing values', () => {
  const id = randomUUID();
  assert.deepEqual(rotateInput(id.toUpperCase(), { credential: { token: SECRET } }, KEY), {
    account: id,
    key: KEY,
    token: SECRET,
    expires_at: null,
  });
  for (const [target, body, key, fields] of [
    [id, {}, undefined, ['Idempotency-Key', 'credential']],
    [SECRET, { credential: { token: SECRET } }, KEY, ['id']],
    [id, { credential: { token: SECRET } }, 'short', ['Idempotency-Key']],
    [id, { credential: { token: SECRET }, merchant_id: SECRET }, KEY, ['body']],
    [id, { credential: { token: SECRET, extra: SECRET } }, KEY, ['credential']],
    [id, { credential: { token: '  ' } }, KEY, ['credential.token']],
    [id, { credential: { token: SECRET.repeat(400) } }, KEY, ['credential.token']],
  ] as const) {
    assert.throws(
      () => rotateInput(target, body, key),
      (err) => {
        assert.ok(err instanceof CanonicalApiException);
        assert.equal(err.getStatus(), 400);
        assert.deepEqual(
          err.fields?.map((f) => f.field),
          fields
        );
        assert.ok(!JSON.stringify(err.getResponse()).includes(SECRET));
        return true;
      }
    );
  }
});

test('AC-CAR-05-05 filter wraps every failure in the canonical envelope', () => {
  const sent: { status?: number; body?: Record<string, unknown> } = {};
  const headers: Record<string, string> = {};
  const res = {
    setHeader: (name: string, value: string) => (headers[name] = value),
    status(code: number) {
      sent.status = code;
      return this;
    },
    json: (body: Record<string, unknown>) => (sent.body = body),
  };
  const correlationId = randomUUID();
  const host = {
    switchToHttp: () => ({ getRequest: () => ({ correlationId }), getResponse: () => res }),
  } as unknown as ArgumentsHost;
  const filter = new CredentialErrorFilter();

  filter.catch(new Error(`driver failure ${SECRET}`), host);
  assert.equal(sent.status, 500);
  assert.deepEqual(sent.body, {
    error: { code: 'INTERNAL_ERROR', message: 'Đã có lỗi xảy ra', retryable: true },
    meta: { correlation_id: correlationId },
  });
  assert.equal(headers['Cache-Control'], 'no-store');

  filter.catch(new CanonicalApiException(409, 'IDEMPOTENCY_CONFLICT', 'conflict'), host);
  assert.equal(sent.status, 409);
  assert.equal((sent.body?.error as { code: string }).code, 'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(sent.body?.meta, { correlation_id: correlationId });
});
