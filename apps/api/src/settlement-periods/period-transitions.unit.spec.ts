import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuditPeriod } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { rewritePeriodPath } from './period-body-parser';
import { closeCommand, reopenCommand } from './period-transition-input';
import { PeriodTransitionsService } from './period-transitions.service';
import type { PeriodActor } from './settlement-periods.service';

const id = '0b9f6a52-3c1e-4d7a-9f00-6d1c2a3b4c5d';
const command = 'close-command-0001';
const reopen = { reason_code: 'LATE_CARRIER_DATA', note: 'GHN gửi bảng kê bổ sung' };

function failure(run: () => unknown): { status: number; code: string; field?: string } {
  try {
    run();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return { status: err.getStatus(), code: err.code, field: err.fields?.[0]?.field };
  }
  assert.fail('expected a rejection');
}

test('AC-BAT-03-04 close and reopen commands are strict and never echo values', () => {
  const field = (run: () => unknown) => failure(run).field;
  assert.equal(
    field(() => closeCommand(id, undefined, {})),
    'Idempotency-Key'
  );
  assert.equal(
    field(() => closeCommand(id, 'short', {})),
    'Idempotency-Key'
  );
  assert.equal(
    field(() => closeCommand(id, command, { note: 'SECRET-MARKER' })),
    'note'
  );
  assert.equal(
    field(() => closeCommand(id, command, [])),
    'body'
  );
  assert.equal(
    field(() => reopenCommand(id, command, { ...reopen, reason_code: 'x' })),
    'reason_code'
  );
  assert.equal(
    field(() => reopenCommand(id, command, { reason_code: 'OTHER' })),
    'note'
  );
  assert.equal(
    field(() => reopenCommand(id, command, { ...reopen, note: ' 　 ' })),
    'note'
  );
  assert.equal(
    field(() => reopenCommand(id, command, { ...reopen, note: 'a\u0000b' })),
    'note'
  );
  assert.equal(
    field(() => reopenCommand(id, command, { ...reopen, note: '😀'.repeat(501) })),
    'note'
  );
  assert.equal(
    field(() => reopenCommand(id, command, { ...reopen, '': 1 })),
    ''
  );
  // 500 code points (1000 UTF-16 units) is the limit, not 500 units.
  assert.equal(
    reopenCommand(id, command, { ...reopen, note: '😀'.repeat(500) }).note?.length,
    1000
  );
  // A malformed id is the canonical 404 before the key or body is looked at.
  assert.deepEqual(
    failure(() => reopenCommand('invalid', undefined, null)),
    {
      status: 404,
      code: 'NOT_FOUND',
      field: undefined,
    }
  );
  const a = reopenCommand(id.toUpperCase(), command, reopen);
  assert.equal(a.periodId, id);
  assert.equal(a.hash, reopenCommand(id, command, reopen).hash);
  assert.notEqual(a.hash, reopenCommand(id, command, { ...reopen, note: 'khác' }).hash);
  assert.notEqual(closeCommand(id, command, undefined).hash, a.hash);
});

test('AC-BAT-03-04 an undecodable period id becomes the canonical 404 path', () => {
  assert.equal(
    rewritePeriodPath('/api/v1/audit-periods/%FF/close'),
    '/api/v1/audit-periods/invalid/close'
  );
  assert.equal(
    rewritePeriodPath('/API/V1/audit-periods/%E0%A4%A/reopen/?x=1'),
    '/API/V1/audit-periods/invalid/reopen/?x=1'
  );
  assert.equal(
    rewritePeriodPath(`/api/v1/audit-periods/${id}/close`),
    `/api/v1/audit-periods/${id}/close`
  );
  assert.equal(
    rewritePeriodPath('/api/v1/audit-periods?page=%FF'),
    '/api/v1/audit-periods?page=%FF'
  );
});

const actor = { merchantId: 'm-1', userId: 'u-1' } as PeriodActor;

/**
 * An in-memory period, transition table and audit log behind the service's Prisma calls. `scopes`
 * is the actor's live carrier_account_scopes (an ACCOUNTANT/FINANCE user, all stores and warehouses).
 */
