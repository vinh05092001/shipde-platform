import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import { RecipientLinkService } from './recipient-link.service';
import {
  isTokenShape,
  maskTrackingCode,
  newToken,
  recipientView,
  tokenHash,
  type RecipientEventRow,
} from './recipient-view';

const SHOP = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
const USER = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
const SHIPMENT = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
const WH_A = '1d1d1d1d-1d1d-4d1d-8d1d-1d1d1d1d1d1d';
const WH_B = '1e1e1e1e-1e1e-4e1e-8e1e-1e1e1e1e1e1e';
const LINK = '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f';
const NOW = new Date('2026-12-03T10:00:00Z');
const DAY = 24 * 3600 * 1000;
const TOKEN = newToken();

function event(
  status: RecipientEventRow['normalized_status'],
  occurred: string
): RecipientEventRow {
  return {
    id: `${status}-id`,
    raw_status: `Giao cho Nguyen Van A ${status}`,
    normalized_status: status,
    occurred_at: new Date(occurred),
    received_at: new Date(occurred),
    source: 'WEBHOOK',
  };
}

const shipmentRow = {
  carrier_code: 'GHN' as const,
  tracking_code: 'GHNABC12345678',
  current_status: 'PICKING' as const,
};

test('AC-RECIP-01-02 the view holds only the minimum: no ids, raw text or full waybill', () => {
  const rows = [
    event('IN_TRANSIT', '2026-12-03T09:00:00Z'),
    event('PICKING', '2026-12-03T07:00:00Z'),
  ];
  const expires = new Date(NOW.getTime() + DAY);
  const view = recipientView(shipmentRow, rows, 3, rows[0].received_at, NOW, expires);
  assert.deepEqual(view, {
    carrier_code: 'GHN',
    tracking_code_masked: '**********5678',
    current_status: 'IN_TRANSIT',
    current_status_at: '2026-12-03T09:00:00.000Z',
    freshness: 'FRESH',
    events: [
      { status: 'IN_TRANSIT', occurred_at: '2026-12-03T09:00:00.000Z' },
      { status: 'PICKING', occurred_at: '2026-12-03T07:00:00.000Z' },
    ],
    events_truncated: true,
    link_expires_at: expires.toISOString(),
  });
  assert.doesNotMatch(JSON.stringify(view), /Nguyen|-id|GHNABC/);
  assert.equal(maskTrackingCode('ABCD1234'), '********');
  assert.equal(maskTrackingCode('ABCDE12345'), '******2345');
});

test('AC-RECIP-01-01 tokens are 256-bit base64url; only a SHA-256 hex digest is stored', () => {
  assert.equal(isTokenShape(TOKEN), true);
  assert.notEqual(newToken(), TOKEN);
  assert.match(tokenHash(TOKEN), /^[0-9a-f]{64}$/);
  for (const bad of [undefined, 42, '', 'invalid', `${TOKEN}A`, `${TOKEN.slice(1)}=`])
    assert.equal(isTokenShape(bad), false, String(bad));
});

type LinkRow = {
  merchant_id: string;
  shipment_id: string;
  expires_at: Date;
  revoked_at: Date | null;
};

