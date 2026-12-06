import assert from 'node:assert/strict';
import { labelForIssueCode, labelForIssueField } from '../features/order-validation/issue-labels';
import {
  buildOrderValidatePayload,
  decodeOrderValidation,
} from '../features/order-validation/order-validate-api';

const DRAFT = {
  sourceOrderCode: 'DH-2026-01',
  warehouseId: '',
  recipientName: 'Nguyen Van A',
  recipientPhone: '0901234567',
  province: 'TP.HCM',
  district: 'Quận 1',
  ward: 'Phường Bến Nghé',
  street: '123 Lê Lợi',
  itemName: 'Áo thun',
  itemQty: '2',
  weightG: '500',
  lengthCm: '',
  widthCm: '',
  heightCm: '',
  codVnd: '200000',
  feePayer: 'SENDER' as const,
  prohibitedGoodsAcknowledged: true,
};

const payload = buildOrderValidatePayload(DRAFT);
assert.equal(payload.source_order_code, 'DH-2026-01');
assert.equal(payload.prohibited_goods_acknowledged, true);
assert.equal('warehouse_id' in payload, false);

// Valid response with warnings only
const validWithWarn = decodeOrderValidation({
  valid: true,
  blocking: [],
  warnings: [
    {
      field: 'parcels[0]',
      code: 'DIMENSIONS_MISSING',
      message: 'Dimensions missing',
    },
  ],
});
assert.ok(validWithWarn);
assert.equal(validWithWarn.valid, true);
assert.equal(validWithWarn.warnings.length, 1);

// Invalid response with blocking issues
const blocked = decodeOrderValidation({
  valid: false,
  blocking: [
    {
      field: 'prohibited_goods_acknowledged',
      code: 'PROHIBITED_GOODS_ACK_REQUIRED',
      message: 'Acknowledgement required',
    },
  ],
  warnings: [],
});
assert.ok(blocked);
assert.equal(blocked.valid, false);

// Reject inconsistent valid flag (valid=true with blocking, or valid=false without blocking)
assert.equal(
  decodeOrderValidation({
    valid: true,
    blocking: [{ field: 'source_order_code', code: 'REQUIRED', message: 'Required' }],
    warnings: [],
  }),
  null
);
assert.equal(
  decodeOrderValidation({
    valid: false,
    blocking: [],
    warnings: [],
  }),
  null
);
assert.equal(
  decodeOrderValidation({
    valid: true,
    blocking: [],
    warnings: [],
    extra: 1,
  }),
  null
);

assert.equal(labelForIssueField('parcels[0]'), 'Kiện hàng');
assert.equal(labelForIssueField('items[0].name'), 'Tên sản phẩm');
for (const unknown of ['body.DH-AC09-TEST', 'constructor', '__proto__']) {
  assert.equal(labelForIssueField(unknown), 'Thông tin đơn hàng');
  assert.equal(labelForIssueCode(unknown), 'Cần kiểm tra lại thông tin');
}

console.log('order-validate tests passed');
