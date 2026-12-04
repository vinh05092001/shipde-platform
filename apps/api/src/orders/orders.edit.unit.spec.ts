import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { editAudit, editedOrder } from './order-edit-audit';
import { editOrderInput, editRefusal } from './order-edit-input';
import { OrderErrorFilter } from './order-error.filter';
import { orderFields } from './orders.create.service';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';

const body = () => ({
  version: 3,
  source_order_code: 'MAN-0001',
  warehouse_id: W1,
  recipient: { name: 'Nguyễn Văn A', phone: '0901234567' },
  address: { line1: '12 Lê Lợi', province: 'Hồ Chí Minh', district: 'Quận 1', ward: 'Bến Nghé' },
  items: [{ name: 'Áo thun', quantity: 2 }],
  parcels: [
    { weight_gram: 500, length_cm: 30, width_cm: 20, height_cm: 10, declared_value_vnd: 1 },
  ],
  expected_cod_vnd: 300000,
  fee_payer: 'RECIPIENT',
  prohibited_goods_acknowledged: true,
});

function rejected(raw: unknown): string[] {
  try {
    editOrderInput(raw);
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.code, 'VALIDATION_ERROR');
    return (error.fields ?? []).map((f) => `${f.field}:${f.code}`).sort();
  }
  return assert.fail('expected VALIDATION_ERROR');
}

/** Runs `error` through the /orders filter and returns the status and the `error` body sent. */
function filtered(error: unknown) {
  const sent: { status?: number; body?: { error: Record<string, unknown> } } = {};
  const res = {
    setHeader: () => res,
    status: (status: number) => {
      sent.status = status;
      return res;
    },
    end: (text: string) => {
      sent.body = JSON.parse(text);
    },
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => ({ correlationId: 'c1' }), getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new OrderErrorFilter().catch(error, host);
  return { status: sent.status, error: sent.body?.error };
}

describe('FEAT-SRC-01 A3 order edit', () => {
  it('AC-SRC-01-09: the edit body needs a version, reported with every other field error', () => {
    const parsed = editOrderInput(body());
    assert.equal(parsed.version, 3);
    assert.equal(parsed.acknowledged, true);
    assert.equal(parsed.input.source_order_code, 'MAN-0001');
    const { version: _v, prohibited_goods_acknowledged: _a, ...bare } = body();
    assert.deepEqual(rejected({ ...bare, expected_cod_vnd: 1.5 }), [
      'expected_cod_vnd:INVALID',
      'prohibited_goods_acknowledged:PROHIBITED_GOODS_ACK_REQUIRED',
      'version:REQUIRED',
    ]);
    assert.deepEqual(rejected({ ...body(), version: 0 }), ['version:INVALID']);
    assert.deepEqual(rejected({ ...body(), version: '3' }), ['version:INVALID']);
    // A body that is not an object is reported as `body`, never read for a version.
    assert.ok(rejected([body()]).includes('body:INVALID'));
  });

  it('AC-SRC-01-09: a stale version is 409 VERSION_CONFLICT with current_version, through the filter', () => {
    const manual = { source_type: 'manual', version: 4 };
    assert.equal(editRefusal(manual, 4, 0, ['DISCARDED', 'CREATE_FAILED']), null);
    const stale = editRefusal(manual, 3, 0, []);
    assert.ok(stale instanceof CanonicalApiException);
    assert.deepEqual(filtered(stale), {
      status: 409,
      error: {
        code: 'VERSION_CONFLICT',
        message: 'Đơn đã được người khác sửa',
        retryable: false,
        next_action: 'Tải lại đơn để xem bản mới nhất rồi sửa lại',
        current_version: 4,
      },
    });
    // Before shipment only, and only manual orders (D26); both are refused before the version.
    assert.equal(editRefusal(manual, 3, 1, [])?.code, 'ORDER_NOT_EDITABLE');
    assert.equal(editRefusal(manual, 4, 0, ['DRAFT'])?.code, 'ORDER_NOT_EDITABLE');
    assert.equal(editRefusal(manual, 4, 0, ['CREATED'])?.code, 'ORDER_NOT_EDITABLE');
    assert.equal(
      editRefusal({ source_type: 'pos', version: 4 }, 4, 0, [])?.code,
      'ORDER_NOT_EDITABLE'
    );
  });

  it('AC-SRC-01-09: the audit keeps order facts before and after and names changed recipient fields only', () => {
    const before = {
      order_code: 'MAN-0001',
      warehouse_id: W1,
      branch_id: null,
      recipient_name: 'Nguyễn Văn A',
      recipient_phone: '0901234567',
      recipient_address: '12 Lê Lợi',
      recipient_province: 'Hồ Chí Minh',
      recipient_district: 'Quận 1',
      recipient_ward: 'Bến Nghé',
      recipient_address_reference: null,
      recipient_province_code: null,
      recipient_district_code: null,
      recipient_ward_code: null,
      declared_weight_g: 500,
      // jsonb returns the keys in its own order; the same box is not a change.
      dimensions: { width: 20, height: 10, length: 30 },
      item_value: 1n,
      cod_amount: 300000n,
      fee_payer: 'RECIPIENT',
      note: null,
      version: 3,
      items: [{ name: 'Áo thun', sku: null, quantity: 2 }],
    };
    const { input } = editOrderInput({
      ...body(),
      recipient: { name: 'Trần Thị B', phone: '0912345678' },
      expected_cod_vnd: 250000,
    });
    const audit = editAudit(before, editedOrder(orderFields(input), input, 4));
    assert.deepEqual(audit.changed, ['recipient.name', 'recipient.phone', 'expected_cod_vnd']);
    assert.equal(audit.before.expected_cod_vnd, 300000);
    assert.equal(audit.after.expected_cod_vnd, 250000);
    assert.equal(audit.after.version, 4);
    const text = JSON.stringify(audit);
    for (const secret of ['0901234567', '0912345678', 'Nguyễn', 'Trần', 'Lê Lợi'])
      assert.ok(!text.includes(secret), `audit leaks ${secret}`);
  });
});
