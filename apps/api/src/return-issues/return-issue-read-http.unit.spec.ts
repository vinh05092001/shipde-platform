import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { registerReturnIssueBodyParser } from './return-issue-body-parser';

const ID = '7d8e9f0a-1b2c-4d3e-8f4a-5b6c7d8e9f0a';
const CASE = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

/** Production order: the route reader, then the global JSON parser, then the read routes. */
function app() {
  const server = express();
  registerReturnIssueBodyParser(server);
  server.use(express.json());
  server.get('/api/v1/returns/:id/issue-cases', (req, res) =>
    res.json({ id: req.params.id, url: req.url, body: req.body ?? null })
  );
  server.get('/api/v1/returns/:id/issue-cases/:case_id', (req, res) =>
    res.json({ id: req.params.id, case_id: req.params.case_id, url: req.url })
  );
  return server;
}

test('AC-RET-06-13 GET reads rewrite an undecodable id and never read the body', async () => {
  const list = await request(app()).get(`/api/v1/returns/${ID}/issue-cases?x=1`).expect(200);
  assert.deepEqual(list.body, { id: ID, url: `/api/v1/returns/${ID}/issue-cases?x=1`, body: null });
  const bad = await request(app()).get('/api/v1/returns/%FF/issue-cases/').expect(200);
  assert.equal(bad.body.id, 'invalid');
  assert.equal(bad.body.url, '/api/v1/returns/invalid/issue-cases/');
  const badCase = await request(app()).get(`/API/v1/returns/${ID}/issue-cases/%FF?y=2`).expect(200);
  assert.deepEqual(
    [badCase.body.id, badCase.body.case_id, badCase.body.url],
    [ID, 'invalid', `/API/v1/returns/${ID}/issue-cases/invalid?y=2`]
  );
  const both = await request(app()).get('/api/v1/returns/%FF/issue-cases/%FE').expect(200);
  assert.deepEqual([both.body.id, both.body.case_id], ['invalid', 'invalid']);
  const fine = await request(app()).get(`/api/v1/returns/${ID}/issue-cases/${CASE}`).expect(200);
  assert.equal(fine.body.case_id, CASE);
  // A GET body is left to the global parser: the reader neither consumes nor records it.
  const withBody = await request(app())
    .get(`/api/v1/returns/${ID}/issue-cases`)
    .set('Content-Type', 'application/json')
    .send('{"a":1}')
    .expect(200);
  assert.deepEqual(withBody.body.body, { a: 1 });
});
