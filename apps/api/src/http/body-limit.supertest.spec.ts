import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { applyBodyParsers, DEFAULT_JSON_BODY_LIMIT_BYTES } from '../body-parsers';

// Security review 0912 input finding 1: the attachment limit (about 13.4 MB) used to be the global
// JSON limit, so even unauthenticated /auth/* routes buffered multi-megabyte bodies.
const ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MB = 1024 * 1024;

const json = (bytes: number) => JSON.stringify({ pad: 'x'.repeat(bytes) });

describe('global request body limit', () => {
  let app: NestExpressApplication;

  before(async () => {
    const fixture = await Test.createTestingModule({}).compile();
    app = fixture.createNestApplication<NestExpressApplication>({ logger: false });
    applyBodyParsers(app, ATTACHMENT_BYTES);
    const echo = (req: any, res: any) =>
      res.status(200).json({ bytes: JSON.stringify(req.body ?? {}).length });
    const http = app.getHttpAdapter();
    http.post('/auth/login', echo);
    http.post('/api/v1/attachments/upload', echo);
    await app.init();
  });

  after(() => app?.close());

  it('defaults to 100 KiB', () => {
    assert.equal(DEFAULT_JSON_BODY_LIMIT_BYTES, 100 * 1024);
  });

  it('answers 413 to a 1 MB JSON body on /auth/login', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send(json(MB));
    assert.equal(res.status, 413);
  });

  it('answers 413 to a 1 MB urlencoded body on /auth/login', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send(`pad=${'x'.repeat(MB)}`);
    assert.equal(res.status, 413);
  });

  it('still accepts an ordinary JSON body', async () => {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send(json(50 * 1024));
    assert.equal(res.status, 200);
  });

  it('keeps the large limit on the attachment upload route', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/attachments/upload')
      .set('Content-Type', 'application/json')
      .send(json(MB));
    assert.equal(res.status, 200);
    assert.ok(res.body.bytes > MB);
  });
});

describe('configured body limit', () => {
  let app: NestExpressApplication;

  before(async () => {
    const fixture = await Test.createTestingModule({}).compile();
    app = fixture.createNestApplication<NestExpressApplication>({ logger: false });
    applyBodyParsers(app, ATTACHMENT_BYTES, undefined, 2 * 1024);
    app.getHttpAdapter().post('/auth/login', (_req: any, res: any) => res.status(200).json({}));
    await app.init();
  });

  after(() => app?.close());

  it('uses API_JSON_BODY_LIMIT_BYTES from config', async () => {
    const server = app.getHttpServer();
    const small = await request(server)
      .post('/auth/login')
      .send({ pad: 'x'.repeat(1024) });
    assert.equal(small.status, 200);
    const big = await request(server)
      .post('/auth/login')
      .send({ pad: 'x'.repeat(4 * 1024) });
    assert.equal(big.status, 413);
  });
});
