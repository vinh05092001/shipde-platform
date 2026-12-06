import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateUploadAttachmentDto } from './attachments.dto';
import { statementWorkbook } from './statement-xlsx.fixture';
import { isStatementXlsx } from './statement-xlsx';

const body = {
  file_name: 'bang-ke.xlsx',
  mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  content_base64: statementWorkbook.toString('base64'),
  entity_type: 'STATEMENT',
  entity_id: '11111111-1111-4111-8111-111111111111',
};

test('AC-COM-06-42 recognizes an XLSX workbook for statement evidence', () => {
  const result = validateUploadAttachmentDto({ ...body }, 10 * 1024 * 1024);
  assert.equal(result.valid, true);
  assert.deepEqual(result.buffer, statementWorkbook);
});

test('AC-COM-06-42 rejects XLSX evidence for a different parent or extension', () => {
  assert.equal(validateUploadAttachmentDto({ ...body, entity_type: 'CLAIM' }, 10_000).valid, false);
  assert.equal(
    validateUploadAttachmentDto({ ...body, file_name: 'bang-ke.csv' }, 10_000).valid,
    false
  );
});

test('AC-COM-06-42 inspects a workbook without altering its valid bytes', async () => {
  const original = Buffer.from(statementWorkbook);
  assert.equal(await isStatementXlsx(statementWorkbook), true);
  assert.deepEqual(statementWorkbook, original);
  assert.equal(await isStatementXlsx(statementWorkbook.subarray(0, -30)), false);
  assert.equal(await isStatementXlsx(Buffer.from('example text')), false);
});