/** One shop: a WAREHOUSE user granted WH_A, one shipment stored at `wh`, optional link row. */
function fixture(wh: string, permissions = ['shipment:track_exceptions'], link?: LinkRow) {
  const audits: Array<{ data: Record<string, unknown> }> = [];
  const created: Array<{ data: Record<string, unknown> }> = [];
  const shipmentWheres: unknown[] = [];
  const calls: string[] = [];
  const findMany = async ({ where }: { where: { OR: Array<{ id?: { in: string[] } }> } }) =>
    [{ id: WH_A }, { id: WH_B }].filter((row) => where.OR.some((c) => c.id?.in.includes(row.id)));
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: {
      findFirst: async () => ({ store_scopes: ['*'], warehouse_scopes: [WH_A] }),
    },
    warehouse: { findMany },
    branch: { findMany },
    shipment: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) => {
        calls.push('shipment');
        shipmentWheres.push(where);
        return where.id === SHIPMENT && where.merchant_id === SHOP
          ? { id: SHIPMENT, ...shipmentRow, branch_id: null, warehouse_id: wh }
          : null;
      },
    },
    shipmentEvent: {
      findMany: async () => [event('OUT_FOR_DELIVERY', '2026-12-03T08:00:00Z')],
      aggregate: async () => ({
        _count: { _all: 1 },
        _max: { received_at: new Date('2026-12-03T08:00:00Z') },
      }),
    },
    recipientTrackingLink: {
      create: async (args: { data: Record<string, unknown> }) => {
        created.push(args);
        return { id: LINK };
      },
      findUnique: async ({ where }: { where: { token_hash: string } }) => {
        calls.push('link');
        return where.token_hash === tokenHash(TOKEN) ? (link ?? null) : null;
      },
    },
    auditLog: { create: async (args: { data: Record<string, unknown> }) => void audits.push(args) },
    $queryRaw: async () => [{ now: NOW }],
  };
  const db = {
    extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) },
    auditLog: tx.auditLog,
  };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, actor: Record<string, unknown>) => ({
      actorSnapshot: { ...actor, role: 'WAREHOUSE' },
      permSet: new Set(permissions),
    }),
  };
  const service = new RecipientLinkService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'WAREHOUSE', sessionId: 's1' };
  return { service, actor, audits, created, shipmentWheres, calls };
}

async function status(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return err.getStatus();
  }
  return 200;
}

test('AC-RECIP-01-01 a granted user gets a 14-day token; the store and audit never hold it', async () => {
  const f = fixture(WH_A);
  const cid = '2a2a2a2a-2a2a-4a2a-8a2a-2a2a2a2a2a2a';
  const link = await f.service.issue(f.actor, SHIPMENT, cid);
  assert.equal(isTokenShape(link.token), true);
  assert.equal(link.expires_at, new Date(NOW.getTime() + 14 * DAY).toISOString());
  assert.equal(f.created[0].data.token_hash, tokenHash(link.token));
  assert.equal(f.created[0].data.merchant_id, SHOP);
  assert.equal(f.audits.length, 1);
  assert.equal(f.audits[0].data.action, 'RECIPIENT_LINK_CREATED');
  const stored = JSON.stringify([f.created, f.audits]);
  assert.equal(stored.includes(link.token), false);
  assert.equal(JSON.stringify(f.audits).includes(tokenHash(link.token)), false);
  const other = fixture(WH_A);
  await other.service.issue(other.actor, SHIPMENT, '+84901234567');
  assert.doesNotMatch(JSON.stringify(other.audits), /84901234567/);
});

test('AC-RECIP-01-03 another warehouse, an unknown or a malformed id: one audited 404, no link', async () => {
  for (const [wh, id] of [
    [WH_B, SHIPMENT],
    [WH_A, WH_B],
    [WH_A, 'invalid'],
  ]) {
    const f = fixture(wh);
    assert.equal(await status(f.service.issue(f.actor, id, 'c1')), 404);
    assert.equal(f.created.length, 0);
    assert.equal(f.audits.length, 1);
    assert.equal(f.audits[0].data.action, 'RECIPIENT_LINK_DENIED');
  }
});

test('AC-RECIP-01-04 a role without shipment:track_exceptions is refused before any lookup', async () => {
  const f = fixture(WH_A, ['order:view']);
  assert.equal(await status(f.service.issue(f.actor, SHIPMENT, 'c1')), 403);
  assert.deepEqual(f.calls, []);
  assert.equal(f.audits.length + f.created.length, 0);
});

test('AC-RECIP-01-02 a live link reads the view through its own shop only', async () => {
  const link = {
    merchant_id: SHOP,
    shipment_id: SHIPMENT,
    expires_at: new Date(NOW.getTime() + DAY),
    revoked_at: null,
  };
  const f = fixture(WH_A, [], link);
  const { view, evaluated_at } = await f.service.read(TOKEN);
  assert.equal(view.current_status, 'OUT_FOR_DELIVERY');
  assert.equal(evaluated_at, NOW.toISOString());
  assert.deepEqual(f.shipmentWheres, [{ id: SHIPMENT, merchant_id: SHOP }]);
});

