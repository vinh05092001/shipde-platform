import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { CanonicalApiException } from '../auth/auth.service';
import { registerReturnEvidenceBodyParser } from './return-evidence-body-parser';
import { ReturnEvidenceExceptionFilter } from './return-evidence.filter';

const ID = '7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a';

function app() {
  const server = express();
  registerReturnEvidenceBodyParser(server, 64);
  server.post('/api/v1/returns/:id/direct-evidence', (req, res) => {
    res.json({ id: req.params.id, body: req.body });
  });
  return server;
}

const post = (path: string, body: string) =>
  request(app()).post(path).set('Content-Type', 'application/json').send(body);

test('AC-RET-04-07 the route reader answers bad JSON canonically and maps an undecodable id', async () => {
  const ok = await post(`/api/v1/returns/${ID}/direct-evidence`, '{"file_name":"a.png"}').expect(
    200
  );
  assert.deepEqual(ok.body, { id: ID, body: { file_name: 'a.png' } });
  const mapped = await post('/api/v1/returns/%FF/direct-evidence', '{}').expect(200);
  assert.equal(mapped.body.id, 'invalid');
  for (const bad of ['{"a":1,"a":2}', '{', '']) {
    const res = await post(`/api/v1/returns/${ID}/direct-evidence`, bad).expect(400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  }
  const large = await post(`/api/v1/returns/${ID}/direct-evidence`, `{"x":"${'a'.repeat(70000)}"}`);
  assert.equal(large.status, 413);
  assert.equal(large.body.error.code, 'PAYLOAD_TOO_LARGE');
});

function host(correlationId = ID) {
  const sent: { status?: number; body?: any; headers: Record<string, string> } = { headers: {} };
  const res = {
    setHeader: (k: string, v: string) => (sent.headers[k] = v),
    status: (s: number) => ((sent.status = s), res),
    json: (b: unknown) => ((sent.body = b), res),
  };
  const ctx = { getRequest: () => ({ correlationId }), getResponse: () => res };
  return { sent, host: { switchToHttp: () => ctx } as never };
}

test('AC-RET-04-08 the filter keeps a canonical envelope and never echoes or logs input', () => {
  const filter = new ReturnEvidenceExceptionFilter();
  const lines: string[] = [];
  const original = console.error;
  console.error = (line: string) => lines.push(line);
  try {
    const a = host();
    filter.catch(new CanonicalApiException(401, 'SESSION_INVALID', 'expired'), a.host);
    assert.equal(a.sent.body.error.next_action, 'LOGIN');
    const b = host();
    const fields = [{ field: 'x', code: 'C', message: 'm', value: '0912345678' }];
    filter.catch(
      new CanonicalApiException(400, 'VALIDATION_ERROR', 'bad', false, undefined, fields as never),
      b.host
    );
    assert.deepEqual(b.sent.body.error.fields, [{ field: 'x', code: 'C', message: 'm' }]);
    const c = host('phone-0912345678');
    filter.catch(new TypeError('secret 0912345678'), c.host);
    assert.equal(c.sent.status, 500);
    assert.equal(c.sent.body.error.code, 'INTERNAL_ERROR');
    assert.equal(c.sent.body.meta.correlation_id, 'phone-0912345678');
    assert.equal(lines.length, 1);
    assert.ok(lines[0].includes('TypeError'));
    assert.ok(!lines[0].includes('0912345678'));
  } finally {
    console.error = original;
  }
});
