import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { readStatementFile } from '@/features/carrier-statements/statement-file';
import {
  type StatementUploadBody,
  type UploadResult,
  uploadStatement,
} from '@/features/carrier-statements/statement-upload-api';
import { createUploadSession } from '@/features/carrier-statements/upload-session';

// FEAT-IMP-04 Slice B1: the request, failure kinds (D33), exact bytes (D31) and dropped answers.
const BODY: StatementUploadBody = Object.freeze({
  carrier_account_id: '11111111-1111-4111-8111-111111111111',
  file_name: 'statement.csv',
  content: 'waybill,batch_ref\n',
});
const DATA = {
  id: '22222222-2222-4222-8222-222222222222',
  carrier_account_id: BODY.carrier_account_id,
  revision: 1,
  status: 'STAGED',
  file_name: 'statement.csv',
  file_size_bytes: 18,
  file_sha256: 'b'.repeat(64),
  mapping_version: 1,
  normalization_version: 1,
  line_count: 1,
  error_line_count: 0,
  warning_line_count: 0,
  batches: [],
  issues: [],
  issues_truncated: false,
  created_by: '33333333-3333-4333-8333-333333333333',
  created_at: '2026-12-04T08:00:00Z',
};

const realFetch = globalThis.fetch;
const sent: { url: string; init: RequestInit }[] = [];
function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers,
    });
  }) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
  sent.length = 0;
});

test('AC-IMP-04-18/19: 201 is a new revision, 200 the stored import; the exact body is sent', async () => {
  answer(201, { data: DATA, meta: { correlation_id: 'corr-201' } });
  const created = await uploadStatement('tok-a', BODY);
  assert.ok(created.ok && !created.duplicate && created.data.revision === 1);
  assert.equal(created.ok && created.correlationId, 'corr-201');
  assert.match(sent[0].url, /\/api\/v1\/carrier-statements\/imports$/);
  assert.equal(sent[0].init.method, 'POST');
  assert.equal(sent[0].init.body, JSON.stringify(BODY));
  assert.equal(new Headers(sent[0].init.headers).get('authorization'), 'Bearer tok-a');
  answer(200, { data: DATA, meta: { correlation_id: 'corr-200' } });
  const again = await uploadStatement('tok-a', BODY);
  assert.ok(again.ok && again.duplicate);
});

test('AC-IMP-04-20: every failure is a fixed kind with a safe correlation id and no server text', async () => {
  const cases: [number, unknown, string][] = [
    [
      401,
      { error: { code: 'SESSION_INVALID', message: 'x' }, meta: { correlation_id: 'c-401' } },
      'session',
    ],
    [403, { error: { code: 'FORBIDDEN' }, meta: { correlation_id: 'c-403' } }, 'forbidden'],
    [413, { error: { code: 'PAYLOAD_TOO_LARGE' }, meta: { correlation_id: 'c-413' } }, 'too-large'],
    [
      409,
      { error: { code: 'CONFLICT', retryable: true }, meta: { correlation_id: 'c-409' } },
      'unknown',
    ],
    [503, { error: { code: 'STORAGE_UNAVAILABLE' }, meta: { correlation_id: 'c-503' } }, 'unknown'],
    [500, 'not json', 'unknown'],
    [206, { data: DATA, meta: { correlation_id: 'c-206' } }, 'unknown'],
    [201, { data: { ...DATA, revision: 0 }, meta: { correlation_id: 'c-bad' } }, 'unknown'],
    [201, { data: DATA, meta: { correlation_id: 'c-x' }, extra: true }, 'unknown'],
  ];
  for (const [status, body, kind] of cases) {
    answer(status, body);
    const result = await uploadStatement('tok', BODY);
    assert.equal(result.ok, false, `${status}`);
    assert.equal(!result.ok && result.kind, kind, `${status}`);
  }
  answer(400, {
    error: {
      code: 'VALIDATION_ERROR',
      fields: [
        { field: 'carrier_account_id', code: 'NOT_FOUND', message: 'server text' },
        { field: 'content', code: 'UNKNOWN_COLUMN' },
        { field: 'content', code: 'not a code' },
      ],
    },
    meta: { correlation_id: 'c-400' },
  });
  const invalid = await uploadStatement('tok', BODY);
  assert.deepEqual(invalid, {
    ok: false,
    kind: 'invalid',
    fields: ['carrier_account_id:NOT_FOUND', 'content:UNKNOWN_COLUMN'],
    correlationId: 'c-400',
  });
  answer(503, 'down', { 'x-correlation-id': 'hdr-1' });
  const header = await uploadStatement('tok', BODY);
  assert.equal(!header.ok && header.correlationId, 'hdr-1');
  answer(503, { meta: { correlation_id: '<script>' } });
  const unsafe = await uploadStatement('tok', BODY);
  assert.equal(!unsafe.ok && unsafe.correlationId, null);
  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as unknown as typeof fetch;
  const lost = await uploadStatement('tok', BODY);
  assert.equal(!lost.ok && lost.kind, 'unknown');
});

