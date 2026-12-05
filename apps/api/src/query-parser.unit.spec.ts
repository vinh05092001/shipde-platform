import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import { parse } from 'node:querystring';
import { describe, it } from 'node:test';
import { ExpressAdapter } from '@nestjs/platform-express';
import { applyQueryParser, parseQueryWithoutKeyCap } from './query-parser';

// `period=a`, then 1100 empty `&` segments, then `period=b`: past querystring's default 1000-key cap.
const PADDED = `period=a${'&'.repeat(1100)}&period=b`;
// 1100 distinct filler keys between the two `period` pairs.
const FILLED = `period=a&${Array.from({ length: 1100 }, (_, i) => `f${i}=1`).join('&')}&period=b`;

async function queryOf(search: string, configure: boolean): Promise<Record<string, unknown>> {
  const adapter = new ExpressAdapter();
  if (configure) applyQueryParser(adapter);
  const app = adapter.getInstance();
  app.get('/q', (req: { query: unknown }, res: { json(body: unknown): void }) => {
    res.json(req.query);
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}/q?${search}`);
    return (await response.json()) as Record<string, unknown>;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('TASK-AI-274 query parser without the 1000-key cap', () => {
  it('still sees a repeated key after 1100 empty & segments', () => {
    assert.deepEqual(parseQueryWithoutKeyCap(PADDED).period, ['a', 'b']);
  });

  it('still sees a repeated key after 1100 distinct filler keys', () => {
    const parsed = parseQueryWithoutKeyCap(FILLED);
    assert.deepEqual(parsed.period, ['a', 'b']);
    assert.equal(Object.keys(parsed).length, 1101);
  });

  it('matches the simple parser on ordinary queries', () => {
    for (const search of [
      '',
      'a=1&b=2',
      'a=1&a=2&a=3',
      'x=%E1%BB%85+y&z',
      'a[b]=1&c=%FF',
      '=v&k=',
    ]) {
      assert.deepEqual({ ...parseQueryWithoutKeyCap(search) }, { ...parse(search) }, search);
      assert.equal(Object.getPrototypeOf(parseQueryWithoutKeyCap(search)), null);
    }
  });

  it('Express default drops the second period; the installed parser keeps it on req.query', async () => {
    assert.equal((await queryOf(PADDED, false)).period, 'a');
    assert.deepEqual((await queryOf(PADDED, true)).period, ['a', 'b']);
  });
});
