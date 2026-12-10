import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createFrozenUploadCommand } from '@/features/imports/import-state';
import {
  beginFileRead,
  finishFileRead,
  getUploadSnapshot,
  resetUploadStore,
  submitUpload,
} from '@/features/imports/upload-store';

// FEAT-COM-04 Slice B1a (AC-COM-04-10c): the module upload store outlives the React tree and is
// keyed to the signed-in owner (token + merchant id) read from AuthContext's storage keys.
const storage = new Map<string, string>();
Object.assign(globalThis, {
  window: { addEventListener() {}, removeEventListener() {} },
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  },
});

function signIn(token: string, merchantId: string) {
  storage.set('shipde_session_ref', token);
  storage.set('shipde_merchant', JSON.stringify({ id: merchantId }));
}

const SUMMARY = {
  id: '11111111-1111-4111-8111-111111111111',
  merchant_id: '22222222-2222-4222-8222-222222222222',
  template_type: 'branches',
  file_name: 'a.csv',
  file_size: 1,
  file_hash: 'h',
  mime_type: 'text/csv',
  status: 'UPLOADED',
  revision: 1,
  total_rows: 0,
  valid_rows: 0,
  error_rows: 0,
  warning_rows: 0,
  created_at: '2026-12-02T09:30:00Z',
  updated_at: '2026-12-02T09:30:00Z',
};
const accepted = () =>
  new Response(
    JSON.stringify({
      success: true,
      data: { import: SUMMARY, mapping: [], preview_rows: [], revisions: [] },
      meta: { correlation_id: 'corr-202' },
    }),
    { status: 202 }
  );
const failure = (status: number) =>
  new Response(JSON.stringify({ error: { code: 'X' }, meta: { correlation_id: 'c' } }), { status });

/** Each fetch waits for the next queued answer; records the Authorization header. */
function queueFetch() {
  const sent: string[] = [];
  const answers: Array<(res: Response) => void> = [];
  globalThis.fetch = ((_url: unknown, init: RequestInit) => {
    sent.push(new Headers(init.headers).get('Authorization') ?? '');
    return new Promise<Response>((resolve) => answers.push(resolve));
  }) as typeof fetch;
  return { sent, answer: (res: Response) => answers.shift()!(res) };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Starts a file read; the returned function finishes it with that file's command. */
function startRead(key = 'key-a') {
  const ticket = beginFileRead();
  return () =>
    !!ticket &&
    finishFileRead(ticket, createFrozenUploadCommand('a.csv', 'YQ==', key, ticket.owner));
}

function chooseFile() {
  startRead()();
}

beforeEach(() => {
  storage.clear();
  resetUploadStore();
  signIn('token-a', 'merchant-a');
});

test('a retry after another session signed in is discarded, never sent', async () => {
  const { sent, answer } = queueFetch();
  chooseFile();
  const first = submitUpload();
  await tick();
  answer(failure(503));
  await first;
  assert.equal(getUploadSnapshot().command?.idempotencyKey, 'key-a');

  for (const [token, merchant] of [
    ['token-b', 'merchant-b'],
    ['token-a', 'merchant-b'],
  ]) {
    resetUploadStore();
    signIn('token-a', 'merchant-a');
    chooseFile();
    signIn(token, merchant);
    await submitUpload();
    const after = getUploadSnapshot();
    assert.equal(after.command, null, `${token}/${merchant}`);
    assert.equal(after.ownerChanged, true);
  }
  assert.deepEqual(sent, ['Bearer token-a']);
});

test('signed out: a command is never sent without its session', async () => {
  const { sent } = queueFetch();
  chooseFile();
  storage.delete('shipde_session_ref');
  await submitUpload();
  assert.equal(getUploadSnapshot().ownerChanged, true);
  storage.clear();
  chooseFile();
  await submitUpload();
  assert.equal(getUploadSnapshot().lock?.kind, 'session');
  assert.deepEqual(sent, []);
});

test('the pending request and its answer live in the store, not the form', async () => {
  const { sent, answer } = queueFetch();
  chooseFile();
  const pending = submitUpload();
  await tick();
  assert.equal(getUploadSnapshot().inFlight, true);
  await submitUpload(); // A remounted form submitting again is a no-op.
  assert.equal(beginFileRead(), null); // ...and so is choosing another file while pending.
  assert.equal(sent.length, 1);
  assert.equal(getUploadSnapshot().command?.idempotencyKey, 'key-a');
  answer(accepted());
  await pending;
  const done = getUploadSnapshot();
  assert.equal(done.inFlight, false);
  assert.equal(done.command, null);
  assert.equal(done.outcome?.result.file_name, 'a.csv');
});

test('a late answer for a previous owner is dropped', async () => {
  const { answer } = queueFetch();
  chooseFile();
  const pending = submitUpload();
  await tick();
  signIn('token-b', 'merchant-b');
  assert.equal(getUploadSnapshot().inFlight, false);
  answer(accepted());
  await pending;
  assert.equal(getUploadSnapshot().outcome, null);
});

test('the 403 lock stays for its owner and is gone for the next owner', async () => {
  const { answer } = queueFetch();
  chooseFile();
  const pending = submitUpload();
  await tick();
  answer(failure(403));
  await pending;
  assert.equal(getUploadSnapshot().lock?.kind, 'forbidden');
  assert.equal(beginFileRead(), null);
  await submitUpload();
  assert.equal(getUploadSnapshot().lock?.kind, 'forbidden');
  assert.equal(getUploadSnapshot().command?.idempotencyKey, 'key-a');

  signIn('token-b', 'merchant-b');
  assert.equal(getUploadSnapshot().lock, null);
  assert.equal(getUploadSnapshot().command, null);
});

test("a late read from a previous owner never clears the current owner's retry", async () => {
  const { sent, answer } = queueFetch();
  const finishA = startRead('key-old'); // A's read is still pending when B signs in.
  signIn('token-b', 'merchant-b');
  assert.equal(getUploadSnapshot().ownerChanged, true);
  chooseFile();
  const first = submitUpload();
  await tick();
  answer(failure(503));
  await first;
  assert.equal(finishA(), false); // A's bytes are dropped...
  const after = getUploadSnapshot();
  assert.equal(after.command?.idempotencyKey, 'key-a'); // ...and B keeps its retry.
  assert.equal(after.error?.status, 503);
  assert.equal(after.ownerChanged, false);
  assert.deepEqual(sent, ['Bearer token-b']);
});

test('only the latest read of the same owner lands', () => {
  const finishOld = startRead('key-old');
  const finishNew = startRead('key-new');
  assert.equal(finishNew(), true);
  assert.equal(finishOld(), false);
  assert.equal(getUploadSnapshot().command?.idempotencyKey, 'key-new');
  assert.equal(getUploadSnapshot().reading, false);
});

test('FEAT-ADM-06: a CAPABILITY_DISABLED 403 locks as capability_off, not forbidden', async () => {
  const { answer } = queueFetch();
  chooseFile();
  const pending = submitUpload();
  await tick();
  answer(
    new Response(
      JSON.stringify({
        error: { code: 'CAPABILITY_DISABLED', capability: 'BULK_IMPORT' },
        meta: { correlation_id: 'corr-cap' },
      }),
      { status: 403 }
    )
  );
  await pending;
  const lock = getUploadSnapshot().lock;
  assert.equal(lock?.kind, 'capability_off');
  assert.equal(lock?.capability, 'BULK_IMPORT');
  assert.equal(lock?.correlationId, 'corr-cap');
  await submitUpload();
  assert.equal(getUploadSnapshot().lock?.kind, 'capability_off');
});
