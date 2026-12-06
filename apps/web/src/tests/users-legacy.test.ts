import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { NextRequest } from 'next/server';
import ts from 'typescript';
import { GET, POST } from '../app/api/users/route';

const url = 'https://example.invalid/api/users';

test('the retired handler has no application or store imports', () => {
  const source = readFileSync(new URL('../app/api/users/route.ts', import.meta.url), 'utf8');
  const { importedFiles } = ts.preProcessFile(source, true, true);
  assert.deepEqual(
    importedFiles.map((file) => file.fileName).filter((name) => name !== 'next/server'),
    []
  );
});

async function expectRetired(
  handler: (request: NextRequest) => Response | Promise<Response>,
  request: NextRequest
) {
  const response = await handler(request);
  assert.equal(response.status, 410);
  assert.equal(request.bodyUsed, false);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const id = response.headers.get('x-correlation-id');
  assert.match(id ?? '', /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  const body = await response.json();
  assert.deepEqual(body, {
    error: {
      code: 'ENDPOINT_RETIRED',
      message: 'Đường dẫn này đã ngừng hoạt động',
      retryable: false,
      next_action: 'Quản lý người dùng tại /settings/users và phiên đăng nhập tại /sessions',
    },
    meta: { correlation_id: id },
  });
  return id;
}

test('GET returns only the retirement envelope with a fresh correlation ID', async () => {
  const first = await expectRetired(GET, new NextRequest(url));
  const second = await expectRetired(GET, new NextRequest(url));
  assert.notEqual(first, second);
});

for (const [scenario, body] of [
  [
    'invite',
    JSON.stringify({
      action: 'INVITE_USER',
      full_name: 'Example',
      email: 'a@example.invalid',
      role: 'OWNER',
    }),
  ],
  ['revoke', JSON.stringify({ action: 'REVOKE_DEVICE', device_id: 'synthetic-device' })],
  ['malformed JSON', '{'],
]) {
  test(`POST returns the retirement envelope without consuming ${scenario}`, async () => {
    const request = new NextRequest(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    await expectRetired(POST, request);
  });
}
