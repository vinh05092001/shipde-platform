import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { fixture } from './user-export.fixture';

export const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const stored = (n: number, merchant: string, extra: Record<string, unknown> = {}) => ({
  id: ID(n),
  merchant,
  occurred_at: `2026-12-0${n}T00:00:00.000001Z`,
  action: 'USER_UPDATED',
  entity_type: 'User',
  entity_id: ID(5),
  user_id: ID(6),
  // A phone, a reason-like note and a label: none is allowlisted for User, so all stay withheld.
  old_value: { status: 'ACTIVE', phone: '0912345678' },
  new_value: { status: 'DISABLED', note: 'Gọi 0912345678' },
  ...extra,
});

/** An audit reader over the user-export fixture: session, user row, grants and the audit_logs table. */
export function auditFixture(
  permissions = ['audit:view'],
  user: { role?: string; store_scopes?: string[] } = {}
) {
  const f = fixture(permissions);
  const actor = { ...f.actor, sessionId: 's-1', role: user.role ?? 'OWNER' };
  const rows = [stored(1, 'shop-a'), stored(2, 'shop-a'), stored(3, 'shop-b')];
  const queries: { text: string; values: unknown[] }[] = [];
  const keyed = f.db.$queryRaw;
  Object.assign(f.db, {
    deviceSession: {
      findFirst: () => ({
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 86_400_000),
        last_active_at: new Date(),
      }),
    },
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = Prisma.sql(strings, ...values);
      if (!sql.text.includes('audit_logs')) return (keyed as any)(strings, ...values);
      queries.push({ text: sql.text, values: sql.values });
      // The export's own request events are real rows of the log too (D-A4b-6).
      const own = f.audits.map((a, i) =>
        stored(7, a.merchant_id, {
          id: randomUUID(),
          occurred_at: `2026-12-09T00:00:00.00000${i}Z`,
          action: a.action,
          entity_type: a.entity_type,
          entity_id: a.entity_id,
          user_id: a.user_id,
          old_value: null,
          new_value: a.new_value,
        })
      );
      const shopRows = [...rows, ...own]
        .filter((r) => r.merchant === sql.values[0])
        .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
      if (sql.text.includes('count(*)')) return [{ count: BigInt(shopRows.length) }];
      return shopRows.slice(0, Number(sql.values.at(-1)));
    },
  });
  Object.assign(f.db.user, {
    findUnique: () => ({
      status: 'active',
      merchant_id: actor.merchantId,
      role: actor.role,
      store_scopes: user.store_scopes ?? ['*'],
    }),
  });
  Object.assign((f.service as any).rbacService, { getActorPermissions: () => permissions });
  const create = (filters?: Record<string, unknown>) =>
    f.service.createExportJob(
      actor.merchantId,
      actor,
      { resource: 'audit_logs', format: 'csv', filters } as never,
      '127.0.0.1',
      'request'
    );
  const download = (id: string) =>
    f.service.downloadExport(actor.merchantId, actor, id, '127.0.0.1', 'download');
  return { ...f, actor, queries, create, download };
}
