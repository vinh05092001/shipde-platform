import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { CarrierAddressReader } from '../carrier-address-mapping/carrier-address-gate';
import { buildResolution, type MappingEntryRow } from '../carrier-address-mapping/resolution';
import type { ResolveQuery } from '../carrier-address-mapping/resolve-query';
import { createRequest } from './shipment-create-account';
import { addressNotMapped, recipientAddress } from './shipment-create-address';

const merchant_id = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f61';
const draft_id = '1d8f6e5b-4c3d-4e2f-9a0b-2c3d4e5f6a72';
const at = new Date('2026-12-04T03:00:00.000Z');
const version = {
  version: 'GHN-SYNTH-1',
  effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
  effectiveTo: null,
  source: 'synthetic unit fixture',
};
const entries: MappingEntryRow[] = [
  { level: 'PROVINCE', canonicalCode: '79', carrierIdentifier: 'P-79' },
  { level: 'DISTRICT', canonicalCode: '760', carrierIdentifier: 'D-760' },
];

/** A claim transaction holding one draft whose order stores the given confirmed codes. */
function claimTx(codes: { p: string | null; d: string | null; w: string | null }) {
  const reads: unknown[] = [];
  const tx = {
    shipmentDraft: {
      findFirst: async (args: unknown) => {
        reads.push(args);
        return {
          order: {
            recipient_province_code: codes.p,
            recipient_district_code: codes.d,
            recipient_ward_code: codes.w,
          },
        };
      },
    },
  };
  return { tx: tx as never, reads };
}

function refusal(run: () => never) {
  try {
    run();
  } catch (e) {
    assert.ok(e instanceof CanonicalApiException);
    const body = e.getResponse() as { error: Record<string, unknown> };
    return [
      e.getStatus(),
      body.error.code,
      body.error.retryable,
      body.error.next_action,
      body.error.fields,
    ];
  }
  assert.fail('expected a refusal');
}

test('AC-ADR-02-09: create resolves the order recipient and refuses NOT_MAPPED with the level', async () => {
  const asked: ResolveQuery[] = [];
  const read: CarrierAddressReader = async (_tx, q) => (
    asked.push(q), buildResolution(q, version, entries)
  );
  const draft = { merchant_id, draft_id };

  // The ward has no GHN identifier in the effective version: 422 naming the ward, not retryable.
  const ward = claimTx({ p: '79', d: '760', w: '26734' });
  const gate = await recipientAddress(read, ward.tx, draft, 'GHN', at);
  assert.deepEqual(gate, { mapped: false, reason: 'CODE_NOT_MAPPED', level: 'WARD' });
  assert.deepEqual(asked, [
    { carrierCode: 'GHN', province: '79', district: '760', ward: '26734', at },
  ]);
  // The draft is read in the caller's shop only.
  assert.deepEqual((ward.reads[0] as { where: unknown }).where, { id: draft_id, merchant_id });
  if (gate.mapped) assert.fail('expected NOT_MAPPED');
  assert.deepEqual(
    refusal(() => addressNotMapped(gate)),
    [
      422,
      'CARRIER_ADDRESS_NOT_MAPPED',
      false,
      'CHOOSE_ANOTHER_ACCOUNT',
      [
        {
          field: 'recipient_address.ward',
          code: 'NOT_MAPPED',
          message: 'Không có mã địa chỉ của hãng cho cấp này',
        },
      ],
    ]
  );
  const none = refusal(() =>
    addressNotMapped({ mapped: false, reason: 'NO_EFFECTIVE_VERSION', level: null })
  );
  assert.deepEqual(
    [none[1], (none[4] as { field: string; code: string }[]).map((f) => [f.field, f.code])],
    ['CARRIER_ADDRESS_NOT_MAPPED', [['recipient_address', 'NO_EFFECTIVE_VERSION']]]
  );

  // An order without confirmed codes is refused without a lookup.
  const blank = claimTx({ p: null, d: null, w: null });
  const unconfirmed = await recipientAddress(read, blank.tx, draft, 'GHN', at);
  assert.deepEqual(unconfirmed, { mapped: false, reason: 'NOT_CONFIRMED', level: null });
  assert.equal(asked.length, 1);
  if (unconfirmed.mapped) assert.fail('expected NOT_CONFIRMED');
  assert.deepEqual(refusal(() => addressNotMapped(unconfirmed)).slice(1, 4), [
    'CARRIER_ADDRESS_NOT_MAPPED',
    false,
    'CONFIRM_ADDRESS',
  ]);

  // A two-tier address maps, and the frozen carrier request carries exactly those identifiers.
  const twoTier = claimTx({ p: '79', d: '760', w: null });
  const ok = await recipientAddress(read, twoTier.tx, draft, 'GHN', at);
  if (!ok.mapped) assert.fail('expected MAPPED');
  const versionTx = {
    shipmentDraftVersion: {
      findFirst: async () => ({
        draft: {
          order: {
            recipient_name: 'Recipient',
            recipient_address: 'Street',
            recipient_phone: '000',
            items: [],
          },
        },
        weight_gram: 500,
        length_cm: null,
        width_cm: null,
        height_cm: null,
        declared_value_vnd: 0n,
        cod_vnd: 0n,
        fee_payer: 'SHOP',
        note: null,
      }),
    },
  };
  const command = { id: draft_id, merchant_id, draft_id, draft_version: 1 };
  const account = { id: merchant_id, carrier_code: 'GHN', environment: 'sandbox' } as never;
  const req = await createRequest(versionTx as never, command, account, ok.ids);
  assert.equal(req.recipient?.recipient_name, 'Recipient');
  assert.deepEqual(req.recipient_address, {
    mapping_version: 'GHN-SYNTH-1',
    province: 'P-79',
    district: 'D-760',
    ward: null,
  });
  assert.ok(Object.isFrozen(req) && Object.isFrozen(req.recipient_address));
});
