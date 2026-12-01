import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { RoleEnum, SessionStatusEnum } from '@prisma/client';
import { signAccessToken, resolveAccessTokenSecret } from '../auth/token.util';
import { withApiFixture } from './notifications.supertest-support.spec';

/**
 * FEAT-COM-09 API: revoked, expired and setup-only sessions are refused (TEST-COM-09-09).
 */

test('TEST-COM-09-09: a revoked session is refused', () =>
  withApiFixture(async ({ app, prisma, ops1Token, ops1Hash }) => {
    // 4. TEST-COM-09-09: Revoked session denied with 401 without leakage
    await prisma.deviceSession.updateMany({
      where: { session_token_hash: ops1Hash },
      data: { status: SessionStatusEnum.REVOKED },
    });
    const revokedRes = await request(app.getHttpServer())
      .get('/api/v1/notifications/unread-count')
      .set('Authorization', `Bearer ${ops1Token}`);
    assert.equal(revokedRes.status, 401);
  }));

test('TEST-COM-09-09: expired and setup-only sessions get no data and change nothing', () =>
  withApiFixture(async ({ app, prisma, makeToken, m1, owner1, nMedium }) => {
    // Expired session -> 401; setup-only token -> 403 on every recipient endpoint. Neither returns data.
    const { token: expiredToken, tokenHash: expiredHash } = await makeToken(
      owner1.id,
      m1.id,
      RoleEnum.OWNER
    );
    await prisma.deviceSession.updateMany({
      where: { session_token_hash: expiredHash },
      data: { expires_at: new Date(Date.now() - 60_000) },
    });
    const { token: setupToken } = signAccessToken(
      {
        sub: owner1.id,
        sid: randomUUID(),
        mid: m1.id,
        role: RoleEnum.OWNER,
        st: 'ACTIVE',
        scope: 'setup',
      },
      resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
      43200
    );
    for (const [deniedToken, status] of [
      [expiredToken, 401],
      [setupToken, 403],
    ] as const) {
      for (const [method, path] of [
        ['get', '/api/v1/notifications'],
        ['get', '/api/v1/notifications/unread-count'],
        ['post', `/api/v1/notifications/${nMedium.id}/read`],
        ['post', '/api/v1/notifications/read-all'],
      ] as const) {
        const denied = await request(app.getHttpServer())
          [method](path)
          .set('Authorization', `Bearer ${deniedToken}`);
        assert.equal(denied.status, status, `${method} ${path}`);
        assert.equal(denied.body.data, undefined, `${method} ${path} must not return data`);
      }
    }
    const untouched = await prisma.notification.findUniqueOrThrow({ where: { id: nMedium.id } });
    assert.equal(untouched.read_at, null, 'Denied sessions must not change read state');
  }));
