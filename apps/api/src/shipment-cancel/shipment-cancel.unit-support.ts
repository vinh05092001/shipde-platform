import { CANCEL_PERMISSION } from './cancel-input';
import { ShipmentCancelService } from './shipment-cancel.service';

/** FEAT-SHP-06 unit fakes: a logging transaction client and a service over a stub gateway. */

export const M = '11111111-1111-4111-8111-111111111111';
export const S = '22222222-2222-4222-8222-222222222222';
export const R = '33333333-3333-4333-8333-333333333333';
export const actor = { merchantId: M, userId: 'u1', role: 'OWNER' } as never;
export const body = { confirm: true, reason_code: 'OTHER' };
export const key = 'k'.repeat(16);
export const flush = () => new Promise((resolve) => setImmediate(resolve));

export type Answers = Record<string, (args: never) => unknown>;

/** A client whose transactions log `model.method` calls and answer from `answers`. */
export function fakeDb(log: string[], answers: Answers) {
  const call = (name: string) => async (args: never) => {
    log.push(name);
    const answer = answers[name];
    return answer ? answer(args) : null;
  };
  const tx = new Proxy(
    {},
    {
      get: (_, model: string) =>
        model === '$queryRaw'
          ? call('lock')
          : new Proxy({}, { get: (__, method: string) => call(`${model}.${method}`) }),
    }
  );
  const run = (fn: (t: unknown) => unknown) => fn(tx);
  // The root client (outside any snapshot) logs and answers as `db.model.method`.
  const root: Record<string, unknown> = { extended: { $transaction: run }, $transaction: run };
  return new Proxy(root, {
    get: (target, model: string) =>
      model in target
        ? target[model]
        : new Proxy({}, { get: (__, method: string) => call(`db.${model}.${method}`) }),
  });
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

export function service(db: unknown, gateway: object) {
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: { merchantId: M, userId: 'u1', role: 'OWNER' },
      permSet: new Set([CANCEL_PERMISSION]),
    }),
  };
  const registry = { check: async () => ({ allowed: true }) };
  return new ShipmentCancelService(
    db as never,
    rbac as never,
    registry as never,
    {
      supportsCancel: () => true,
      supportsLookup: () => true,
      lookup: async () => ({ kind: 'ACTIVE' }),
      ...gateway,
    } as never
  );
}

export const request = {
  id: R,
  merchant_id: M,
  shipment_id: S,
  reason_code: 'OTHER',
  status: 'PENDING',
  attempt: 1,
  created_at: new Date(),
  updated_at: new Date(),
};
export const plan = {
  kind: 'SEND',
  id: R,
  request,
  target: Object.freeze({ merchant_id: M, carrier_code: 'GHN', environment: 'sandbox' }),
};

/** Records the statuses written to the request row (`from→to`) and answers its current view. */
export function recorder(log: string[], row = { ...request }) {
  const answers: Answers = {
    lock: () => [{ current_status: 'PICKING' }],
    'shipmentCancelRequest.updateMany': ((args: {
      where: { status: string | { in: string[] }; attempt?: number };
      data: { status: string };
    }) => {
      const { status, attempt } = args.where;
      const matches =
        typeof status === 'string' ? status === row.status : status.in.includes(row.status);
      if (!matches || (attempt !== undefined && attempt !== row.attempt)) return { count: 0 };
      log.push(`${row.status}->${args.data.status}`);
      row.status = args.data.status;
      return { count: 1 };
    }) as never,
    'shipment.updateMany': () => (log.push('shipment->CANCELLED'), { count: 1 }),
    'shipmentCancelRequest.findFirstOrThrow': () => ({
      ...row,
      failure_code: null,
      shipment: { current_status: row.status === 'CANCELLED' ? 'CANCELLED' : 'PICKING' },
    }),
  };
  return answers;
}
