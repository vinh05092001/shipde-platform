import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeFileIngestion,
  fileIngestFailureOf,
  validateRawImportId,
} from '../features/order-ingestion/ingestion-file-api';

const BATCH_ID = '00000000-0000-4000-8000-0000000000b1';
const RAW_ID = '00000000-0000-4000-8000-0000000000f1';
const ORDER_1 = '00000000-0000-4000-8000-0000000000c1';

describe('validateRawImportId (FEAT-SRC-02 Slice B5)', () => {
  it('accepts valid UUID and rejects empty or non-UUID values', () => {
    assert.equal(validateRawImportId(RAW_ID), null);
    assert.equal(validateRawImportId(''), 'Vui lòng nhập mã tệp nguồn. Chưa gửi gì.');
    assert.equal(
      validateRawImportId('not-a-uuid'),
      'Mã tệp nguồn không đúng định dạng. Chưa gửi gì.'
    );
  });
});

describe('decodeFileIngestion (FEAT-SRC-02 Slice B5)', () => {
  it('decodes valid file ingestion envelope with raw_import_id and source_row', () => {
    const decoded = decodeFileIngestion(
      {
        data: {
          batch_id: BATCH_ID,
          source_system: 'PANCAKE',
          raw_import_id: RAW_ID,
          created: 1,
          replayed: 0,
          rejected: 1,
          rows: [
            {
              row_no: 1,
              source_row: 2,
              external_order_id: 'PK-1',
              outcome: 'CREATED',
              order_id: ORDER_1,
              error: null,
            },
            {
              row_no: 2,
              source_row: 3,
              external_order_id: 'PK-2',
              outcome: 'REJECTED',
              order_id: null,
              error: {
                code: 'SOURCE_ROW_CONFLICT',
                status: 409,
                message: 'server text ignored',
                fields: [{ field: 'orders[1].source_row', code: 'CONFLICT' }],
              },
            },
          ],
        },
        meta: { correlation_id: 'corr-file-200' },
      },
      'PANCAKE',
      RAW_ID,
      2
    );
    assert.ok(decoded);
    assert.equal(decoded.result.raw_import_id, RAW_ID);
    assert.equal(decoded.result.rows[0].source_row, 2);
    assert.equal(decoded.result.rows[1].error?.code, 'SOURCE_ROW_CONFLICT');
    assert.equal(decoded.correlationId, 'corr-file-200');
  });

  it('rejects mismatched raw_import_id or invalid source_row on created row', () => {
    assert.equal(
      decodeFileIngestion(
        {
          data: {
            batch_id: BATCH_ID,
            source_system: 'PANCAKE',
            raw_import_id: '00000000-0000-4000-8000-0000000000f9',
            created: 1,
            replayed: 0,
            rejected: 0,
            rows: [
              {
                row_no: 1,
                source_row: 1,
                external_order_id: 'PK-1',
                outcome: 'CREATED',
                order_id: ORDER_1,
                error: null,
              },
            ],
          },
          meta: { correlation_id: 'corr-1' },
        },
        'PANCAKE',
        RAW_ID,
        1
      ),
      null
    );
    assert.equal(
      decodeFileIngestion(
        {
          data: {
            batch_id: BATCH_ID,
            source_system: 'PANCAKE',
            raw_import_id: RAW_ID,
            created: 1,
            replayed: 0,
            rejected: 0,
            rows: [
              {
                row_no: 1,
                source_row: null,
                external_order_id: 'PK-1',
                outcome: 'CREATED',
                order_id: ORDER_1,
                error: null,
              },
            ],
          },
          meta: { correlation_id: 'corr-1' },
        },
        'PANCAKE',
        RAW_ID,
        1
      ),
      null
    );
  });
});

describe('fileIngestFailureOf (FEAT-SRC-02 Slice B5)', () => {
  it('maps 404 RAW_IMPORT_NOT_FOUND and other statuses to closed failure kinds', () => {
    assert.equal(
      fileIngestFailureOf(404, { error: { code: 'RAW_IMPORT_NOT_FOUND' } }),
      'raw_import_not_found'
    );
    assert.equal(fileIngestFailureOf(404, { error: { code: 'OTHER' } }), 'unavailable');
    assert.equal(fileIngestFailureOf(401, null), 'expired');
    assert.equal(fileIngestFailureOf(403, null), 'forbidden');
    assert.equal(
      fileIngestFailureOf(409, { error: { code: 'INGESTION_CONFLICT' } }),
      'ingestion_conflict'
    );
  });
});
