import { PrismaClient } from '@prisma/client';
import { expect, test } from 'bun:test';
import { createLocalTestDatabase } from '../../packages/testkit/src/database';
import { importWardPoints } from './import';

test('upserts a matched ward, preserves identical imports and refuses a different reference', async () => {
  const database = await createLocalTestDatabase(PrismaClient, {
    TEST_DB: 'local',
    NODE_ENV: 'test',
  });
  try {
    const { prisma } = database;
    const version = await prisma.addressReferenceVersion.create({
      data: {
        id: crypto.randomUUID(),
        label: 'v5.2.0+aaaaaaaaaaaa',
        source: 'address-fixture',
        dataset_version: 'v5.2.0-fixture',
        sha256: 'a'.repeat(64),
        province_count: 1,
        district_count: 0,
        ward_count: 1,
        status: 'ACTIVE',
        activated_at: new Date(),
        imported_by: 'fixture',
      },
    });
    await prisma.addressReferenceUnit.createMany({
      data: [
        {
          version_id: version.id,
          code: '01',
          level: 'PROVINCE',
          name: 'Hà Nội',
          unit_type: 'Thành phố',
          aliases: [],
        },
        {
          version_id: version.id,
          code: '00004',
          parent_code: '01',
          level: 'WARD',
          name: 'Ba Đình',
          unit_type: 'Phường',
          aliases: [],
        },
      ],
    });
    const row = {
      id: '00004',
      level: 2,
      code: { id: '00004' },
      geo: { lat: '21.04', lon: '105.836' },
    };
    await expect(importWardPoints(prisma, [row], 'rev-1', 'not-active')).rejects.toThrow(
      'ACTIVE_REFERENCE_NOT_FOUND'
    );
    const first = await importWardPoints(prisma, [row], 'rev-1', version.label);
    expect(first).toMatchObject({
      matched: 1,
      changed: 1,
      unmatched: [],
      missingCodes: [],
      missingCoordinates: [],
    });
    const stored = await prisma.wardReferencePoint.findUniqueOrThrow({
      where: { ward_code: '00004' },
    });
    expect(stored.source).toBe('Open Admin Data');
    expect(stored.license).toBe('CC BY 4.0');
    expect(stored.latitude.toString()).toBe('21.04');
    expect(stored.longitude.toString()).toBe('105.836');

    const replay = await importWardPoints(prisma, [row], 'rev-1', version.label);
    expect(replay.changed).toBe(0);
    expect(
      await prisma.wardReferencePoint.findUniqueOrThrow({ where: { ward_code: '00004' } })
    ).toEqual(stored);
    const updated = await importWardPoints(
      prisma,
      [{ ...row, geo: { ...row.geo, lat: '21.05' } }],
      'rev-2',
      version.label
    );
    expect(updated.changed).toBe(1);
    const latest = await prisma.wardReferencePoint.findUniqueOrThrow({
      where: { ward_code: '00004' },
    });
    expect(latest.latitude.toString()).toBe('21.05');
    expect(latest.dataset_version).toBe('rev-2');
  } finally {
    await database.close();
  }
}, 20_000);