test('AC-IMP-04-20: a retry resends exactly the same frozen body', async () => {
  const bodies: string[] = [];
  const fake = async (_t: string, body: StatementUploadBody): Promise<UploadResult> => {
    bodies.push(JSON.stringify(body));
    return { ok: false, kind: 'unknown', fields: [], correlationId: null };
  };
  const session = createUploadSession('tok', fake, () => 'tok');
  await session.upload(BODY);
  await session.upload(BODY);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);
  assert.ok(Object.isFrozen(BODY));
});

const file = (name: string, bytes: number[]) => ({
  name,
  size: bytes.length,
  arrayBuffer: async () => new Uint8Array(bytes).buffer,
});

test('AC-IMP-04-21: the file is sent with its exact bytes; non UTF-8, empty and non-CSV are refused', async () => {
  const withBom = [0xef, 0xbb, 0xbf, ...new TextEncoder().encode('waybill\nVĐ1\n')];
  const read = await readStatementFile(file(' statement.csv ', withBom));
  assert.ok(read.ok);
  assert.equal(read.ok && read.fileName, 'statement.csv');
  assert.equal(read.ok && read.content.charCodeAt(0), 0xfeff, 'the byte order mark is kept');
  assert.deepEqual(read.ok && [...new TextEncoder().encode(read.content)], withBom);
  assert.deepEqual(await readStatementFile(file('statement.csv', [0x61, 0xff, 0x62])), {
    ok: false,
    problem: 'not-utf8',
  });
  assert.deepEqual(await readStatementFile(file('statement.csv', [])), {
    ok: false,
    problem: 'empty',
  });
  assert.deepEqual(await readStatementFile(file('statement.xlsx', [0x61])), {
    ok: false,
    problem: 'not-csv',
  });
  assert.deepEqual(await readStatementFile(file('.csv', [0x61])), {
    ok: false,
    problem: 'not-csv',
  });
  assert.deepEqual(await readStatementFile(file('dir/a.csv', [0x61])), {
    ok: false,
    problem: 'not-csv',
  });
});

test('AC-IMP-04-21: an answer for an ended card, another sign-in or an older upload is dropped', async () => {
  const ok: UploadResult = { ok: false, kind: 'unknown', fields: [], correlationId: null };
  const later = () => {
    let resolve!: (r: UploadResult) => void;
    const promise = new Promise<UploadResult>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };
  let stored: string | null = 'tok';
  const pending = [later(), later()];
  let call = 0;
  const session = createUploadSession(
    'tok',
    () => pending[call++].promise,
    () => stored
  );
  const first = session.upload(BODY);
  const second = session.upload(BODY);
  pending[0].resolve(ok);
  pending[1].resolve(ok);
  assert.equal(await first, null, 'an older upload is superseded');
  assert.deepEqual(await second, ok);

  const switched = createUploadSession(
    'tok',
    async () => ok,
    () => stored
  );
  stored = 'other-tok';
  assert.equal(await switched.upload(BODY), null, 'another sign-in in this browser');
  stored = 'tok';
  const ended = createUploadSession(
    'tok',
    async () => ok,
    () => stored
  );
  const inFlight = ended.upload(BODY);
  ended.end();
  assert.equal(await inFlight, null, 'the card unmounted');
});