function harness(status: string, perms = ['reconciliation:run_review_audit'], scopes = ['*']) {
  const period = { id, status, closed_at: null, closed_by: null } as unknown as AuditPeriod;
  Object.assign(period, {
    carrier_account_id: id,
    period_start: new Date('2026-11-01'),
    period_end: new Date('2026-11-30'),
    created_by: 'u-0',
    created_at: new Date('2026-11-01T01:00:00Z'),
  });
  const transitions: Record<string, unknown>[] = [];
  const audits: Record<string, unknown>[] = [];
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) =>
      sql[0].includes('statement_timestamp') ? [{ closed_at: new Date() }] : [{ id }],
    $executeRaw: async () => 0,
    auditPeriodTransition: {
      findUnique: async ({ where }: any) =>
        transitions.find(
          (t) => t.idempotency_key === where.merchant_id_idempotency_key.idempotency_key
        ) ?? null,
      create: async ({ data }: any) => (transitions.push(data), { id: `t-${transitions.length}` }),
    },
    user: {
      findFirst: async () => ({
        role: 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
        carrier_account_scopes: scopes,
      }),
    },
    auditPeriod: {
      // Only the carrier-account filter `accountScope` builds for these grants is modelled.
      findFirst: async ({ where }: any) => {
        const ids: string[] | undefined = where.carrier_account?.is?.id?.in;
        const inScope = !ids || ids.includes(period.carrier_account_id);
        return where.id === period.id && inScope ? { id } : null;
      },
      findUniqueOrThrow: async () => ({ ...period }),
      update: async ({ data }: any) => Object.assign(period, data) && { ...period },
    },
    auditLog: { create: async ({ data }: any) => audits.push(data) },
  };
  const db = { $transaction: (fn: (t: unknown) => unknown) => fn(tx) } as unknown as PrismaService;
  const rbac = {
    lockAndAuthorizeActor: async () => ({ permSet: new Set(perms) }),
  } as unknown as RbacService;
  return { service: new PeriodTransitionsService(db, rbac), period, transitions, audits, scopes };
}

async function rejection(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return `${err.getStatus()} ${err.code}`;
  }
  assert.fail('expected a rejection');
}

test('AC-BAT-03-01 close: OPEN becomes CLOSED once, with a masked audit row; a replay returns the first answer', async () => {
  const h = harness('OPEN');
  const cmd = closeCommand(id, command, undefined);
  const first = await h.service.apply(actor, cmd, 'not-a-uuid SECRET-MARKER');
  assert.equal(first.status, 'CLOSED');
  assert.equal(first.closed_by, 'u-1');
  assert.equal(h.audits.length, 1);
  assert.equal(h.audits[0].action, 'settlement_period.closed');
  assert.doesNotMatch(JSON.stringify(h.audits), /SECRET-MARKER/);
  assert.deepEqual(await h.service.apply(actor, cmd, 'c'), first);
  assert.equal(h.transitions.length, 1);
  assert.equal(
    await rejection(h.service.apply(actor, closeCommand(id, `${command}-2`, {}), 'c')),
    '409 PERIOD_CLOSED'
  );
});

test('AC-BAT-03-02 reopen needs the approver grant, a CLOSED period and a fresh key per command', async () => {
  const accountant = harness('CLOSED');
  assert.equal(
    await rejection(accountant.service.apply(actor, reopenCommand(id, command, reopen), 'c')),
    '403 FORBIDDEN'
  );
  const h = harness('CLOSED', ['reconciliation:approve_rate_policy']);
  const opened = await h.service.apply(actor, reopenCommand(id, command, reopen), 'c');
  assert.deepEqual([opened.status, opened.closed_at, opened.closed_by], ['OPEN', null, null]);
  assert.equal(h.transitions[0].note, reopen.note);
  assert.equal((h.audits[0].new_value as { reason_code: string }).reason_code, 'LATE_CARRIER_DATA');
  assert.doesNotMatch(JSON.stringify(h.audits), /bảng kê/);
  const changed = reopenCommand(id, command, { ...reopen, reason_code: 'OTHER' });
  assert.equal(await rejection(h.service.apply(actor, changed, 'c')), '409 IDEMPOTENCY_CONFLICT');
  assert.equal(
    await rejection(h.service.apply(actor, reopenCommand(id, `${command}-2`, reopen), 'c')),
    '409 PERIOD_NOT_CLOSED'
  );
});

test('AC-BAT-03-03 a period outside the actor carrier-account grants is the unknown-period 404, replay included', async () => {
  const otherAccount = '7c2d1e00-5a4b-4c3d-8e2f-1a2b3c4d5e6f';
  const close = harness('OPEN', ['reconciliation:run_review_audit'], [otherAccount]);
  assert.equal(
    await rejection(close.service.apply(actor, closeCommand(id, command, undefined), 'c')),
    '404 NOT_FOUND'
  );
  assert.deepEqual(
    [close.period.status, close.transitions.length, close.audits.length],
    ['OPEN', 0, 0]
  );
  const reopenScoped = harness('CLOSED', ['reconciliation:approve_rate_policy'], [otherAccount]);
  assert.equal(
    await rejection(reopenScoped.service.apply(actor, reopenCommand(id, command, reopen), 'c')),
    '404 NOT_FOUND'
  );
  assert.equal(reopenScoped.period.status, 'CLOSED');
  // A grant narrowed after a close: replaying the same key is the 404, not the stored answer.
  const h = harness('OPEN');
  const cmd = closeCommand(id, command, undefined);
  assert.equal((await h.service.apply(actor, cmd, 'c')).status, 'CLOSED');
  h.scopes.splice(0, h.scopes.length, otherAccount);
  assert.equal(await rejection(h.service.apply(actor, cmd, 'c')), '404 NOT_FOUND');
  assert.equal(h.transitions.length, 1);
});
