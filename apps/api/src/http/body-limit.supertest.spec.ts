import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { HttpAdapterHost } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { applyBodyParsers, DEFAULT_JSON_BODY_LIMIT_BYTES } from '../body-parsers';
import { parseFileIngestBatch } from '../orders/ingest-file-input';
import { isValidRow, parseIngestBatch } from '../orders/ingest-input';
import { OrderBodyErrorFilter } from '../orders/order-error.filter';

// Security review 0912 input finding 1: the attachment limit (about 13.4 MB) used to be the global
// JSON limit, so even unauthenticated /auth/* routes buffered multi-megabyte bodies.
const ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MB = 1024 * 1024;

const json = (bytes: number) => JSON.stringify({ pad: 'x'.repeat(bytes) });
const INGEST = '/api/v1/orders/ingestions';

function orderBatch(fromFile: boolean) {
  return {
    source_system: 'SAPO',
    ...(fromFile && { raw_import_id: '00000000-0000-4000-8000-000000000001' }),
    orders: Array.from({ length: 100 }, (_, i) => ({
      external_order_id: `test-${i}`,
      ...(fromFile && { source_row: i + 1 }),
      order: {
        source_order_code: `TEST-${i}`,
        warehouse_id: '00000000-0000-4000-8000-000000000002',
        recipient: { name: 'Test recipient', phone: '0000000000' },
        address: {
          line1: 'Test street',
          ward: 'Test ward',
          district: 'Test district',
          province: 'Test province',
        },
        items: [{ name: 'Test item', quantity: 1 }],
        parcels: [{ weight_gram: 100, declared_value_vnd: 0 }],
        fee_payer: 'SHOP',
        expected_cod_vnd: 0,
        note: 'đ'.repeat(500),
      },
    })),
  };
}

describe('global request body limit', () => {
  let app: NestExpressApplication;

  before(async () => {
    const fixture = await Test.createTestingModule({}).compile();
    app = fixture.createNestApplication<NestExpressApplication>({ logger: false });
    app.useGlobalFilters(new OrderBodyErrorFilter(app.get(HttpAdapterHost)));
    applyBodyParsers(app, ATTACHMENT_BYTES);
    const echo = (req: any, res: any) =>
      res.status(200).json({ bytes: JSON.stringify(req.body ?? {}).length });
    const http = app.getHttpAdapter().getInstance();
    http.post('/auth/login', echo);
    http.post('/api/v1/attachments/upload', echo);
    for (const [path, parse] of [
      [INGEST, parseIngestBatch],
      [`${INGEST}/files`, parseFileIngestBatch],
    ] as const) {
      http.post(path, (req, res) =>
        res.json({ validRows: parse(req.body).rows.filter(isValidRow).length })
      );
    }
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

  for (const fromFile of [false, true]) {
    const path = fromFile ? `${INGEST}/files` : INGEST;
    it(`accepts 100 valid OMS rows above 100 KiB on POST ${path}`, async () => {
      const batch = orderBatch(fromFile);
      assert.ok(Buffer.byteLength(JSON.stringify(batch)) > DEFAULT_JSON_BODY_LIMIT_BYTES);
      const res = await request(app.getHttpServer()).post(path).send(batch);
      assert.equal(res.status, 200);
      assert.equal(res.body.validRows, 100);
    });
  }

  it('rejects an oversized ingestion and preserves its canonical errors', async () => {
    const server = app.getHttpServer();
    const large = await request(server)
      .post(INGEST)
      .type('json')
      .send(json(12 * MB));
    assert.equal(large.status, 413);
    assert.equal(large.body.error.code, 'PAYLOAD_TOO_LARGE');
    const charset = await request(server)
      .post(INGEST)
      .set('Content-Type', 'application/json; charset=latin1')
      .send('{}');
    assert.equal(charset.status, 415);
    assert.equal(charset.body.error.code, 'UNSUPPORTED_MEDIA_TYPE');
  });

  it('keeps the default on ingestion reads and nested paths', async () => {
    const server = app.getHttpServer();
    const body = json(DEFAULT_JSON_BODY_LIMIT_BYTES);
    await request(server).get(INGEST).type('json').send(body).expect(413);
    await request(server).post(`${INGEST}/files/extra`).type('json').send(body).expect(413);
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
