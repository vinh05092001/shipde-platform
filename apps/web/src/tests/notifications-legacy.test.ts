// FEAT-COM-09: the prototype /api/notifications route is closed. Synthetic data only.
import * as assert from 'node:assert';
import { NextRequest } from 'next/server';
import { GET, POST } from '../app/api/notifications/route';
import { db } from '../server/db';

const url = 'http://localhost/api/notifications';

function post(body: unknown) {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function expectRetired(res: Response) {
  assert.strictEqual(res.status, 410);
  assert.strictEqual(res.headers.get('cache-control'), 'private, no-store');
  const body = await res.json();
  assert.strictEqual(body.error.code, 'ENDPOINT_RETIRED');
  assert.strictEqual(body.error.retryable, false);
  assert.match(body.error.next_action, /Cài đặt > Thông báo.*\/settings\/notifications/);
  assert.strictEqual(body.meta.correlation_id, res.headers.get('x-correlation-id'));
  assert.ok(!('data' in body), 'no matrix, digest window or success is returned');
  assert.ok(!('success' in body), 'no prototype success envelope is returned');
}

// A body whose reads throw: a closed route must not parse, read or clone the request at all.
function untouchable(): NextRequest {
  const trap = () => {
    throw new Error('retired route read the request');
  };
  return new Proxy(post({ matrix: [] }), {
    get(target, prop, receiver) {
      if (prop === 'json' || prop === 'text' || prop === 'formData' || prop === 'clone') {
        return trap;
      }
      if (prop === 'body' || prop === 'bodyUsed') return trap();
      return Reflect.get(target, prop, receiver);
    },
  });
}

async function run() {
  // Accessor traps on the shared store: any read or write by either method fails the test.
  const store = db as unknown as Record<string, unknown>;
  const matrix = store.notificationMatrix;
  const digest = store.digestWindowMinutes;
  const before = JSON.stringify({ matrix, digest });
  const touched: string[] = [];
  for (const key of ['notificationMatrix', 'digestWindowMinutes']) {
    let value = store[key];
    Object.defineProperty(db, key, {
      configurable: true,
      get() {
        touched.push(`get ${key}`);
        return value;
      },
      set(next) {
        touched.push(`set ${key}`);
        value = next;
      },
    });
  }

  try {
    await expectRetired(await GET());

    const handle = POST as unknown as (req: NextRequest) => Promise<Response>;
    const requests: unknown[] = [
      { matrix: [{ event: 'EVT-SYNTHETIC', in_app: false }], digest_window_minutes: 1 },
      { digest_window_minutes: 99999 },
      { matrix: 'not-an-array', digest_window_minutes: 'abc' },
      {},
    ];
    for (const body of requests) await expectRetired(await handle(post(body)));

    // Malformed JSON would have produced the old route's 500; the closed route never reads it.
    const malformed = new NextRequest(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    await expectRetired(await handle(malformed));
    await expectRetired(await handle(untouchable()));
  } finally {
    for (const key of ['notificationMatrix', 'digestWindowMinutes']) {
      Object.defineProperty(db, key, {
        configurable: true,
        enumerable: true,
        writable: true,
        value: key === 'notificationMatrix' ? matrix : digest,
      });
    }
  }

  assert.deepStrictEqual(touched, [], 'neither method reads or writes the notification store');
  const after = JSON.stringify({
    matrix: store.notificationMatrix,
    digest: store.digestWindowMinutes,
  });
  assert.strictEqual(after, before);
  console.log('FEAT-COM-09 legacy notifications route closed: pass');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
