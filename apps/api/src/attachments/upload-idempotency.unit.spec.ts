import assert from 'node:assert/strict';
import { test } from 'node:test';
import { body, fixture } from './upload.unit-support';

test('BR-IDEM-02 replay returns the original attachment and performs one upload', async (t) => {
  const f = fixture();
  const put = t.mock.method(f.storage, 'putObject');
  const first = await f.upload(body, 'return-evidence-key');
  const replay = await f.upload({ ...body }, 'return-evidence-key');
  assert.deepEqual(replay, first);
  assert.equal(put.mock.callCount(), 1);
  assert.deepEqual(f.counts(), [1, 1, 1, 1]);
});
test('BR-IDEM-02 conflict rejects a different request without side effects', async () => {
  const f = fixture();
  await f.upload(body, 'return-evidence-key');
  await assert.rejects(
    f.upload({ ...body, file_name: 'second.png' }, 'return-evidence-key'),
    (err: any) => err.code === 'IDEMPOTENCY_CONFLICT' && err.getStatus() === 409
  );
  assert.deepEqual(f.counts(), [1, 1, 1, 1]);
});
test('BR-IDEM-02 a failed key replays as final and asks for a new key', async (t) => {
  const f = fixture();
  const put = t.mock.method(f.storage, 'putObject', async () => {
    throw Error('storage timeout');
  });
  await assert.rejects(f.upload(body, 'failed-key'), (err: any) => err.retryable === true);
  await assert.rejects(
    f.upload(body, 'failed-key'),
    (err: any) =>
      err.code === 'STORAGE_UNAVAILABLE' &&
      err.getStatus() === 503 &&
      err.retryable === false &&
      /Idempotency-Key/.test(err.next_action)
  );
  assert.equal(put.mock.callCount(), 1);
});
