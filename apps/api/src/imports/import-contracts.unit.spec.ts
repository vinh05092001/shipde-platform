import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ImportDetailResponse, ImportSummary, UploadImportInput } from '@shipde/contracts';

// Type-level consumer check: `tsc` fails when the public types drift from the API shape.
test('COM-04-01: public import types accept mime_type and expose mapping and revisions', () => {
  const input: UploadImportInput = {
    template_type: 'branches',
    content: 'a',
    mime_type: 'text/csv',
  };
  const read = (detail: ImportDetailResponse['data']) => {
    const mapping: unknown[] = detail.mapping;
    const revisions: ImportSummary[] = detail.revisions;
    return mapping.length + revisions.length;
  };
  assert.equal(input.mime_type, 'text/csv');
  assert.equal(typeof read, 'function');
});
