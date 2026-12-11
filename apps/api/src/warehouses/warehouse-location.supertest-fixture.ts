import { strict as assert } from 'node:assert';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';

export async function verifyWarehousePin(
  app: NestExpressApplication,
  prisma: PrismaService,
  warehouseId: string,
  ownerToken: string,
  warehouseToken: string,
  foreignOwnerToken: string
) {
  const path = `/api/v1/warehouses/${warehouseId}`;
  const patch = (token: string) =>
    request(app.getHttpServer()).patch(path).set('Authorization', `Bearer ${token}`);
  const coordinates = { latitude: 10.9701239, longitude: 106.49 };
  const validation = await patch(ownerToken).send({ latitude: 10.97 }).expect(400);
  assert.equal(validation.body.error.code, 'VALIDATION_ERROR');
  await patch(ownerToken).send({ latitude: null, longitude: 106 }).expect(400);
  await patch(ownerToken).send({ latitude: 8, longitude: 119 }).expect(400);
  await patch(warehouseToken).send(coordinates).expect(403);
  await patch(foreignOwnerToken).send(coordinates).expect(404);
  const pinned = await patch(ownerToken).send(coordinates).expect(200);
  assert.equal(pinned.body.data.latitude, 10.970124);
  assert.equal(pinned.body.data.longitude, 106.49);
  assert.equal(pinned.body.data.location_source, 'OWNER_PIN');
  assert.ok(Number.isFinite(Date.parse(pinned.body.data.location_pinned_at)));
  const list = await request(app.getHttpServer())
    .get('/api/v1/warehouses')
    .set('Authorization', `Bearer ${ownerToken}`)
    .expect(200);
  assert.equal(
    list.body.data.find((row: { id: string }) => row.id === warehouseId).latitude,
    10.970124
  );
  const audit = await prisma.auditLog.findFirstOrThrow({
    where: { entity_type: 'warehouse', entity_id: warehouseId, action: 'WAREHOUSE_UPDATED' },
    orderBy: { created_at: 'desc' },
  });
  assert.equal((audit.old_value as { latitude: number | null }).latitude, null);
  assert.equal((audit.new_value as { latitude: number }).latitude, 10.970124);
  const preserved = await patch(ownerToken).send({ cutoff_time: '18:00' }).expect(200);
  assert.equal(preserved.body.data.location_pinned_at, pinned.body.data.location_pinned_at);
  const cleared = await patch(ownerToken).send({ latitude: null, longitude: null }).expect(200);
  for (const field of ['latitude', 'longitude', 'location_source', 'location_pinned_at']) {
    assert.equal(cleared.body.data[field], null);
  }
}
