import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SettlementBatch } from '@shipde/contracts';
import { RecordNotice, RowRecordButtons } from '@/features/settlement-batches/BatchRecorder';
import type { BatchCommand } from '@/features/settlement-batches/batch-write-api';
import { RecordForm } from '@/features/settlement-batches/RecordForms';
import { UNKNOWN_TEXT } from '@/features/settlement-batches/record-labels';
import { PERIOD_ID, batch } from './settlement-batches-fixtures';

// FEAT-BAT-02 Slice B: the record buttons, forms and notices on SCR-BATCH-01.
const html = (node: React.ReactElement) => renderToStaticMarkup(node);
const noop = () => {};
const asBatch = (v: Record<string, unknown>) => v as unknown as SettlementBatch;
const command: BatchCommand = {
  kind: 'bank',
  periodId: PERIOD_ID,
  batchId: 'b',
  body: { received_amount_vnd: 1, reason: 'Kiểm tra', expected_version: 1 },
};

test('AC-BAT-02-08: the register form asks for the reference, amount and optional count', () => {
  const form = (locked: boolean) =>
    html(
      <RecordForm
        target={{ kind: 'register', periodId: PERIOD_ID }}
        locked={locked}
        unknown={false}
        onSubmit={noop}
        onResend={noop}
        onCancel={noop}
      />
    );
  const idle = form(false);
  assert.match(idle, /data-testid="record-form-register"/);
  for (const name of [
    'external_batch_ref',
    'carrier_reported_amount_vnd',
    'carrier_reported_waybill_count',
  ])
    assert.match(idle, new RegExp(`name="${name}"`));
  assert.match(idle, /<button type="submit" class="btn-primary">Ghi nhận</);
  const sending = form(true);
  assert.match(sending, /readOnly=""|readonly=""/);
  assert.match(sending, /type="submit" class="btn-primary" disabled=""/);
});

test('AC-BAT-02-09: a row offers the transfer only before the carrier reports; bank always', () => {
  const notReported = html(
    <RowRecordButtons
      batch={asBatch(batch({ carrier_transfer_status: 'NOT_REPORTED', carrier_reported_on: null }))}
      busy={false}
      onOpen={noop}
    />
  );
  assert.match(notReported, /<button[^>]*aria-label="Ghi nhận hãng chuyển cho lô GHN-LOT-7"/);
  assert.match(notReported, /<button[^>]*aria-label="Ghi số nhập tay cho lô GHN-LOT-7"/);
  const reported = html(<RowRecordButtons batch={asBatch(batch())} busy={true} onOpen={noop} />);
  assert.doesNotMatch(reported, /Ghi nhận hãng chuyển/);
  assert.match(reported, /disabled=""/);
  const transfer = html(
    <RecordForm
      target={{ kind: 'transfer', periodId: PERIOD_ID, batch: asBatch(batch()) }}
      locked={false}
      unknown={false}
      onSubmit={noop}
      onResend={noop}
      onCancel={noop}
    />
  );
  assert.match(transfer, /type="date"[^>]*name="reported_on"/);
  assert.doesNotMatch(transfer, /received_amount_vnd/);
  const bankForm = html(
    <RecordForm
      target={{ kind: 'bank', periodId: PERIOD_ID, batch: asBatch(batch()) }}
      locked={false}
      unknown={false}
      onSubmit={noop}
      onResend={noop}
      onCancel={noop}
    />
  );
  assert.match(bankForm, /Số nhập tay, chưa đối chiếu/);
  assert.match(bankForm, /name="reason"/);
});

test('AC-BAT-02-10: failures show fixed text and the lookup code; idle shows nothing', () => {
  assert.equal(html(<RecordNotice view={{ phase: 'idle' }} />), '');
  const failed = html(
    <RecordNotice
      view={{
        phase: 'failed',
        kind: 'transfer',
        text: 'Kỳ này đã chốt',
        fieldText: 'Ngày hãng báo chuyển',
        correlationId: 'corr-7',
        periodClosed: true,
      }}
    />
  );
  assert.match(failed, /role="alert"/);
  assert.doesNotMatch(failed, /tabindex=/i);
  assert.match(failed, /Kỳ này đã chốt/);
  assert.match(failed, /<details[^>]*><summary[^>]*>Chi tiết kỹ thuật<\/summary>.*corr-7/);
  const done = html(
    <RecordNotice view={{ phase: 'done', kind: 'bank', correlationId: 'corr-8' }} />
  );
  assert.match(done, /role="status"/);
  assert.match(done, /tabindex="-1"/i);
  assert.match(done, /Tổng đã phân bổ không đổi/);
});

test('AC-BAT-02-11: an unknown outcome locks the form and offers an unchanged resend', () => {
  const unknown = html(
    <RecordForm
      target={{ kind: 'bank', periodId: PERIOD_ID, batch: asBatch(batch()) }}
      locked={true}
      unknown={true}
      onSubmit={noop}
      onResend={noop}
      onCancel={noop}
    />
  );
  assert.match(unknown, /Gửi lại/);
  assert.doesNotMatch(unknown, /type="submit"/);
  assert.match(unknown, /readOnly=""|readonly=""/);
  // Cancel stays available so the user can drop the command and reload.
  assert.match(unknown, /<button type="button" class="btn-secondary">Huỷ</);
  const notice = html(<RecordNotice view={{ phase: 'unknown', command, correlationId: null }} />);
  assert.ok(notice.includes(UNKNOWN_TEXT));
  assert.doesNotMatch(notice, /tabindex=/i);
});
