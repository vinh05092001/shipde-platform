import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import {
  declaredLength,
  parseScanJson,
  registerReturnScanBodyParser,
  throwScanBodyProblem,
} from './return-scan-body-parser';
import { ReturnScanErrorFilter } from './return-scan-error.filter';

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
    const answer = (headers: Row, chunks: string[] = []) =>
      new Promise<[number, number, string?]>((resolve) => {
        let handler: (req: unknown, res: unknown, next: () => void) => void = () => {};
        registerReturnScanBodyParser({
          use: (_path: string, fn: typeof handler) => (handler = fn),
        });
        const req = Object.assign(new EventEmitter(), { method: 'POST', headers, resume() {} });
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
