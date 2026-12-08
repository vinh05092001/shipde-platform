import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service';
import { AdminOverviewService } from '../auth/admin-overview';
import { AdminFinanceService } from './admin-finance.service';

// Security review P1-d: admin aggregate reads are bounded in time. The per-admin throttle
// bucket ships with the global API throttle (P0-2).

function recordingDb() {
  const statements: string[] = [];
  const sql = (strings: TemplateStringsArray) => strings.join('?');
  const tx = {
    $executeRaw: async (strings: TemplateStringsArray) => {
      statements.push(sql(strings));
      return 0;
    },
    $executeRawUnsafe: async (text: string) => {
      statements.push(text);
      return 0;
    },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const text = sql(strings);
      statements.push(text);
      return text.includes('transaction_timestamp') ? [{ observed: new Date() }] : [];
    },
    deviceSession: {
      findFirst: async () => ({
        merchant_id: null,
        status: 'ACTIVE',
        is_revoked: false,
        expires_at: new Date(Date.now() + 3_600_000),
        last_active_at: new Date(),
        user: { merchant_id: null, role: 'PLATFORM_ADMIN', status: 'active' },
      }),
    },
    merchant: { groupBy: async () => [], findMany: async () => [] },
    user: { groupBy: async () => [] },
    auditLog: { create: async () => ({}) },
  };
  const db = {
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  } as unknown as PrismaService;
  return { db, statements };
}

it('finance usage preview sets a 5 s statement timeout first and keeps status sargable', async () => {
  const { db, statements } = recordingDb();
  const actor = { userId: 'u', sessionId: 's', sessionTokenHash: 'h' };
  await new AdminFinanceService(db).read(actor, { period: '2026-11' }, false, 'corr');
  assert.match(statements[0], /^SET LOCAL statement_timeout = '5s'$/);
  const usage = statements.find((s) => s.includes('billable_events')) ?? '';
  assert.ok(usage, 'usage query ran');
  assert.doesNotMatch(usage, /lower\(status\)/i);
});

it('admin overview sets a 5 s statement timeout before any read', async () => {
  const { db, statements } = recordingDb();
  await new AdminOverviewService(db).overview(
    { userId: 'u', sessionId: 's' },
    { from: '2026-11-01', to: '2026-11-30' }
  );
  assert.match(statements[0], /^SET LOCAL statement_timeout = '5s'$/);
});
