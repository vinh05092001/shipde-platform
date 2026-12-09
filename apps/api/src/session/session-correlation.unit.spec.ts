import assert from 'node:assert/strict';
import { it } from 'node:test';
import { SessionController } from './session.controller';
import type { SessionService } from './session.service';

// Delta review P2-3 (task P1-e): /sessions must use the middleware-normalized correlation id.

function controller() {
  const seen: unknown[] = [];
  const record = async (...args: unknown[]) => {
    seen.push(...args);
    return {};
  };
  const service = { list: record, revoke: record, revokeAll: record } as unknown as SessionService;
  return { ctrl: new SessionController(service), seen };
}

const raw = `0912345678 ${'a'.repeat(5000)}`;
const req = {
  userId: 'u',
  merchantId: 'm',
  sessionId: 's',
  headers: { 'x-correlation-id': raw },
  correlationId: '11111111-2222-4333-8444-555555555555',
  socket: { remoteAddress: '127.0.0.1' },
};

it('passes the normalized id, never the raw header, on list, revoke and revoke-all', async () => {
  for (const call of [
    (c: SessionController) => c.list(req),
    (c: SessionController) => c.revoke('00000000-0000-4000-8000-000000000001', req),
    (c: SessionController) => c.revokeAll({} as never, req),
  ]) {
    const { ctrl, seen } = controller();
    await call(ctrl);
    assert.ok(seen.includes(req.correlationId), 'normalized id forwarded');
    assert.equal(
      seen.some((v) => typeof v === 'string' && v.includes('0912345678')),
      false,
      'raw header never forwarded'
    );
  }
});

it('falls back to a fresh id when the middleware did not run', async () => {
  const { ctrl, seen } = controller();
  await ctrl.list({ ...req, correlationId: undefined });
  const id = seen.find((v) => typeof v === 'string' && /^[0-9a-f-]{36}$/.test(v));
  assert.ok(id);
});
