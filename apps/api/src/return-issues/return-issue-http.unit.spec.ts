import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { CanonicalApiException } from '../auth/auth.service';
import { registerReturnIssueBodyParser } from './return-issue-body-parser';
import { UnreadableIssueBody } from './return-issue-input';
import { ReturnIssueExceptionFilter } from './return-issue.filter';

const ID = '7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a';

function app() {
  const server = express();
  registerReturnIssueBodyParser(server);
  server.post('/api/v1/returns/:id/issue-cases', (req, res) => {
    const problem = req.body instanceof UnreadableIssueBody ? req.body.status : undefined;
    res.json(problem ? { id: req.params.id, problem } : { id: req.params.id, body: req.body });
  });
  return server;
}

const post = (path: string, body: string, type = 'application/json') =>
  request(app()).post(path).set('Content-Type', type).send(body);

test('AC-RET-06-07 the route reader records bad bodies and maps an undecodable id', async () => {
  const path = `/api/v1/returns/${ID}/issue-cases`;
  const ok = await post(path, '{"issue_type":"DAMAGED"}').expect(200);
  assert.deepEqual(ok.body, { id: ID, body: { issue_type: 'DAMAGED' } });
  const mapped = await post('/api/v1/returns/%FF/issue-cases', '{}').expect(200);
  assert.equal(mapped.body.id, 'invalid');
  const bad = ['{"issue_type":"DAMAGED","issue_type":"WRONG_ITEM"}', '{', ''];
  for (const body of bad) {
    const res = await post(path, body).expect(200);
    assert.deepEqual(res.body.problem, 400);
  }
  const form = await post(path, 'issue_type=DAMAGED', 'application/x-www-form-urlencoded');
  assert.equal(form.body.problem, 400);
  const large = await post(path, `{"x":"${'a'.repeat(5000)}"}`).expect(200);
  assert.equal(large.body.problem, 413);
  // D5: the guards answer first, so a malformed body never hides the 401 or the %FF 404.
  const guarded = express();
  registerReturnIssueBodyParser(guarded);
  guarded.use((_req, res) => void res.status(401).json({ error: { code: 'SESSION_INVALID' } }));
  for (const body of ['{', `{"x":"${'a'.repeat(5000)}"}`]) {
    const res = await request(guarded)
      .post('/api/v1/returns/%FF/issue-cases')
      .set('Content-Type', 'application/json')
      .send(body);
    assert.equal(res.status, 401);
  }
});

/** Production order: the route reader, then the global JSON parser (`applyBodyParsers`). */
function appWithGlobalJson() {
  const server = express();
  registerReturnIssueBodyParser(server);
  server.use(express.json());
  server.post('/api/v1/returns/:id/issue-cases', (req, res) => {
    const problem = req.body instanceof UnreadableIssueBody ? req.body.status : undefined;
    res.json(problem ? { id: req.params.id, problem } : { id: req.params.id, body: req.body });
  });
  return server;
}

/** Sends `POST <target>` verbatim, so the request line can carry an absolute-form target. */
async function rawPost(target: string, body: string) {
  const server = appWithGlobalJson().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await new Promise<{ status: number; body: any }>((resolve, reject) => {
      const headers = { 'Content-Type': 'application/json' };
      const options = { host: '127.0.0.1', port, method: 'POST', path: target, headers };
      const req = httpRequest(options, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown = text;
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = text; // not JSON: the raw text is the body under test
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      });
      req.on('error', reject);
      req.end(body);
    });
  } finally {
    server.close();
  }
}

test('AC-RET-06-07 an absolute-form target cannot skip the route reader (D7)', async () => {
  const origin = 'http://api.example';
  const target = `${origin}/api/v1/returns/${ID}/issue-cases`;
  const ok = await rawPost(target, '{"issue_type":"DAMAGED"}');
  assert.deepEqual(ok.body, { id: ID, body: { issue_type: 'DAMAGED' } });
  // The global parser would collapse the duplicate key to WRONG_ITEM and open a case.
  for (const bad of ['{"issue_type":"DAMAGED","issue_type":"WRONG_ITEM"}', '{']) {
    const res = await rawPost(target, bad);
    assert.equal(res.status, 200);
    assert.equal(res.body.problem, 400);
  }
  const large = await rawPost(target, `{"x":"${'a'.repeat(5000)}"}`);
  assert.equal(large.body.problem, 413);
  const mapped = await rawPost(`${origin}/api/v1/returns/%FF/issue-cases?x=1`, '{}');
  assert.equal(mapped.status, 200);
  assert.equal(mapped.body.id, 'invalid');
  // Express routes the same mixed-case, trailing-slash pathname, so the reader must match it too.
  const variant = await rawPost(`${origin}/API/v1/Returns/${ID}/Issue-Cases/`, '{"a":1,"a":2}');
  assert.equal(variant.body.problem, 400);
  // A percent-encoded literal segment is not routed by Express either, so nothing reaches a handler.
  const encoded = await rawPost(`${origin}/api/v1/%72eturns/${ID}/issue-cases`, '{"a":1,"a":2}');
  assert.equal(encoded.status, 404);
  const slashInId = await rawPost(
    `${origin}/api/v1/returns/${ID}%2Fx/issue-cases`,
    '{"a":1,"a":2}'
  );
  assert.equal(slashInId.body.problem, 400);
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

test('AC-RET-06-04 the 200 replay contract allows an empty scoped evidence list; 201 needs one', () => {
  const yaml = readFileSync(
    resolve(__dirname, '../../../../docs/product-spec/contracts/openapi.yaml'),
    'utf8'
  );
  const op = yaml.slice(yaml.indexOf('operationId: openReturnIssueCase'));
  const ok = op.slice(op.indexOf("'200':"), op.indexOf("'201':"));
  const created = op.slice(op.indexOf("'201':"), op.indexOf("'400':"));
  assert.match(ok, /schemas\/ReturnIssueCaseReplayResponse'/);
  assert.match(created, /schemas\/ReturnIssueCaseResponse'/);
  const schema = (name: string) => {
    const block = yaml.slice(yaml.indexOf(`\n    ${name}:\n`) + 1);
    return block.slice(0, block.slice(1).search(/\n {4}\w/) + 1);
  };
  assert.match(schema('ReturnIssueCase'), /minItems: 1/);
  assert.doesNotMatch(schema('ReturnIssueCaseReplay'), /minItems/);
  assert.match(schema('ReturnIssueCaseReplayResponse'), /schemas\/ReturnIssueCaseReplay'/);
});
