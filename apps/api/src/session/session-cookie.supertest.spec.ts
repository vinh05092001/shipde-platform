import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthController } from '../auth/auth.controller';
import { AuthService } from '../auth/auth.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { enableWebCors } from '../cors';
import { SessionController } from './session.controller';
import { SessionGuard } from './session.guard';
import { SessionService } from './session.service';

const ORIGIN = 'https://console.example.invalid';
const SID = '6f2bca6c-32df-4677-8a0a-b2a8a4ababe3';

test('trusted browser login issues a session cookie; cookie-authenticated writes require the configured Origin', async () => {
  const token = signAccessToken(
    { sub: 'user', sid: SID, mid: 'shop', role: 'ACCOUNTANT', st: 'active' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    600
  ).token;
  const session = { userId: 'user', merchantId: 'shop', sessionId: SID, userRole: 'ACCOUNTANT' };
  const response = { data: { status: 'AUTHENTICATED', access_token: token, expires_in: 600 } };
  let revoked = 0;
  const module = await Test.createTestingModule({
    controllers: [AuthController, SessionController],
    providers: [
      SessionGuard,
      { provide: AuthService, useValue: { login: async () => response } },
      {
        provide: SessionService,
        useValue: {
          validateSession: async () => session,
          list: async () => ({ data: [] }),
          revoke: async () => {
            revoked++;
            return { session_id: SID, status: 'REVOKED' };
          },
        },
      },
    ],
  }).compile();
  const app = module.createNestApplication({ logger: false });
  try {
    enableWebCors(app, ORIGIN);
    await app.init();
    const http = request(app.getHttpServer());
    const legacy = await http.post('/auth/login').send({}).expect(200);
    assert.equal(legacy.body.data.access_token, token);
    assert.equal(legacy.headers['set-cookie'], undefined);
    const browser = await http.post('/auth/login').set('Origin', ORIGIN).send({}).expect(200);
    assert.equal(browser.headers['access-control-allow-credentials'], 'true');
    assert.equal(browser.headers['access-control-allow-origin'], ORIGIN);
    assert.equal(browser.headers['cache-control'], 'private, no-store');
    const header = browser.headers['set-cookie'][0];
    assert.match(header, /^__Host-shipde_session=/);
    assert.match(header, /; HttpOnly/);
    assert.match(header, /; Secure/);
    assert.match(header, /; SameSite=Lax/);
    assert.match(header, /; Path=\//);
    assert.doesNotMatch(header, /; Domain=/);
    const cookie = header.split(';')[0];
    const path = `/api/v1/sessions/${SID}`;
    await http.get('/api/v1/sessions').set('Cookie', cookie).expect(200);
    await http
      .get('/api/v1/sessions')
      .set('Cookie', cookie)
      .set('Authorization', 'Invalid')
      .expect(401);
    await http.delete(path).set('Cookie', cookie).expect(403);
    await http
      .delete(path)
      .set('Cookie', cookie)
      .set('Origin', 'https://other.example.invalid')
      .expect(403);
    await http
      .delete(path)
      .set('Cookie', cookie)
      .set('Origin', ORIGIN)
      .set('X-ShipDe-Session', 'old-session')
      .expect(401);
    assert.equal(revoked, 0);
    const logout = await http
      .delete(path)
      .set('Cookie', cookie)
      .set('Origin', ORIGIN)
      .set('X-ShipDe-Session', SID)
      .expect(200);
    assert.equal(revoked, 1);
    assert.match(logout.headers['set-cookie'][0], /^__Host-shipde_session=;/);
    assert.match(logout.headers['set-cookie'][0], /; HttpOnly; Secure; SameSite=Lax/);
  } finally {
    await app.close();
  }
});
