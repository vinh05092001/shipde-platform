import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import type { RbacService } from '../rbac/rbac.service';
import { SupportController } from './support.controller';
import type { SupportCreateService } from './support.create.service';
import type { SupportReadService } from './support.read.service';

test('AC-SUP-01: POST submits the ticket under the session actor and returns its receipt', async (t) => {
  const session = {
    merchantId: randomUUID(),
    userId: randomUUID(),
    sessionId: randomUUID(),
    correlationId: randomUUID(),
  };
  const actor = { ...session, role: 'OWNER' };
  const resolveActorFromSession = t.mock.fn(async (_session: typeof session) => actor);
  const receipt = { data: { id: randomUUID() } };
  const create = t.mock.fn<SupportCreateService['create']>(async () => receipt);
  const controller = new SupportController(
    { resolveActorFromSession } as unknown as RbacService,
    {} as SupportReadService,
    { create } as unknown as SupportCreateService
  );
  const body = { subject: 'Order question', description: 'Please check the order status.' };
  const key = randomUUID();

  assert.equal(typeof controller.create, 'function', 'missing support create handler');
  assert.equal(Reflect.getMetadata(PATH_METADATA, SupportController), 'api/v1/support/requests');
  assert.equal(Reflect.getMetadata(PATH_METADATA, controller.create), '/');
  assert.equal(Reflect.getMetadata(METHOD_METADATA, controller.create), RequestMethod.POST);
  assert.deepEqual(await controller.create(session, body, key), receipt);
  assert.deepEqual(
    resolveActorFromSession.mock.calls.map((call) => call.arguments),
    [[session]]
  );
  assert.deepEqual(
    create.mock.calls.map((call) => call.arguments),
    [[actor, body, key, session.correlationId]]
  );
});
