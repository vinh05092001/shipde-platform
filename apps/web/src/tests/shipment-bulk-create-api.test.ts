import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { contractErrors } from '../../e2e/openapi-response';
import { DRAFT_B, JOB, ROWS, job, resolved } from '../../e2e/shipment-bulk-create-fixtures';
import { failure } from '../../e2e/shipment-draft-fixtures';
import {
  BulkError,
  decodeJob,
  failureOf,
  newBulkKey,
  readJob,
  startJob,
} from '@/features/shipment-bulk-create/bulk-api';

// FEAT-SHP-03 Slice B (AC-SHP-03-06, D17, D18, D20): only the job of this batch is an answer, and
// every request carries exactly the frozen key and rows.
type Data = Record<string, unknown> & { rows: Record<string, unknown>[] };
const data = (stub: { json: unknown }) => (stub.json as { data: Data }).data;
const edit = (stub: { json: unknown }, change: (d: Data) => void) => {
  const copy = structuredClone(stub);
  change(data(copy));
  return copy.json;
};

test('the browser stubs are answers the OpenAPI contract allows', () => {
  for (const [n, s] of [
    [0, 'RUNNING'],
    [2, 'RUNNING'],
    [2, 'STALLED'],
    [3, 'COMPLETED'],
  ] as const) {
    assert.deepEqual(contractErrors('startShipmentBulkCreateJob', 202, job(n, s).json), [], s);
    assert.deepEqual(contractErrors('getShipmentBulkCreateJob', 200, job(n, s).json), [], s);
  }
  assert.deepEqual(contractErrors('getShipmentBulkCreateJob', 200, resolved().json), []);
  // Not vacuous: an undeclared outcome is reported.
  const bad = edit(job(1, 'RUNNING'), (d) => {
    d.rows[0].outcome = 'DONE';
  });
  assert.notDeepEqual(contractErrors('getShipmentBulkCreateJob', 200, bad), []);
});

test('a job answer is used only when it is exactly this batch, consistently', () => {
  assert.equal(decodeJob(job(3, 'COMPLETED').json, ROWS, null)?.rows.length, 3);
  assert.equal(decodeJob(job(0, 'RUNNING').json, ROWS, JOB)?.next_action, 'POLL');
  assert.equal(decodeJob(resolved().json, ROWS, JOB)?.next_action, null);
  const wrong: [string, unknown][] = [
    ['another job', job(1, 'RUNNING', 200, { job_id: DRAFT_B }).json],
    ['other total', job(1, 'RUNNING', 200, { progress: { processed: 1, total: 4 } }).json],
    ['next action', job(1, 'RUNNING', 200, { next_action: null }).json],
    ['done early', job(2, 'COMPLETED').json],
    ['extra key', job(1, 'RUNNING', 200, { extra: 1 }).json],
    ['summary', edit(job(2, 'RUNNING'), (d) => Object.assign(d.summary as object, { created: 2 }))],
    ['row draft', edit(job(1, 'RUNNING'), (d) => Object.assign(d.rows[0], { draft_id: DRAFT_B }))],
    ['row order', edit(job(2, 'RUNNING'), (d) => d.rows.reverse())],
    [
      'command of another version',
      edit(job(1, 'RUNNING'), (d) =>
        Object.assign(d.rows[0].command as object, { draft_version: 9 })
      ),
    ],
    [
      'refusal with a command',
      edit(job(2, 'RUNNING'), (d) => Object.assign(d.rows[1], { command: {} })),
    ],
  ];
  for (const [name, body] of wrong) assert.equal(decodeJob(body, ROWS, JOB), null, name);
  // Rows sent in another order are another batch.
  assert.equal(decodeJob(job(1, 'RUNNING').json, [...ROWS].reverse(), null), null);
});

test('each refusal status maps to its kind; anything unlisted is unknown', () => {
  const kind = (status: number) => failureOf(status, null).kind;
  assert.deepEqual(
    [400, 401, 403, 404, 409, 413, 500, 503, 422].map(kind),
    ['rejected', 'unauthenticated', 'forbidden', 'not_found', 'key_conflict', 'rejected'].concat([
      'unknown',
      'unknown',
      'unknown',
    ])
  );
});

type Call = { url: string; init: RequestInit };
function stubFetch(answers: (Response | Error)[]): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = answers.shift();
    if (!next || next instanceof Error) throw next ?? new Error('no answer');
    return next;
  }) as typeof fetch;
  return calls;
}
const reply = (stub: { status: number; json: unknown }) =>
  new Response(JSON.stringify(stub.json), { status: stub.status });

test('a start sends the frozen key and rows unchanged; a lost answer and a 5xx are unknown', async () => {
  const frozen = { key: newBulkKey(), rows: ROWS, jobId: null };
  assert.match(frozen.key, /^shp03b-[0-9a-f]{32}$/);
  const calls = stubFetch([
    reply(job(0, 'RUNNING', 202)),
    new Error('reset'),
    reply(failure(503, 'SERVICE_UNAVAILABLE')),
    reply(job(0, 'RUNNING', 200)),
  ]);
  const signal = new AbortController().signal;
  const seen: number[] = [];
  const started = await startJob('tok', frozen, signal, (s) => seen.push(s));
  assert.equal(started.job_id, JOB);
  for (let i = 0; i < 3; i++) {
    const caught = await startJob('tok', frozen, signal, () => {}).catch((e) => e);
    assert.ok(caught instanceof BulkError);
    assert.equal(caught.kind, 'unknown');
  }
  assert.deepEqual(seen, [202]);
  for (const c of calls) {
    assert.equal(c.url, 'http://localhost:3001/api/v1/shipment-drafts/bulk-create-jobs');
    assert.equal((c.init.headers as Record<string, string>)['Idempotency-Key'], frozen.key);
    assert.deepEqual(JSON.parse(c.init.body as string), { rows: ROWS });
  }
});

test('a read asks for the frozen job id and refuses an answer about another job', async () => {
  const calls = stubFetch([reply(job(1, 'RUNNING')), reply(failure(404, 'RESOURCE_NOT_FOUND'))]);
  const frozen = { key: newBulkKey(), rows: ROWS, jobId: JOB };
  const signal = new AbortController().signal;
  assert.equal((await readJob('tok', frozen, signal, () => {})).progress.processed, 1);
  const caught = await readJob('tok', frozen, signal, () => {}).catch((e) => e);
  assert.equal(caught.kind, 'not_found');
  assert.equal(calls[0].url.endsWith(`/bulk-create-jobs/${JOB}`), true);
  assert.equal(calls[0].init.method, 'GET');
});
