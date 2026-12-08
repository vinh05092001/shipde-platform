import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { RateLimitService } from './rate-limit.service';
import { PrismaService } from '../prisma/prisma.service';
import { SessionService } from '../session/session.service';
import { configureTrustedProxies } from '../utils/ip.util';

/**
 * P0-1: behind the edge every request reaches Nest from the same proxy socket. The login IP bucket
 * must follow the client address the trusted proxy resolved, and must ignore headers a client sets.
 */
describe('login IP bucket follows the trusted client address (P0-1)', () => {
  let app: INestApplication;
  const limits = new RateLimitService();

  before(async () => {
    const prisma = {
      user: { findFirst: async () => null },
      auditLog: { create: async () => ({}) },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: RateLimitService, useValue: limits },
        { provide: SessionService, useValue: {} },
        AuthService,
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  after(() => app.close());
  afterEach(() => {
    limits.clear();
    configureTrustedProxies();
  });

  const login = (headers: Record<string, string>) =>
    request(app.getHttpServer())
      .post('/auth/login')
      .set(headers)
      .send({ identifier: `user${Math.random()}@example.test`, password: 'wrong-password' });

  it('gives two clients behind the trusted proxy separate buckets', async () => {
    for (let i = 0; i < 10; i++) {
      assert.equal((await login({ 'x-real-ip': '198.51.100.10' })).status, 401);
    }
    const blocked = await login({ 'x-real-ip': '198.51.100.10' });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error.code, 'RATE_LIMITED');
    assert.ok(Number(blocked.headers['retry-after']) >= 1);
    assert.equal((await login({ 'x-real-ip': '198.51.100.11' })).status, 401);
  });

  it('ignores spoofed client headers when the peer is not a trusted proxy', async () => {
    configureTrustedProxies(['10.0.0.0/8']);
    for (let i = 0; i < 10; i++) {
      const spoof = `203.0.113.${i + 1}`;
      assert.equal((await login({ 'x-real-ip': spoof, 'x-forwarded-for': spoof })).status, 401);
    }
    const blocked = await login({ 'x-real-ip': '203.0.113.99', 'x-forwarded-for': '203.0.113.99' });
    assert.equal(blocked.status, 429);
  });
});
