import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANSWERS, ROWS, job, resolved } from '../../e2e/shipment-bulk-create-fixtures';
import { decodeJob, type BulkRow } from '@/features/shipment-bulk-create/bulk-api';
import {
  dropOtherBulkSessions,
  readBatch,
  readSelection,
  writeBatch,
  writeSelection,
} from '@/features/shipment-bulk-create/bulk-store';
import { batchAction, reasonOf, rowView } from '@/features/shipment-bulk-create/row-outcome';

// FEAT-SHP-03 Slice B (AC-SHP-03-06, D15, D17, D19): the selection and the frozen batch stay in
// this session only, every row reads as its outcome and next action, and the batch offers only a
// resend of itself until every row is confirmed.
class MemoryStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key = (i: number) => [...this.map.keys()][i] ?? null;
  getItem = (k: string) => this.map.get(k) ?? null;
  setItem = (k: string, v: string) => void this.map.set(k, v);
  removeItem = (k: string) => void this.map.delete(k);
}
const memory = new MemoryStorage();
Object.assign(globalThis, { sessionStorage: memory });

test('the selection and the batch survive a reload in this session only; malformed is dropped', () => {
  const selected = ROWS.map(({ draft_id, version }) => ({ draft_id, version }));
  assert.equal(writeSelection('tok-1', selected), true);
  const batch = { key: 'shp03b-0123456789abcdef0123456789abcdef', rows: ROWS, jobId: null };
  assert.equal(writeBatch('tok-1', batch), true);
  assert.deepEqual(readSelection('tok-1'), selected);
  assert.deepEqual(readBatch('tok-1'), batch);
  assert.deepEqual(readSelection('tok-2'), []);
  assert.equal(readBatch('tok-2'), null);
  // A draft listed twice is not a batch this screen could have frozen.
  writeBatch('tok-2', { ...batch, rows: [ROWS[0], ROWS[0]] });
  assert.equal(readBatch('tok-2'), null);
  assert.equal(memory.length, 2);
  dropOtherBulkSessions('tok-2');
  assert.equal(memory.length, 0);
});

test('every row reads as its outcome and next action, never the server message', () => {
  const view = (i: number) => rowView(ANSWERS[i] as unknown as BulkRow);
  assert.match(view(0).text, /GHN123ABC/);
  assert.equal(view(0).next, null);
  assert.match(view(1).text, /chưa gửi gì.*phiên bản 4/);
  assert.match(view(1).next ?? '', /chọn lại/);
  assert.equal(view(2).tone, 'risk');
  assert.match(view(2).next ?? '', /Gửi lại đúng lô này/);
  for (let i = 0; i < 3; i++) assert.doesNotMatch(view(i).text, /backend diagnostic secret/);
  assert.equal(rowView(undefined).text, 'Đang chờ');
  const unusable = {
    ...(ANSWERS[1].error as object),
    code: 'VALIDATION_ERROR',
    fields: [{ field: 'carrier_account_id', code: 'ACCOUNT_NOT_USABLE' }],
  };
  assert.match(reasonOf(unusable as never), /tài khoản hãng/);
  // A refusal after the row was already sent is not "nothing sent".
  const replayed = { ...ANSWERS[1], outcome: 'NOT_CONFIRMED' } as unknown as BulkRow;
  assert.match(rowView(replayed).text, /phiên bản mới hơn.*có thể đã tạo/);
  assert.doesNotMatch(rowView(replayed).text, /chưa gửi gì/);
});

test('the batch offers polling, a resend of itself, or a new batch only when all rows are confirmed', () => {
  const decoded = (stub: { json: unknown }) => decodeJob(stub.json, ROWS, null);
  assert.equal(batchAction(null, false), 'none');
  assert.equal(batchAction(null, true), 'resend');
  assert.equal(batchAction(decoded(job(1, 'RUNNING')), true), 'poll');
  assert.equal(batchAction(decoded(job(1, 'STALLED')), true), 'resend');
  assert.equal(batchAction(decoded(job(3, 'COMPLETED')), true), 'resend');
  assert.equal(batchAction(decoded(resolved()), true), 'finish');
});