test('AC-RECIP-01-03 malformed, unknown, expired and revoked tokens are the same 404', async () => {
  const live = { merchant_id: SHOP, shipment_id: SHIPMENT, revoked_at: null };
  const expired = fixture(WH_A, [], { ...live, expires_at: NOW });
  assert.equal(await status(expired.service.read(TOKEN)), 404);
  const revoked = fixture(WH_A, [], {
    ...live,
    expires_at: new Date(NOW.getTime() + DAY),
    revoked_at: NOW,
  });
  assert.equal(await status(revoked.service.read(TOKEN)), 404);
  const unknown = fixture(WH_A, [], { ...live, expires_at: new Date(NOW.getTime() + DAY) });
  assert.equal(await status(unknown.service.read(newToken())), 404);
  for (const f of [expired, revoked, unknown]) assert.deepEqual(f.calls, ['link']);
  const malformed = fixture(WH_A);
  assert.equal(await status(malformed.service.read('invalid')), 404);
  assert.deepEqual(malformed.calls, []);
});

type Middleware = (req: unknown, res: unknown, next: () => void) => void;

/** The path guards and the recipient body guard as `applyBodyParsers` registers them, in order. */
function chain() {
  const all: unknown[][] = [];
  const app = {
    set: () => undefined,
    use: (...args: unknown[]) => void all.push(args),
    useBodyParser: () => undefined,
  };
  applyBodyParsers(app as never, 1024);
  const fns = all
    .filter((args) => args.length === 1 && typeof args[0] === 'function')
    .map((args) => args[0] as Middleware)
    .filter((fn) => /^(trackingPathGuard|recipient)/.test(fn.name));
  assert.deepEqual(
    fns.map((fn) => fn.name),
    ['trackingPathGuard', 'recipientPathGuard', 'recipientBodyGuard']
  );
  return (method: string, url: string, headers: Record<string, string> = {}) => {
    const req = { method, url, headers, resume: () => undefined };
    const res = {
      status: 0,
      writeHead: (s: number) => void (res.status = s),
      end: () => undefined,
    };
    for (const fn of fns) {
      let next = false;
      fn(req, res, () => (next = true));
      if (!next) break;
    }
    return { url: req.url, status: res.status };
  };
}

test('AC-RECIP-01-03 an undecodable path value is rewritten before the routes, keeping no raw value', () => {
  const run = chain();
  for (const raw of ['%FF', '%E0%A4%A', 'ab%ZZ']) {
    assert.equal(
      run('GET', `/api/v1/recipient-tracking/${raw}?x=1`).url,
      '/api/v1/recipient-tracking/invalid?x=1'
    );
    assert.equal(
      run('POST', `/api/v1/shipments/${raw}/recipient-links`).url,
      '/api/v1/shipments/invalid/recipient-links'
    );
  }
  for (const url of [`/api/v1/recipient-tracking/${TOKEN}`, '/api/v1/orders/%FF'])
    assert.equal(run('GET', url).url, url);
});

test('AC-RECIP-01-04 a body on either route is the canonical 400; a decimal zero length is none', () => {
  const run = chain();
  const read = `/api/v1/recipient-tracking/${TOKEN}`;
  const issue = `/api/v1/shipments/${SHIPMENT}/recipient-links`;
  assert.equal(run('GET', read, { 'content-length': '5' }).status, 400);
  assert.equal(run('POST', issue, { 'transfer-encoding': 'chunked' }).status, 400);
  assert.equal(run('POST', issue, { 'content-length': '00' }).status, 0);
  assert.equal(run('GET', read).status, 0);
  assert.equal(run('POST', '/api/v1/orders', { 'content-length': '5' }).status, 0);
});
