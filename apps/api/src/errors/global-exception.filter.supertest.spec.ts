import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Controller, Get, NotFoundException, type INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthController } from '../auth/auth.controller';
import { AuthService, CanonicalApiException } from '../auth/auth.service';
import { RateLimitService } from '../auth/rate-limit.service';
import { PrismaService } from '../prisma/prisma.service';
import { SessionService } from '../session/session.service';
import { GlobalExceptionFilter } from './global-exception.filter';

@Controller('api/v1/probe')
class ProbeController {
  @Get('crash')
  crash() {
    throw new Error('relation "users" leaked detail for 0912345678');
  }
  @Get('type-error')
  typeError() {
    const missing = undefined as unknown as { value: string };
    return missing.value;
  }
  @Get('canonical')
  canonical() {
    throw new CanonicalApiException(429, 'RATE_LIMITED', 'Chậm lại', true, undefined, undefined, 7);
  }
  @Get('plain-404')
  plain() {
    throw new NotFoundException('Internal lookup table shop_secrets missed');
  }
}

describe('global exception filter (P1-c)', () => {
  let app: INestApplication;
  before(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController, ProbeController],
      providers: [
        { provide: PrismaService, useValue: { user: { findMany: async () => [] } } },
        { provide: RateLimitService, useValue: new RateLimitService() },
        { provide: SessionService, useValue: {} },
        AuthService,
        { provide: APP_FILTER, useClass: GlobalExceptionFilter },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });
  after(() => app.close());
  const http = () => request(app.getHttpServer());

  function assertCanonical(res: request.Response, status: number, code: string) {
    assert.equal(res.status, status, JSON.stringify(res.body));
    assert.equal(res.body.error.code, code);
    assert.equal(typeof res.body.error.message, 'string');
    assert.match(res.body.meta.correlation_id, /^[\w-]{8,128}$/);
    assert.equal(res.headers['x-correlation-id'], res.body.meta.correlation_id);
  }

  it('turns malformed JSON into a canonical 400 without parser text', async () => {
    const res = await http()
      .post('/auth/login')
      .set('content-type', 'application/json')
      .send('{"identifier": "a@b.c", ');
    assertCanonical(res, 400, 'VALIDATION_ERROR');
    assert.doesNotMatch(JSON.stringify(res.body), /JSON|Parse|Unexpected|position/i);
  });

  it('turns a wrongly typed auth field into a canonical 400 via DTO validation', async () => {
    const res = await http().post('/auth/register').send({
      merchant_name: 'Shop',
      full_name: 'Owner',
      email: 1,
      password: 'SecurePassword123!',
      terms_accepted: true,
      terms_version: '2026.1',
    });
    assertCanonical(res, 400, 'VALIDATION_ERROR');
    assert.equal(res.body.error.fields[0].field, 'email');
    assert.equal(res.body.error.fields[0].code, 'INVALID_TYPE');
    assert.doesNotMatch(JSON.stringify(res.body), /trim|is not a function/);
  });

  it('treats a runtime TypeError outside validation as an internal error', async () => {
    const res = await http().get('/api/v1/probe/type-error');
    assertCanonical(res, 500, 'INTERNAL_ERROR');
    assert.doesNotMatch(JSON.stringify(res.body), /reading|undefined/);
  });

  it('answers unknown errors with a generic 500 carrying only the correlation id', async () => {
    const res = await http().get('/api/v1/probe/crash');
    assertCanonical(res, 500, 'INTERNAL_ERROR');
    assert.doesNotMatch(JSON.stringify(res.body), /leaked detail|"users"|0912345678/);
  });

  it('rebuilds framework errors from their status', async () => {
    const unknownRoute = await http().get('/api/v1/nope');
    assertCanonical(unknownRoute, 404, 'NOT_FOUND');
    assert.doesNotMatch(JSON.stringify(unknownRoute.body), /Cannot GET/);
    const plain = await http().get('/api/v1/probe/plain-404');
    assertCanonical(plain, 404, 'NOT_FOUND');
    assert.doesNotMatch(JSON.stringify(plain.body), /shop_secrets/);
  });

  it('keeps the /orders envelope for malformed JSON on order routes', async () => {
    const res = await http()
      .post('/api/v1/orders')
      .set('content-type', 'application/json')
      .send('{"x":');
    assertCanonical(res, 400, 'VALIDATION_ERROR');
    assert.equal(res.body.error.fields[0].code, 'INVALID_JSON');
    assert.equal(res.headers['cache-control'], 'private, no-store');
  });

  it('passes canonical payloads through with Retry-After', async () => {
    const res = await http().get('/api/v1/probe/canonical');
    assert.equal(res.status, 429);
    assert.equal(res.body.error.code, 'RATE_LIMITED');
    assert.equal(res.body.error.message, 'Chậm lại');
    assert.equal(res.headers['retry-after'], '7');
  });
});
