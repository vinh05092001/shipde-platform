import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import { after, before, test } from 'node:test';
import { registerRateVersionBodyParser } from './rate-version-body-parser';

type Middleware = (req: any, res: ServerResponse, next: () => void) => void;
const chain: { path?: string; fn: Middleware }[] = [];
registerRateVersionBodyParser({
  use: (pathOrFn: string | Middleware, fn?: Middleware) =>
    chain.push(typeof pathOrFn === 'string' ? { path: pathOrFn, fn: fn! } : { fn: pathOrFn }),
});

/** Runs the registered middleware like Express, then echoes what the route would see. */
const server = createServer(
  (req: IncomingMessage & { body?: unknown; originalUrl?: string }, res) => {
    req.originalUrl = req.url;
    let i = 0;
    const next = () => {
      const step = chain[i++];
      if (!step) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ reached: true, hasBody: 'body' in req, body: req.body ?? null }));
        return;
      }
      if (step.path && !(req.originalUrl ?? '').toLowerCase().startsWith(step.path)) return next();
      step.fn(req, res, next);
    };
    next();
  }
);

before(() => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)));
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

/** Sends a raw HTTP/1.1 request so the exact framing (chunked, no body bytes) is under test. */
function raw(head: string[], body = ''): Promise<{ status: number; json: any }> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let data = '';
    socket.on('data', (chunk) => (data += chunk.toString('utf8')));
    socket.on('error', reject);
    socket.on('end', () => {
      const [headers, payload] = data.split('\r\n\r\n');
      const status = Number(headers.split(' ')[1]);
      const text = /transfer-encoding: chunked/i.test(headers) ? payload.split('\r\n')[1] : payload;
      resolve({ status, json: JSON.parse(text) });
    });
    socket.end([...head, 'Host: test', 'Connection: close', '', body].join('\r\n'));
  });
}

const ID = '00000000-0000-4000-8000-000000000001';

test('AC-RATE-03-05 an empty chunked body on submit or approve is no body (D6)', async () => {
  for (const action of ['submit', 'approve']) {
    for (const type of ['application/json', 'text/plain']) {
      const { status, json } = await raw(
        [
          `POST /api/v1/rates/versions/${ID}/${action} HTTP/1.1`,
          `Content-Type: ${type}`,
          'Transfer-Encoding: chunked',
        ],
        '0\r\n\r\n'
      );
      assert.equal(status, 200, `${action} ${type}: ${JSON.stringify(json)}`);
      assert.equal(json.reached, true);
      assert.equal(json.body, null);
    }
  }
});

test('AC-RATE-03-05 a chunked review body with bytes is still read strictly', async () => {
  const send = (type: string, chunk: string) =>
    raw(
      [
        `POST /api/v1/rates/versions/${ID}/approve HTTP/1.1`,
        `Content-Type: ${type}`,
        'Transfer-Encoding: chunked',
      ],
      `${Buffer.byteLength(chunk).toString(16)}\r\n${chunk}\r\n0\r\n\r\n`
    );
  const ok = await send('application/json', '{}');
  assert.deepEqual([ok.status, ok.json.body], [200, {}]);
  const text = await send('text/plain', '{}');
  assert.equal(text.status, 400);
  assert.equal(text.json.error.fields[0].code, 'NOT_JSON');
  const broken = await send('application/json', '{');
  assert.equal(broken.status, 400);
  assert.equal(broken.json.error.fields[0].code, 'INVALID_JSON');
});

test('AC-RATE-02-02 an empty chunked create body reaches the validator as no body', async () => {
  const { status, json } = await raw(
    [
      'POST /api/v1/rates/versions HTTP/1.1',
      'Content-Type: application/json',
      'Transfer-Encoding: chunked',
    ],
    '0\r\n\r\n'
  );
  assert.equal(status, 200);
  assert.equal(json.body, null);
});
