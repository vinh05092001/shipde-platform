import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CLAIM,
  fixture,
  OTHER,
  returnRow,
  SHOP,
  statementRow,
  status,
  SHIPMENT,
  upload,
  uuid,
  WH_A,
  WH_B,
} from './claim-evidence.unit-support';

const RECEIPT = 4;
const STATEMENT = 5;

test('AC-CLM-02-04 a granted warehouse reads its claim; every tenant read is pinned to the shop', async () => {
  for (const customRole of [null, uuid(50)]) {
    const f = fixture({}, ['claim:verify_submit'], customRole);
    const { view } = await f.service.read(f.actor, CLAIM.toUpperCase());
    assert.equal(view.items[3].available, true);
    for (const model of ['deviceSession', 'user', 'claim', 'returnRecord', 'warehouse'])
      for (const where of f.wheres[model]) assert.equal(where.merchant_id, SHOP, model);
    assert.deepEqual(f.wheres.claim[0].shipment, { merchant_id: SHOP });
    assert.deepEqual(f.wheres.shipmentEvent[0].shipment, { merchant_id: SHOP });
    assert.equal((f.wheres.statementRow[0].statement as { merchant_id: string }).merchant_id, SHOP);
    // A custom role is the shop's own row; a system role is a platform row read by code.
    const role = f.wheres.role[0];
    if (customRole) assert.deepEqual(role, { id: customRole, merchant_id: SHOP });
    else assert.deepEqual(role, { code: 'ACCOUNTANT', is_system: true });
  }
});

test('AC-CLM-02-04 another warehouse, a foreign shipment, unknown or malformed id: same 404', async () => {
  for (const [shipmentWh, id, shipmentShop] of [
    [WH_B, CLAIM, SHOP],
    [WH_A, CLAIM, OTHER],
    [WH_A, WH_B, SHOP],
    [WH_A, 'invalid', SHOP],
  ]) {
    const f = fixture({ shipmentWh, shipmentShop });
    assert.equal(await status(f.service.read(f.actor, id)), 404);
    assert.equal(f.wheres.returnRecord, undefined, 'no evidence read after a denial');
  }
});

test('AC-CLM-02-04 tenant-wide search never opens a warehouse the claim itself names', async () => {
  const perms = ['claim:verify_submit', 'search:tenant_wide'];
  const hidden = fixture({ shipmentWh: 'HN-01', claimWh: 'HCM-01' }, perms);
  assert.equal(await status(hidden.service.read(hidden.actor, CLAIM)), 404);
  // Tenant-wide still passes the shipment rule; the claim's own granted warehouse is readable.
  const shown = fixture({ shipmentWh: 'HCM-01', claimWh: 'HN-01' }, perms);
  assert.equal(await status(shown.service.read(shown.actor, CLAIM)), 200);
});

test('AC-CLM-02-04 a discrepancy in a hidden warehouse supplies no statement row', async () => {
  const row = statementRow(uuid(30), null, 1, null);
  for (const [wh, available] of [
    ['HCM-01', false],
    ['HN-01', true],
  ] as const) {
    const discrepancy = {
      id: uuid(31),
      merchant_id: SHOP,
      shipment_id: SHIPMENT,
      statement_row_id: row.id,
      branch_id: null,
      warehouse_id: wh,
    };
    const f = fixture({ discrepancy, statementRows: [row] });
    const { view } = await f.service.read(f.actor, CLAIM);
    assert.equal(view.items[STATEMENT].available, available, wh);
  }
});

test('AC-CLM-02-03 hidden records never crowd a visible one out of a bounded source query', async () => {
  const hiddenRows = Array.from({ length: 21 }, (_, n) =>
    statementRow(uuid(100 + n), SHIPMENT, n, WH_B)
  );
  const hiddenUploads = Array.from({ length: 21 }, (_, n) =>
    upload(uuid(200 + n), uuid(1), n, 'HCM-01')
  );
  const f = fixture({
    returns: [returnRow(uuid(1), 'TRK-1')],
    statementRows: [...hiddenRows, statementRow(uuid(150), SHIPMENT, 30, WH_A)],
    attachments: [...hiddenUploads, upload(uuid(250), uuid(1), 30, 'HN-01')],
  });
  const { view } = await f.service.read(f.actor, CLAIM);
  for (const [code, id] of [
    [STATEMENT, uuid(150)],
    [RECEIPT, uuid(250)],
  ] as const) {
    assert.deepEqual(
      view.items[code].sources.map((s) => s.ref_id),
      [id]
    );
    assert.equal(view.items[code].truncated, false);
  }
});

test('AC-CLM-02-01 a tracking code that is another return id matches no upload by code', async () => {
  const other = { ...returnRow(uuid(2), 'TRK-2'), shipment_id: uuid(60) };
  const clash = fixture({
    returns: [returnRow(uuid(1), uuid(2)), other],
    attachments: [upload(uuid(70), uuid(2), 1)],
  });
  const { view } = await clash.service.read(clash.actor, CLAIM);
  assert.equal(view.items[RECEIPT].available, false, 'the upload belongs to the other return');
  // A code no other return holds, as id or code, still matches.
  const plain = fixture({
    returns: [returnRow(uuid(1), 'TRK-1'), other],
    attachments: [upload(uuid(70), 'TRK-1', 1)],
  });
  const read = await plain.service.read(plain.actor, CLAIM);
  assert.equal(read.view.items[RECEIPT].sources[0].ref_id, uuid(70));
});

test('AC-CLM-02-01 an upload whose reference is ambiguous between a code and an id counts for neither return', async () => {
  const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const other = (code: string) => ({ ...returnRow(A, code), shipment_id: uuid(60) });
  const read = async (code: string, entity_id: string) => {
    const f = fixture({
      returns: [returnRow(B, 'TRK-B'), other(code)],
      attachments: [upload(uuid(70), entity_id, 1)],
    });
    return (await f.service.read(f.actor, CLAIM)).view.items[RECEIPT];
  };
  // A's tracking code is B's id in upper case; the upload stored under it belongs to A, never to B.
  assert.equal(
    (await read(B.toUpperCase(), B.toUpperCase())).available,
    false,
    'upper-case id is not B'
  );
  // A's tracking code is B's id exactly: the reference names both returns, so neither gets it.
  assert.equal((await read(B, B)).available, false, 'ambiguous reference');
  // The exact, unambiguous id still matches.
  assert.equal((await read('TRK-A', B)).sources[0].ref_id, uuid(70));
  // Review mq2: the claim's own return has code upper(B.id); its upload under that code is its own,
  // because an id matches only exactly.
  const own = fixture({
    returns: [returnRow(A, B.toUpperCase()), { ...returnRow(B, 'TRK-B'), shipment_id: uuid(60) }],
    attachments: [upload(uuid(70), B.toUpperCase(), 1)],
  });
  const mine = (await own.service.read(own.actor, CLAIM)).view.items[RECEIPT];
  assert.equal(mine.sources[0]?.ref_id, uuid(70), 'upper-case code belongs to its own return');
});

test('AC-CLM-02-05 a role without claim:verify_submit is refused before the claim is read', async () => {
  const f = fixture({}, ['order:view', 'shipment:track_exceptions']);
  assert.equal(await status(f.service.read(f.actor, CLAIM)), 403);
  assert.equal(f.wheres.claim, undefined);
});
