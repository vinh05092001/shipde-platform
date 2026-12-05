import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import {
  declaredLength,
  nonIntegerFieldOf,
  parseScanJson,
  registerReturnScanBodyParser,
  throwScanBodyProblem,
} from './return-scan-body-parser';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { ReturnConditionsController } from './return-conditions.controller';
import { ReturnConditionCorrectionsService } from './return-condition-corrections.service';
import { ReturnConditionsService } from './return-conditions.service';
import { ReturnScanErrorFilter } from './return-scan-error.filter';
import { scanInput } from './return-scan-input';
import { ReturnScansController } from './return-scans.controller';
import { ReturnScansService } from './return-scans.service';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const CID = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
type Row = Record<string, any>;

describe('FEAT-RET-02 return scan HTTP edge', () => {
  it('AC-RET-02-04: the body reader refuses what JSON.parse would hide', async () => {
    assert.deepEqual(parseScanJson(Buffer.from('{"waybill":"A","waybill":"B"}')), {
      ok: false,
      problem: 'duplicate_key',
    });
    assert.deepEqual(parseScanJson(Buffer.from('{"waybill":')), {
      ok: false,
      problem: 'invalid_json',
    });
    assert.deepEqual([declaredLength('00'), declaredLength(undefined)], [0, null]);
    assert.ok(Number.isNaN(declaredLength('0x10')) && Number.isNaN(declaredLength('1e3')));
    // D4: the reader never answers. It records the problem and continues, so SessionGuard and
    // PermissionsGuard answer 401/403 first; the controller raises the problem only after them.
    let lastReq: Row = {};
    const answer = (headers: Row, chunks: string[] = []) =>
      new Promise<[number, number, string?]>((resolve) => {
        let handler: (req: unknown, res: unknown, next: () => void) => void = () => {};
        registerReturnScanBodyParser({
          use: (_path: string, fn: typeof handler) => (handler = fn),
        });
        const req = Object.assign(new EventEmitter(), { method: 'POST', headers, resume() {} });
        lastReq = req;
        const res = {
          headersSent: false,
          statusCode: 0,
          setHeader() {},
          end: () => resolve([-1, -1]),
        };
        handler(req, res, () => {
          try {
            throwScanBodyProblem(req as never);
            resolve([0, 0]);
          } catch (e) {
            const error = e as CanonicalApiException;
            resolve([error.getStatus(), 0, error.code]);
          }
        });
        chunks.forEach((c) => req.emit('data', Buffer.from(c)));
        req.emit('end');
      });
    const json = { 'content-type': 'application/json' };
    assert.deepEqual(await answer({ ...json, 'content-length': '5000' }), [
      413,
      0,
      'PAYLOAD_TOO_LARGE',
    ]);
    assert.deepEqual(
      await answer({ ...json, 'transfer-encoding': 'chunked' }, [
        'x'.repeat(3000),
        'x'.repeat(3000),
      ]),
      [413, 0, 'PAYLOAD_TOO_LARGE']
    );
    assert.deepEqual(
      await answer({ 'content-type': 'text/plain', 'content-length': '2' }, ['{}']),
      [415, 0, 'UNSUPPORTED_MEDIA_TYPE']
    );
    // Merge review m2: an oversized non-JSON body is 413 chunked as well as declared (D6).
    assert.deepEqual(
      await answer({ 'content-type': 'text/plain', 'transfer-encoding': 'chunked' }, [
        'x'.repeat(3000),
        'x'.repeat(2000),
      ]),
      [413, 0, 'PAYLOAD_TOO_LARGE']
    );
    assert.deepEqual(await answer({ 'content-type': 'text/plain', 'content-length': '5000' }), [
      413,
      0,
      'PAYLOAD_TOO_LARGE',
    ]);
    assert.deepEqual(await answer({ ...json, 'content-length': '0x2' }, ['{}']), [
      400,
      0,
      'VALIDATION_ERROR',
    ]);
    assert.deepEqual(await answer({ ...json, 'content-length': '11' }, ['{"waybill":']), [
      400,
      0,
      'VALIDATION_ERROR',
    ]);
    assert.deepEqual(await answer({ ...json, 'content-length': '15' }, ['{"a":1,"a":2}']), [
      400,
      0,
      'VALIDATION_ERROR',
    ]);
    assert.deepEqual(await answer({ ...json, 'content-length': '00' }), [0, 0]);
    assert.deepEqual(await answer({ ...json, 'content-length': '2' }, ['{}']), [0, 0]);
    // D2/D4: valid JSON holding a fraction is not the reader's to refuse. It continues to the guards
    // (401/403 come first) and then to the scan validator, which names `waybill` INVALID as before.
    assert.deepEqual(
      await answer({ ...json, 'content-length': '15' }, ['{"waybill":1.5}']),
      [0, 0]
    );
    assert.deepEqual(lastReq.body, { waybill: 1.5 });
    assert.throws(
      () => scanInput(lastReq.body),
      (e: unknown) =>
        e instanceof CanonicalApiException &&
        e.getStatus() === 400 &&
        JSON.stringify(e.fields?.map((f) => [f.field, f.code])) === '[["waybill","INVALID"]]'
    );
    // The noted literal is for routes that need integers (FEAT-RET-03); the scan route ignores it.
    assert.equal(nonIntegerFieldOf(lastReq), 'waybill');
  });

  it('FEAT-RET-03 D2: a fraction is raised by the checklist route after its shop check only', async () => {
    // The reader, as registered, reads each body and notes the literal (it never answers itself).
    const read = (text: string) =>
      new Promise<Row>((resolve) => {
        let handler: (req: unknown, res: unknown, next: () => void) => void = () => {};
        registerReturnScanBodyParser({ use: (_p: string, fn: typeof handler) => (handler = fn) });
        const headers = { 'content-type': 'application/json', 'content-length': `${text.length}` };
        const req = Object.assign(new EventEmitter(), { method: 'POST', headers, resume() {} });
        handler(req, { setHeader() {}, end: () => resolve({ answered: true }) }, () =>
          resolve(req)
        );
        req.emit('data', Buffer.from(text));
        req.emit('end');
      });
    // No database is reachable: a fraction must be refused before any read.
    const db = {} as PrismaService;
    const actorContext = { userId: 'u1', merchantId: 'm1', role: 'OWNER' };
    const rbac = { resolveActorFromSession: async () => actorContext } as unknown as RbacService;
    const res = { headersSent: false, setHeader() {}, end() {} };
    const failure = async (call: () => Promise<unknown>) => {
      try {
        await call();
        return null;
      } catch (e) {
        const x = e as CanonicalApiException;
        return [x.getStatus(), x.code, ...(x.fields ?? []).map((f) => `${f.field}:${f.code}`)];
      }
    };
    const conditions = new ReturnConditionsController(
      rbac,
      new ReturnConditionsService(db, rbac),
      new ReturnConditionCorrectionsService(db, rbac)
    );
    const check = await read(
      '{"package":"INTACT","seal":"INTACT","item":"MATCHES","received_quantity":3.0,"damage":"NONE"}'
    );
    const asShop = (req: Row, merchantId?: string) =>
      Object.assign(req, { merchantId, actorContext, correlationId: CID }) as any;
    // The shop check (after the session guard) answers first; the fraction comes only after it.
    assert.deepEqual(
      await failure(() =>
        conditions.record(asShop(check), res as any, W1, check.body, 'k'.repeat(16))
      ),
      [403, 'FORBIDDEN']
    );
    assert.deepEqual(
      await failure(() =>
        conditions.record(asShop(check, 'm1'), res as any, W1, check.body, 'k'.repeat(16))
      ),
      [400, 'VALIDATION_ERROR', 'received_quantity:NOT_INTEGER']
    );
    // An empty top-level key is still a field name: the fraction under "" is NOT_INTEGER, not a
    // dropped note followed by UNKNOWN_FIELD.
    const empty = await read(
      '{"package":"INTACT","seal":"INTACT","item":"MATCHES","received_quantity":3,"damage":"NONE","":1.5}'
    );
    assert.equal(nonIntegerFieldOf(empty), '');
    assert.deepEqual(
      await failure(() =>
        conditions.record(asShop(empty, 'm1'), res as any, W1, empty.body, 'k'.repeat(16))
      ),
      [400, 'VALIDATION_ERROR', ':NOT_INTEGER']
    );
    // FEAT-RET-02 ignores the note: its own validator names waybill INVALID, as before.
    const scans = new ReturnScansController(rbac, new ReturnScansService(db, rbac));
    const scan = await read('{"waybill":1.5}');
    assert.deepEqual(
      await failure(() => scans.scan(asShop(scan, 'm1'), res as any, scan.body, 'k'.repeat(16))),
      [400, 'VALIDATION_ERROR', 'waybill:INVALID']
    );
  });

  it('AC-RET-02-05: the filter keeps canonical errors, a UUID receipt_id only, and hides the rest', () => {
    const sent: Row[] = [];
    const res = {
      headersSent: false,
      statusCode: 0,
      headers: {} as Record<string, string>,
      setHeader(name: string, value: string) {
        this.headers[name] = value;
      },
      end(text: string) {
        sent.push({ status: this.statusCode, body: JSON.parse(text) });
      },
    };
    const host = {
      switchToHttp: () => ({
        getRequest: () => ({ headers: {}, correlationId: CID }),
        getResponse: () => res,
      }),
    } as unknown as ArgumentsHost;
    const filter = new ReturnScanErrorFilter();
    const extra = (receipt_id: string) =>
      new CanonicalApiException(
        409,
        'RETURN_ALREADY_RECEIVED',
        'x',
        false,
        'OPEN_EXISTING_RECEIPT',
        undefined,
        undefined,
        { receipt_id }
      );
    filter.catch(extra(W1), host);
    filter.catch(extra('0901234567'), host);
    filter.catch(new CanonicalApiException(401, 'SESSION_INVALID', 'x'), host);
    filter.catch(new Error('select * from shipments where phone = 0901234567'), host);
    assert.deepEqual(
      sent.map((s) => [
        s.status,
        s.body.error.code,
        s.body.error.receipt_id ?? s.body.error.next_action,
      ]),
      [
        [409, 'RETURN_ALREADY_RECEIVED', W1],
        [409, 'HTTP_ERROR', undefined],
        [401, 'SESSION_INVALID', 'LOGIN'],
        [503, 'SERVICE_UNAVAILABLE', 'RETRY'],
      ]
    );
    assert.equal(JSON.stringify(sent).includes('0901234567'), false);
    assert.equal(res.headers['Cache-Control'], 'private, no-store');
  });
});
