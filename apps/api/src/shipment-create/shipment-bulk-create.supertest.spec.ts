import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import request from 'supertest';
import { carrier, createHarness, route } from './shipment-create-fixture.test';

type Row = { index: number; outcome: string; command: any; error: any };

test('FEAT-SHP-03 bulk create over HTTP + PostgreSQL', async (t) => {
  const { db, app, key, account, shop, member, freshDraft, A, ownerA, ghn } =
    await createHarness(t);
  const commands = (draft_id: string) => db.shipmentCreateCommand.count({ where: { draft_id } });

  await t.test(
    'AC-SHP-03-01: each row gets its own outcome; a replay returns the same commands',
    async () => {
      const [ok1, ok2, stale, unsupported] = [
        await freshDraft(),
        await freshDraft(),
        await freshDraft(),
        await freshDraft(),
      ];
      await ownerA.edit(stale, { version: 1, cod_vnd: 1000 }).expect(200);
      const viettel = await account(A.merchantId, 'VIETTEL_POST');
      carrier.creates.push(
        { kind: 'SUCCEEDED', waybill_code: 'GHNBULK001' },
        { kind: 'SUCCEEDED', waybill_code: 'GHNBULK002' }
      );
      const calls = carrier.calls.create;
      const body = {
        rows: [
          { draft_id: ok1, version: 1, carrier_account_id: ghn },
          { draft_id: stale, version: 1, carrier_account_id: ghn },
          { draft_id: ok2, version: 1, carrier_account_id: ghn },
          { draft_id: unsupported, version: 1, carrier_account_id: viettel },
        ],
      };
      const k = key();
      const first = await ownerA.bulk(body, k).expect(200);
      assert.equal(first.headers['cache-control'], 'private, no-store');
      const rows = first.body.data.rows as Row[];
      assert.deepEqual(
        rows.map((r) => [r.index, r.outcome, r.command?.status ?? r.error.code]),
        [
          [0, 'COMMAND', 'CREATED'],
          [1, 'REJECTED', 'VERSION_CONFLICT'],
          [2, 'COMMAND', 'CREATED'],
          [3, 'REJECTED', 'CARRIER_UNSUPPORTED'],
        ]
      );
      assert.equal(rows[1].error.current_version, 2);
      assert.deepEqual(rows.flatMap((r) => (r.command ? [r.command.waybill_code] : [])).sort(), [
        'GHNBULK001',
        'GHNBULK002',
      ]);
      assert.deepEqual(first.body.data.summary, {
        total: 4,
        created: 2,
        create_failed: 0,
        outcome_unknown: 0,
        creating: 0,
        rejected: 2,
        not_confirmed: 0,
      });
      assert.equal(carrier.calls.create, calls + 2);
      assert.deepEqual(
        await Promise.all([ok1, stale, ok2, unsupported].map(commands)),
        [1, 0, 1, 0]
      );
      const again = await ownerA.bulk(body, k).expect(200);
      assert.deepEqual(again.body.data, first.body.data);
      assert.equal(carrier.calls.create, calls + 2);
    }
  );

  await t.test(
    'AC-SHP-03-02: an unknown row stays unknown; other rows under the key conflict',
    async () => {
      const draft = await freshDraft();
      const body = { rows: [{ draft_id: draft, version: 1, carrier_account_id: ghn }] };
      const k = key();
      carrier.creates.push({ kind: 'OUTCOME_UNKNOWN' });
      const res = await ownerA.bulk(body, k).expect(200);
      const [row] = res.body.data.rows as Row[];
      assert.deepEqual(
        [row.outcome, row.command.status, row.command.next_action],
        ['COMMAND', 'CREATE_OUTCOME_UNKNOWN', 'REMOTE_RECONCILIATION']
      );
      assert.equal(res.body.data.summary.outcome_unknown, 1);
      const creates = carrier.calls.create;
      carrier.lookups.push({ kind: 'NOT_FOUND' });
      const replay = await ownerA.bulk(body, k).expect(200);
      assert.equal(replay.body.data.rows[0].command.status, 'CREATE_OUTCOME_UNKNOWN');
      assert.equal(carrier.calls.create, creates);
      const other = await freshDraft();
      const changed = await ownerA
        .bulk({ rows: [{ draft_id: other, version: 1, carrier_account_id: ghn }] }, k)
        .expect(409);
      assert.equal(changed.body.error.code, 'IDEMPOTENCY_CONFLICT');
      assert.equal(await commands(other), 0);
    }
  );

  await t.test('AC-SHP-03-03: a malformed batch is refused whole, nothing sent', async () => {
    const [d1, d2] = [await freshDraft(), await freshDraft()];
    const calls = carrier.calls.create;
    const twice = await ownerA
      .bulk(
        {
          rows: [
            { draft_id: d1, version: 1, carrier_account_id: ghn },
            { draft_id: d1, version: 1, carrier_account_id: ghn },
          ],
        },
        key()
      )
      .expect(400);
    assert.equal(twice.body.error.fields[0].code, 'DUPLICATE_DRAFT');
    const dup = await ownerA.bulk(`{"rows":[],"rows":[]}`, key()).expect(400);
    assert.equal(dup.body.error.fields[0].code, 'DUPLICATE_KEY');
    const frac = `{"rows":[{"draft_id":"${d2}","version":1.0,"carrier_account_id":"${ghn}"}]}`;
    const fraction = await ownerA.bulk(frac, key()).expect(400);
    assert.equal(fraction.body.error.fields[0].code, 'NON_INTEGER_NUMBER');
    await ownerA
      .bulk({ rows: [{ draft_id: d2, version: 1, carrier_account_id: ghn }] })
      .expect(400);
    assert.ok(twice.body.meta.correlation_id);
    assert.equal(carrier.calls.create, calls);
    assert.deepEqual(await Promise.all([d1, d2].map(commands)), [0, 0]);
  });

  await t.test(
    'AC-SHP-03-04: session, permission and tenant are checked per request and per row',
    async () => {
      const draft = await freshDraft();
      const body = { rows: [{ draft_id: draft, version: 1, carrier_account_id: ghn }] };
      await request(app.getHttpServer()).post(`${route}/bulk-create`).send(body).expect(401);
      await (await member(A.merchantId, 'WAREHOUSE', ['*'])).bulk(body, key()).expect(403);
      const B = await shop();
      const ownerB = await member(B.merchantId);
      const foreign = {
        rows: [{ draft_id: draft, version: 1, carrier_account_id: await account(B.merchantId) }],
      };
      const res = await ownerB.bulk(foreign, key()).expect(200);
      const [row] = res.body.data.rows as Row[];
      assert.deepEqual(
        [row.outcome, row.error.status, row.error.code],
        ['REJECTED', 404, 'RESOURCE_NOT_FOUND']
      );
      assert.equal(await commands(draft), 0);
      assert.equal(
        await db.shipmentCreateCommand.count({ where: { merchant_id: B.merchantId } }),
        0
      );
    }
  );
});
