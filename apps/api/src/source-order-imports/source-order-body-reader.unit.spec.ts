import { strict as assert } from 'node:assert';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  registerSourceOrderProfileReader,
  SOURCE_ORDER_PROFILE_PATH,
} from './source-order-body-reader';

/** Runs the route-scoped reader on a real HTTP request; `next` reports what the route would see. */
async function throughReader(body: Buffer, headers: Record<string, string>) {
  let reader: ((req: IncomingMessage, res: ServerResponse, next: () => void) => void) | undefined;
  registerSourceOrderProfileReader({ use: (_path: string, fn: typeof reader) => (reader = fn) }, 8);
  const server = createServer((req, res) =>
    reader!(req, res, () => {
      const read = (req as { sourceOrderCsv?: { problem?: string } }).sourceOrderCsv;
      res.end(JSON.stringify({ routed: true, problem: read?.problem ?? null }));
    })
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}${SOURCE_ORDER_PROFILE_PATH}`, {
      method: 'POST',
      headers,
      body,
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  } finally {
    server.close();
  }
}

test('AC-IMP-03-04: the reader defers every file problem to the route, after the access checks', async () => {
  const csvType = { 'content-type': 'text/csv' };
  for (const [body, headers, problem] of [
    [Buffer.from([0x41, 0xff]), csvType, 'not_utf8'],
    [Buffer.from('x'.repeat(9)), csvType, 'too_large'],
    [Buffer.from('{}'), { 'content-type': 'application/json' }, 'not_csv'],
    [Buffer.from('a,b'), csvType, null],
  ] as const) {
    assert.deepEqual(await throughReader(body, headers), {
      status: 200,
      body: { routed: true, problem },
    });
  }
});

/** The global JSON and urlencoded parsers exactly as production loads them, through Nest's adapter. */
const platformRequire = createRequire(require.resolve('@nestjs/platform-express'));
const bodyParser = platformRequire('body-parser') as Record<
  'json' | 'urlencoded',
  () => Middleware
>;
const [jsonParser, formParser] = [bodyParser.json(), bodyParser.urlencoded()];
type Middleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: (err?: unknown) => void
) => void;

/**
 * Streams a body in two parts with a pause between them, through the reader and then the global
 * JSON parser, so the parser runs while the body is still arriving unless the reader waited for it.
 */
async function throughReaderThenJson(parts: [string, string], headers: Record<string, string>) {
  let reader: Middleware | undefined;
  registerSourceOrderProfileReader({ use: (_path: string, fn: Middleware) => (reader = fn) }, 8);
  const server = createServer((req, res) =>
    reader!(req, res, () =>
      jsonParser(req, res, (jsonErr?: unknown) =>
        formParser(req, res, (formErr?: unknown) => {
          const err = jsonErr ?? formErr;
          const read = (req as { sourceOrderCsv?: { problem?: string } }).sourceOrderCsv;
          const status = (err as { status?: number } | undefined)?.status;
          res.end(JSON.stringify({ parserError: status ?? null, problem: read?.problem ?? null }));
        })
      )
    )
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const req = request(
        { port, host: '127.0.0.1', method: 'POST', path: SOURCE_ORDER_PROFILE_PATH, headers },
        (res) => {
          let text = '';
          res.on('data', (c: Buffer) => (text += c.toString('utf8')));
          res.on('end', () =>
            resolve({ status: res.statusCode, ...(JSON.parse(text || '{}') as object) })
          );
        }
      );
      req.on('error', reject);
      req.write(parts[0]);
      setTimeout(() => req.end(parts[1]), 50);
    });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test('AC-IMP-03-04: a JSON, form or oversized body never reaches the global parsers, so the route answers', async () => {
  const json = { 'content-type': 'application/json' };
  for (const [parts, headers, problem] of [
    [['{"a', '":'], { ...json, 'content-length': '5' }, 'not_csv'],
    [['{"a":', '1}'], { ...json, 'content-length': '7' }, 'not_csv'],
    [['{"a":', '"xxxxx"}'], { ...json, 'content-length': '13' }, 'too_large'],
    [['{"a":', '"xxxxx"}'], { 'content-type': 'text/csv' }, 'too_large'],
    // D7: a chunked body above the limit is 413 even when its type is also wrong.
    [['{"a":', '"xxxxx"}'], json, 'too_large'],
    [
      ['a=', '1'],
      { 'content-type': 'application/x-www-form-urlencoded; charset=latin1' },
      'not_csv',
    ],
  ] as const) {
    assert.deepEqual(await throughReaderThenJson([...parts], headers), {
      status: 200,
      parserError: null,
      problem,
    });
  }
});
