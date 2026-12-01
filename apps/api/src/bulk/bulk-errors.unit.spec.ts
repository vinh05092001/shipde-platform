import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HttpException, UnauthorizedException, type ArgumentsHost } from '@nestjs/common';
import { EXCEPTION_FILTERS_METADATA, FILTER_CATCH_EXCEPTIONS } from '@nestjs/common/constants';
import { CanonicalApiException } from '../auth/auth.service';
import { BulkController } from './bulk.controller';

type Filter = { catch(exception: HttpException, host: ArgumentsHost): void };

function respond(filter: Filter, exception: HttpException) {
  const headers: Record<string, string> = { 'x-correlation-id': 'corr-bulk-1' };
  const res = {
    statusCode: 0,
    body: undefined as any,
    setHeader: (name: string, value: string) => (headers[name.toLowerCase()] = value),
    getHeader: (name: string) => headers[name.toLowerCase()],
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  const req = { correlationId: 'corr-bulk-1', headers: {} };
  const http = { getRequest: () => req, getResponse: () => res, getNext: () => undefined };
  filter.catch(exception, { switchToHttp: () => http } as unknown as ArgumentsHost);
  return { res, headers };
}

test('request-level errors carry meta.correlation_id matching the response header', () => {
  const [FilterType] = Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, BulkController);
  const caught: Function[] = Reflect.getMetadata(FILTER_CATCH_EXCEPTIONS, FilterType) ?? [];
  const errors: [HttpException, string][] = [
    [new CanonicalApiException(400, 'VALIDATION_ERROR', 'invalid'), 'VALIDATION_ERROR'],
    [new UnauthorizedException({ error: { code: 'UNAUTHENTICATED' } }), 'UNAUTHENTICATED'],
    [new CanonicalApiException(403, 'FORBIDDEN', 'denied'), 'FORBIDDEN'],
    [new CanonicalApiException(409, 'IDEMPOTENCY_CONFLICT', 'conflict'), 'IDEMPOTENCY_CONFLICT'],
  ];
  for (const [exception, code] of errors) {
    assert.ok(caught.length === 0 || caught.some((type) => exception instanceof type));
    const { res, headers } = respond(new FilterType(), exception);
    assert.equal(res.statusCode, exception.getStatus());
    assert.equal(res.body.error.code, code);
    assert.equal(res.body.meta.correlation_id, headers['x-correlation-id']);
  }
});
