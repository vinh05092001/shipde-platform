import assert from 'node:assert/strict';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { registerCaseTransitionBodyParser, rewriteTransitionPath } from './case-transition-body';

const ID = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const PATH = `/api/v1/findings/${ID}/case/transitions`;
type Handler = (
  req: IncomingMessage & { body?: unknown },
  res: ServerResponse,
  next: () => void
) => void;

/** The registered middleware behind a plain HTTP server; `next` answers 200 with what it parsed. */
async function serve(run: (url: string) => Promise<void>) {
  let handler: Handler | undefined;
  registerCaseTransitionBodyParser({ use: (fn: Handler) => (handler = fn) });
  const server = createServer((req, res) =>
    handler?.(req, res, () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ url: req.url, body: (req as { body?: unknown }).body ?? null }));
    })
  );
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise((ok) => server.close(ok));
  }
}

const post = (base: string, body: string, type = 'application/json', path = PATH) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': type, 'x-correlation-id': 'c0ffee00-0000-4000-8000-000000000000' },
    body,
  });

test('AC-CAS-03-07 the transition body is read once, canonically refused when malformed', async () => {
  await serve(async (base) => {
    const ok = await post(base, '{"from":"SUBMITTED","to":"CARRIER_REJECTED"}');
    assert.equal(ok.status, 200);
    assert.deepEqual(((await ok.json()) as { body: unknown }).body, {
      from: 'SUBMITTED',
      to: 'CARRIER_REJECTED',
    });
    const cases: Array<[string, string, number, string]> = [
      [
        '{"from":"SUBMITTED","to":"X","to":"CARRIER_REJECTED"}',
        'application/json',
        400,
        'DUPLICATE_KEY',
      ],
      ['{"from":', 'application/json', 400, 'INVALID_JSON'],
      ['{"from":"SUBMITTED","to":"CARRIER_REJECTED"}', 'text/plain', 415, 'NOT_JSON'],
      [`{"from":"${'A'.repeat(2048)}"}`, 'application/json', 413, 'TOO_LARGE'],
    ];
    for (const [body, type, status, field] of cases) {
      const res = await post(base, body, type);
      assert.equal(res.status, status, field);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      const json = (await res.json()) as {
        error: { fields: Array<{ code: string }> };
        meta: { correlation_id: string };
      };
      assert.equal(json.error.fields[0].code, field);
      assert.equal(json.meta.correlation_id, 'c0ffee00-0000-4000-8000-000000000000');
      assert.ok(!JSON.stringify(json).includes('SUBMITTED'), 'the body is never echoed');
    }
    // Other routes are untouched: their own parsers decide.
    const other = await post(
      base,
      '{"a":1,"a":2}',
      'application/json',
      `/api/v1/findings/${ID}/case`
    );
    assert.equal(other.status, 200);
    assert.equal(((await other.json()) as { body: unknown }).body, null);
  });
});

test('AC-CAS-03-07 an undecodable finding id becomes a fixed unknown id, never echoed', () => {
  assert.equal(
    rewriteTransitionPath('/api/v1/findings/%FF/case/transitions?x=1'),
    '/api/v1/findings/invalid/case/transitions?x=1'
  );
  assert.equal(rewriteTransitionPath(PATH), PATH);
  assert.equal(rewriteTransitionPath('/api/v1/findings/%FF/case'), '/api/v1/findings/%FF/case');
});
