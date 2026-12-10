import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ExportJobItem } from '@shipde/contracts';
import {
  downloadProblem,
  exportFileName,
  jobOutcome,
  requestProblem,
  userExportBody,
  warehouseExportBody,
} from '@/features/exports/export-state';
import { UserExportDialog, WarehouseExportDialog } from '@/features/exports';

const baseJob = (overrides: Partial<ExportJobItem> = {}): ExportJobItem => ({
  id: '9c4d1b2a-3e8f-4a51-8b7c-1e2f3a4b5c6d',
  merchant_id: 'm-1',
  user_id: 'u-1',
  resource: 'users',
  format: 'csv',
  status: 'completed',
  total_rows: 2,
  processed_rows: 2,
  succeeded_rows: 2,
  failed_rows: 0,
  file_name: 'shipde_users_9c4d1b2a.csv',
  rule_version: 'export-rules-v1',
  row_results: [
    { row_index: 1, entity_id: 'u-1', status: 'succeeded' },
    { row_index: 2, entity_id: 'u-2', status: 'succeeded' },
  ],
  created_at: '2026-12-06T08:00:00.000Z',
  completed_at: '2026-12-06T08:00:01.000Z',
  ...overrides,
});

describe('FEAT-COM-05 Slice B2a export-state & warehouse preservation', () => {
  test('userExportBody omits unset filters and sends canonical role, lowercase status and clamp', () => {
    assert.deepEqual(userExportBody({ role: '', status: '', clamp: false }), {
      resource: 'users',
      format: 'csv',
      sync: true,
    });
    assert.deepEqual(userExportBody({ role: 'OPS_CSKH', status: 'suspended', clamp: true }), {
      resource: 'users',
      format: 'csv',
      sync: true,
      filters: { role: 'OPS_CSKH', status: 'suspended', clamp: true },
    });
  });

  test('warehouseExportBody preserves warehouse CSV request shape', () => {
    assert.deepEqual(warehouseExportBody({ status: '', clamp: false }), {
      resource: 'warehouses',
      format: 'csv',
      sync: true,
    });
    assert.deepEqual(warehouseExportBody({ status: 'inactive', clamp: true }), {
      resource: 'warehouses',
      format: 'csv',
      sync: true,
      filters: { status: 'inactive', clamp: true },
    });
  });

  test('jobOutcome classifies pending, failed, empty, success and partial (failed or truncated)', () => {
    assert.deepEqual(jobOutcome(baseJob({ status: 'processing', succeeded_rows: 0 })), {
      kind: 'pending',
    });
    assert.deepEqual(
      jobOutcome(
        baseJob({ status: 'failed', succeeded_rows: 0, error_code: 'PROCESSING_TIMEOUT' })
      ),
      { kind: 'failed', code: 'PROCESSING_TIMEOUT' }
    );
    assert.equal(
      jobOutcome(baseJob({ succeeded_rows: 0, failed_rows: 0, row_results: [] })).kind,
      'empty'
    );
    assert.equal(jobOutcome(baseJob()).kind, 'success');
    assert.equal(
      jobOutcome(
        baseJob({
          metadata: {
            export_id: '9c4d1b2a-3e8f-4a51-8b7c-1e2f3a4b5c6d',
            generated_at: '2026-12-06T08:00:01.000Z',
            merchant_id: 'm-1',
            requested_by: 'u-1',
            user_role: 'OWNER',
            resource: 'users',
            format: 'csv',
            filters: { clamp: true },
            rule_version: 'export-rules-v1',
            total_rows: 2,
            succeeded_rows: 2,
            failed_rows: 0,
            checksum_sha256: 'abc',
            truncation_note: 'clamped',
          },
        })
      ).kind,
      'partial'
    );
  });

  test('requestProblem and downloadProblem map users and warehouses copy independently', () => {
    const userForbidden = requestProblem({ status: 403, code: 'FORBIDDEN', fields: [] }, 'users');
    assert.equal(userForbidden.kind, 'forbidden');
    assert.ok(userForbidden.message.includes('iam:manage_users'));

    const whForbidden = requestProblem({ status: 403, code: 'FORBIDDEN', fields: [] });
    assert.equal(whForbidden.kind, 'forbidden');
    assert.ok(whForbidden.message.includes('iam:shop_config'));

    const roleInvalid = requestProblem(
      {
        status: 400,
        code: 'VALIDATION_ERROR',
        fields: [{ field: 'filters.role', code: 'INVALID_VALUE' }],
      },
      'users'
    );
    assert.equal(roleInvalid.kind, 'validation');
    assert.equal(roleInvalid.roleInvalid, true);

    const whScope = downloadProblem({ status: 403, code: 'SCOPE_FORBIDDEN', fields: [] });
    assert.equal(whScope.forbidden, false);
    assert.ok(whScope.message.includes('Phạm vi kho'));

    const userDl403 = downloadProblem({ status: 403, code: 'FORBIDDEN', fields: [] }, 'users');
    assert.equal(userDl403.forbidden, true);
    assert.ok(userDl403.message.includes('iam:manage_users'));
  });

  test('exportFileName validates plain csv names and falls back per resource', () => {
    assert.equal(exportFileName(baseJob({ file_name: '../evil.csv' })), 'shipde_users.csv');
    assert.equal(
      exportFileName(baseJob({ resource: 'warehouses', file_name: '../evil.csv' })),
      'shipde_warehouses.csv'
    );
    assert.equal(
      exportFileName(baseJob({ file_name: 'shipde_users_9c4d1b2a.csv' })),
      'shipde_users_9c4d1b2a.csv'
    );
  });

  test('UserExportDialog and WarehouseExportDialog render expected Vietnamese labels and controls', () => {
    // The shared Sheet is a Radix dialog portalled on the client (FEAT-COM-13), so a server
    // render emits nothing; the labels are checked in the component source, and the dialogs'
    // rendered labels, focus and Axe in e2e/user-export and e2e/warehouse-export.
    assert.equal(
      renderToStaticMarkup(React.createElement(UserExportDialog, { onClose: () => undefined })),
      ''
    );
    const source = (name: string) =>
      readFileSync(fileURLToPath(new URL(`../features/exports/${name}`, import.meta.url)), 'utf8');
    const user = source('UserExportDialog.tsx');
    assert.ok(user.includes('data-testid="user-export-dialog"'));
    assert.ok(user.includes('Vai trò người dùng'));
    assert.ok(user.includes('Trạng thái tài khoản'));
    assert.ok(user.includes('pii:unmask'));
    const warehouse = source('WarehouseExportDialog.tsx');
    assert.ok(warehouse.includes('data-testid="warehouse-export-dialog"'));
    assert.ok(warehouse.includes('Trạng thái kho'));
  });
});
