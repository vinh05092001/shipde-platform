import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import {
  recordedBodyProblem,
  registerShipmentDraftBodyParser,
  SHIPMENT_DRAFT_BODY_LIMIT,
} from './shipment-draft-body-parser';

type Middleware = (req: any, res: any, next: () => void) => void;

function reader(): Middleware {
  const used: unknown[][] = [];
  registerShipmentDraftBodyParser({ use: (...args: unknown[]) => used.push(args) });
  const scoped = used.find((args) => args.length === 2);
  return scoped![1] as Middleware;
}

/** Runs the reader on one request; resolves once it either continues or answers. */
function run(method: string, path: string, headers: Record<string, string>, body: string) {
  const req = Object.assign(new PassThrough(), {
    method,
    originalUrl: `/api/v1/shipment-drafts${path}`,
    url: path,
    headers: { ...headers } as Record<string, string | undefined>,
    body: undefined as unknown,
  });
  const res = {
    statusCode: 0,
    headersSent: false,
    headers: {} as Record<string, unknown>,
    setHeader(name: string, value: unknown) {
      this.headers[name.toLowerCase()] = value;
    },
    end: () => {},
  };
  return new Promise<{ req: typeof req; status: number; continued: boolean }>((resolve) => {
    res.end = () => resolve({ req, status: res.statusCode, continued: false });
    reader()(req, res, () => resolve({ req, status: res.statusCode, continued: true }));
    req.end(body);
  });
}

const JSON_HEADERS = (body: string) => ({
  'content-type': 'application/json',
  'content-length': String(Buffer.byteLength(body)),
});
const DRAFT = '/0b5f3c2e-8d6a-4f1e-9c3b-2a7d5e6f8a90';

describe('FEAT-SHP-01 D12(a) shipment draft body reader', () => {
  it('records a malformed discard body for the controller and continues to the guards', async () => {
    const body = '{"version":';
    const out = await run('POST', `${DRAFT}/discard`, JSON_HEADERS(body), body);
    assert.equal(out.continued, true);
    assert.equal(out.status, 0);
    assert.equal(out.req.body, undefined);
    assert.equal(out.req.headers['content-length'], undefined);
    assert.equal(out.req.headers['transfer-encoding'], undefined);
    const problem = recordedBodyProblem(out.req);
    assert.equal(problem?.getStatus(), 400);
    assert.equal(problem?.code, 'VALIDATION_ERROR');
    assert.deepEqual(
      problem?.fields?.map((f) => [f.field, f.code]),
      [['body', 'INVALID_JSON']]
    );
  });

  it('records duplicate keys, a non-JSON media type and an oversized discard body', async () => {
    const dup = '{"version":1,"version":2}';
    const dupOut = await run('POST', `${DRAFT}/discard/`, JSON_HEADERS(dup), dup);
    assert.equal(recordedBodyProblem(dupOut.req)?.fields?.[0].code, 'DUPLICATE_KEY');

    const text = await run(
      'POST',
      `${DRAFT}/discard`,
      { 'content-type': 'text/plain', 'content-length': '3' },
      'abc'
    );
    assert.equal(text.continued, true);
    assert.equal(recordedBodyProblem(text.req)?.fields?.[0].code, 'NOT_JSON');

    const big = 'x'.repeat(SHIPMENT_DRAFT_BODY_LIMIT + 1);
    const large = await run('POST', `${DRAFT}/discard`, JSON_HEADERS(big), big);
    assert.equal(large.continued, true);
    assert.equal(recordedBodyProblem(large.req)?.getStatus(), 413);
    assert.equal(large.req.headers['content-length'], undefined);

    const chunked = await run(
      'POST',
      `${DRAFT}/discard`,
      { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      big
    );
    assert.equal(chunked.continued, true);
    assert.equal(recordedBodyProblem(chunked.req)?.getStatus(), 413);
    assert.equal(chunked.req.headers['transfer-encoding'], undefined);
  });

  it('parses a valid discard body and records nothing', async () => {
    const body = '{"version":2}';
    const out = await run('POST', `${DRAFT}/discard`, JSON_HEADERS(body), body);
    assert.equal(out.continued, true);
    assert.deepEqual(out.req.body, { version: 2 });
    assert.equal(recordedBodyProblem(out.req), null);
  });

  it('A1 create and save still answer a malformed body themselves (D8)', async () => {
    const body = '{"version":';
    const out = await run('PATCH', DRAFT, JSON_HEADERS(body), body);
    assert.equal(out.continued, false);
    assert.equal(out.status, 400);
    assert.equal(recordedBodyProblem(out.req), null);
  });
});
