import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HEADERS_METADATA } from '@nestjs/common/constants';
import { SessionController } from './session.controller';

describe('SessionController Cache-Control origin hardening (FEAT-AUTH-06)', () => {
  for (const method of ['list', 'revoke', 'revokeAll', 'heartbeat'] as const) {
    it(`sets Cache-Control: private, no-store on ${method}`, () => {
      const headers = Reflect.getMetadata(HEADERS_METADATA, SessionController.prototype[method]) as
        | Array<{ name: string; value: string }>
        | undefined;

      assert.ok(Array.isArray(headers), `Expected @Header metadata on SessionController.${method}`);
      assert.ok(
        headers.some(
          (h) =>
            h.name.toLowerCase() === 'cache-control' &&
            h.value.toLowerCase() === 'private, no-store'
        ),
        `Expected Cache-Control: private, no-store on SessionController.${method}`
      );
    });
  }
});
