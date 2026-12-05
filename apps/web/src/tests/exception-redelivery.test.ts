import assert from 'node:assert/strict';
import {
  decodeExceptionRedelivery,
  parsePositiveVersion,
} from '../features/exception-redelivery/exception-redelivery-api';

const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const REQ_ID = '11111111-2222-4333-8444-555555555555';
const CASE_ID = '22222222-3333-4444-8555-666666666666';

const carrierCommand = (over: Record<string, unknown> = {}) => ({
  id: REQ_ID,
  case_id: CASE_ID,
  path: 'CARRIER_COMMAND',
  status: 'PENDING_DISPATCH',
  capability_outcome: null,
  version: 1,
  checklist: [],
  carrier_reference: null,
  closed_at: null,
  case_status: 'REATTEMPT_REQUESTED',
  case_version: 2,
  created_at: '2026-12-05T10:00:00.000Z',
  replayed: false,
  ...over,
});

const manualChecklist = (over: Record<string, unknown> = {}) => ({
  id: REQ_ID,
  case_id: CASE_ID,
  path: 'MANUAL_CHECKLIST',
  status: 'CHECKLIST_OPEN',
  capability_outcome: 'PARTNER_CONFIRMATION_REQUIRED',
  version: 1,
  checklist: [
    { code: 'CONTACT_CARRIER', label: 'Liên hệ hãng', done: false },
    { code: 'CONFIRM_RECIPIENT', label: 'Xác nhận người nhận', done: false },
    { code: 'RECORD_CARRIER_REFERENCE', label: 'Ghi mã phiếu hãng', done: false },
    { code: 'MONITOR_NEXT_ATTEMPT', label: 'Theo dõi phát lại', done: false },
  ],
  carrier_reference: null,
  closed_at: null,
  case_status: 'OPEN',
  case_version: 1,
  created_at: '2026-12-05T10:00:00.000Z',
  replayed: false,
  ...over,
});

const wrap = (data: unknown) => ({ data, meta: { correlation_id: CORR } });

// Valid carrier command and manual checklist responses decode cleanly.
assert.ok(decodeExceptionRedelivery(wrap(carrierCommand())));
assert.ok(decodeExceptionRedelivery(wrap(manualChecklist())));
assert.ok(
  decodeExceptionRedelivery(
    wrap(
      manualChecklist({
        status: 'CHECKLIST_DONE',
        closed_at: '2026-12-05T10:15:00.000Z',
        carrier_reference: 'CS-100',
      })
    )
  )
);

// Contradictory path/status/checklist/closed_at payloads fail closed.
assert.equal(decodeExceptionRedelivery(wrap(carrierCommand({ status: 'CHECKLIST_OPEN' }))), null);
assert.equal(decodeExceptionRedelivery(wrap(manualChecklist({ capability_outcome: null }))), null);
assert.equal(
  decodeExceptionRedelivery(wrap(manualChecklist({ status: 'CHECKLIST_DONE', closed_at: null }))),
  null
);
assert.equal(decodeExceptionRedelivery({ ...wrap(carrierCommand()), extra: 1 }), null);

// Version parser enforces PostgreSQL positive 32-bit int range.
assert.equal(parsePositiveVersion('1'), 1);
assert.equal(parsePositiveVersion('2147483647'), 2147483647);
assert.equal(parsePositiveVersion('0'), null);
assert.equal(parsePositiveVersion('2147483648'), null);
assert.equal(parsePositiveVersion('1.5'), null);

console.log('exception-redelivery decode tests passed');
