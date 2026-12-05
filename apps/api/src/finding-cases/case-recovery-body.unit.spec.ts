import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import { applyBodyParsers } from '../body-parsers';
import { rewriteCasePath } from './finding-case-guard';

const FINDING = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const PATH = `/api/v1/findings/${FINDING}/case/recoveries`;

/** The production parser chain; the last handler reports what the guards and controller receive. */
function productionChain() {
  const adapter = new ExpressAdapter();
  applyBodyParsers(
    {
      use: (...args: unknown[]) => adapter.use(...args),
      set: (setting: string, value: unknown) => adapter.set(setting, value),
      useBodyParser: (type: string, options: unknown) =>
        adapter.useBodyParser(type as 'json', false, options as never),
    } as never,
    1024
  );
  const app = adapter.getInstance();
  app.use((req: { caseMoneyBodyError?: string; body?: unknown; url: string }, res: any) =>
    res.status(200).json({ error: req.caseMoneyBodyError ?? null, body: req.body ?? null })
  );
  return app;
}

test('AC-CAS-03-17 the installment body is read strictly and refused only after the guards', async () => {
  const app = productionChain();
  const body = `{"bank_line_id":"${FINDING}","amount_vnd":5000}`;
  const ok = await request(app).post(PATH).set('content-type', 'application/json').send(body);
  assert.deepEqual(ok.body, { error: null, body: { bank_line_id: FINDING, amount_vnd: 5000 } });
  const refused: Array<[string, string]> = [
    ['{"amount_vnd":1,"amount_vnd":2}', 'INVALID_JSON'],
    ['{"x":', 'INVALID_JSON'],
    [`{"amount_vnd":1${' '.repeat(2000)}}`, 'TOO_LONG'],
  ];
  for (const [text, reason] of refused) {
    const res = await request(app).post(PATH).set('content-type', 'application/json').send(text);
    // The reason waits on the request; the controller raises it after authorization.
    assert.deepEqual([res.status, res.body.error], [200, reason], text.slice(0, 30));
  }
  // A rounded literal is not rounded: it reaches validation as NaN (INVALID_AMOUNT there).
  const rounded = await request(app)
    .post(PATH)
    .set('content-type', 'application/json')
    .send('{"amount_vnd":1.0}');
  assert.deepEqual(rounded.body, { error: null, body: { amount_vnd: null } });
  const listed = await request(app).get(PATH).set('content-type', 'application/json').send('{}');
  assert.equal(listed.status, 400);
  assert.equal(listed.body.error.code, 'VALIDATION_ERROR');
  assert.equal((await request(app).get(PATH)).status, 200);
  assert.equal(
    rewriteCasePath('/api/v1/findings/%FF/case/recoveries'),
    '/api/v1/findings/invalid/case/recoveries'
  );
});
