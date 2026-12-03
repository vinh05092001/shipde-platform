import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { CanonicalApiException } from '../auth/auth.service';
import { registerReturnIssueBodyParser } from './return-issue-body-parser';
import { ReturnIssueExceptionFilter } from './return-issue.filter';

const ID = '7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a';

function app() {
  const server = express();
  registerReturnIssueBodyParser(server);
  server.post('/api/v1/returns/:id/issue-cases', (req, res) => {
    res.json({ id: req.params.id, body: req.body });
  });
  return server;
}

const post = (path: string, body: string, type = 'application/json') =>
  request(app()).post(path).set('Content-Type', type).send(body);

test('AC-RET-06-07 the route reader answers bad bodies canonically and maps an undecodable id', async () => {
  const path = `/api/v1/returns/${ID}/issue-cases`;
  const ok = await post(path, '{"issue_type":"DAMAGED"}').expect(200);
  assert.deepEqual(ok.body, { id: ID, body: { issue_type: 'DAMAGED' } });
  const mapped = await post('/api/v1/returns/%FF/issue-cases', '{}').expect(200);
  assert.equal(mapped.body.id, 'invalid');
  const bad = ['{"issue_type":"DAMAGED","issue_type":"WRONG_ITEM"}', '{', ''];
  for (const body of bad) {
    const res = await post(path, body).expect(400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.equal(res.headers['cache-control'], 'private, no-store');
  }
  await post(path, 'issue_type=DAMAGED', 'application/x-www-form-urlencoded').expect(400);
  const large = await post(path, `{"x":"${'a'.repeat(5000)}"}`);
  assert.equal(large.status, 413);
  assert.equal(large.body.error.code, 'PAYLOAD_TOO_LARGE');
});

function host(correlationId = ID) {
  const sent: { status?: number; body?: any; headers: Record<string, string> } = { headers: {} };
  const res: any = {
    setHeader: (k: string, v: string) => ((sent.headers[k] = v), res),
    status: (s: number) => ((sent.status = s), res),
    end: (b: string) => ((sent.body = JSON.parse(b)), res),
  };
  const ctx = { getRequest: () => ({ correlationId }), getResponse: () => res };
  return { sent, host: { switchToHttp: () => ctx } as never };
}

test('AC-RET-06-08 the filter keeps a canonical envelope and never echoes or logs input', () => {
  const filter = new ReturnIssueExceptionFilter();
  const lines: string[] = [];
  const original = console.error;
  console.error = (line: string) => lines.push(line);
  try {
    const a = host();
    filter.catch(new CanonicalApiException(401, 'SESSION_INVALID', 'expired'), a.host);
    assert.equal(a.sent.body.error.next_action, 'LOGIN');
    assert.equal(a.sent.headers['Cache-Control'], 'private, no-store');
    const b = host();
    const fields = [{ field: 'x', code: 'C', message: 'm', value: '0912345678' }];
    filter.catch(
      new CanonicalApiException(400, 'VALIDATION_ERROR', 'bad', false, undefined, fields as never),
      b.host
    );
    assert.deepEqual(b.sent.body.error.fields, [{ field: 'x', code: 'C', message: 'm' }]);
    assert.equal(lines.length, 0);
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
