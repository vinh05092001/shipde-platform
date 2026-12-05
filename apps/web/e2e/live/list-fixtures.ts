import { randomUUID } from 'node:crypto';
import { createUser, prisma } from './live-stack';

export type ListKey = 'users' | 'branches' | 'warehouses';

function fixtureRow(number: number, id: string = randomUUID()) {
  const suffix = String(number).padStart(3, '0');
  return {
    id,
    name: `AC11 ${suffix}`,
    code: `AC11-${suffix}`,
    created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, number)),
    inactive: number % 4 === 0,
  };
}

export async function seedList(key: ListKey) {
  const actor = await createUser(key === 'users' ? 'OWNER' : 'OPS_CSKH');
  const foreign = await createUser('WAREHOUSE');
  const rows = Array.from({ length: 200 }, (_, index) =>
    fixtureRow(index + 1, key === 'users' && index === 0 ? actor.id : undefined)
  );
  const merchant_id = actor.merchant_id!;
  if (key === 'users') {
    // The owner counts as one of the 200. Newest first is the default Users order.
    const [first, ...rest] = rows;
    await prisma.user.update({
      where: { id: actor.id },
      data: { full_name: first.name, created_at: first.created_at },
    });
    await prisma.user.createMany({
      data: rest.map((row, i) => ({
        merchant_id,
        id: row.id,
        full_name: row.name,
        created_at: row.created_at,
        role: i % 2 === 0 ? 'WAREHOUSE' : 'OPS_CSKH',
        status: row.inactive ? 'suspended' : 'active',
        password_hash: 'unused',
      })),
    });
    await prisma.user.update({
      where: { id: foreign.id },
      data: { full_name: rows[195].name, status: 'suspended' },
    });
    return { actor, rows };
  }

  // One same-shop row outside the actor's scope, and a foreign row with an allowed code.
  const outside = fixtureRow(204);
  const locations = [
    ...[...rows, outside].map((row) => ({ ...row, merchant_id })),
    { ...rows[195], id: randomUUID(), merchant_id: foreign.merchant_id! },
  ].map(({ inactive, ...row }) => ({ ...row, status: inactive ? 'inactive' : 'active' }));
  const scopes = rows.map((row, i) => (i % 2 === 0 ? row.id : row.code));
  if (key === 'branches') {
    await prisma.branch.createMany({
      data: locations.map((row) => ({ ...row, status: row.status.toUpperCase() })),
    });
    await prisma.user.update({ where: { id: actor.id }, data: { store_scopes: scopes } });
  } else {
    await prisma.warehouse.createMany({
      data: locations.map((row) => ({
        ...row,
        contact_name: 'Fixture',
        contact_phone: '0000000000',
        address_line: 'Fixture',
        district: 'Fixture',
        city: 'Fixture',
        address_json: {},
      })),
    });
    await prisma.user.update({ where: { id: actor.id }, data: { warehouse_scopes: scopes } });
  }
  return { actor, rows };
}
