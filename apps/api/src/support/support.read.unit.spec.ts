import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service';

test('AC-SUP-05: a foreign ticket is indistinguishable from a missing ticket and the denial is audited', async () => {
  const { SupportReadService } = await import('./support.read.service');
  const actor = { merchantId: randomUUID(), userId: randomUUID() };
  const ticket = { id: randomUUID(), merchant_id: randomUUID(), description: 'Private thread' };
  const correlationId = randomUUID();
  const audit: { merchant_id: string; user_id: string; entity_id: string }[] = [];
  const db = {
    supportRequest: {
      findFirst: async ({ where }: { where: { id: string; merchant_id?: string } }) =>
        where.id === ticket.id && (!where.merchant_id || where.merchant_id === ticket.merchant_id)
          ? ticket
          : null,
    },
    auditLog: { create: async ({ data }: { data: (typeof audit)[number] }) => audit.push(data) },
  };
  const service = new SupportReadService(db as unknown as PrismaService);
  for (const id of [ticket.id, randomUUID()]) {
    await assert.rejects(service.detail(actor, id, correlationId), {
      code: 'RESOURCE_NOT_FOUND',
      status: 404,
    });
    const denied = audit.at(-1);
    assert.equal(denied?.entity_id, id);
    assert.equal(denied?.merchant_id, actor.merchantId);
    assert.equal(denied?.user_id, actor.userId);
  }
  assert.equal(audit.length, 2);
  assert.ok(!JSON.stringify(audit).includes(ticket.description));
});
