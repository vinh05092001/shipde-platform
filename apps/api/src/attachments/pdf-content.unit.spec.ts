import assert from 'node:assert/strict';
import { test } from 'node:test';
import { receiptPdf } from './pdf-content.fixture';
import { validateUploadAttachmentDto } from './attachments.dto';
import { inspectPdf } from './pdf-content';

test('A2d supports passive return PDFs with plain or compressed page content', async () => {
  for (const bytes of [receiptPdf(), receiptPdf('\r', true), receiptPdf('\r\n', true)]) {
    const original = Buffer.from(bytes);
    assert.equal(await inspectPdf(bytes), undefined);
    assert.deepEqual(bytes, original);
  }
});

test('A2d can identify a return PDF while preserving type restrictions for other parents', () => {
  const body = {
    entity_id: 'aaaaaaaa-0000-4000-8000-000000000001',
    file_name: 'receipt.pdf',
    mime_type: 'application/pdf',
    content_base64: receiptPdf().toString('base64'),
  };
  assert.equal(validateUploadAttachmentDto({ ...body, entity_type: 'RETURN' }, 4096).valid, true);
  assert.equal(validateUploadAttachmentDto({ ...body, entity_type: 'CLAIM' }, 4096).valid, false);
});

test('A2d declines incomplete documents and non-PDF bytes', async () => {
  assert.equal(await inspectPdf(receiptPdf().subarray(0, -30)), 'PDF_UNINSPECTABLE');
  assert.equal(await inspectPdf(Buffer.from('plain text')), 'PDF_UNINSPECTABLE');
});

test('A2d handles a long metadata comment before the first physical object', async () => {
  assert.equal(await inspectPdf(receiptPdf('\n', false, 'receipt '.repeat(125_000))), undefined);
});
