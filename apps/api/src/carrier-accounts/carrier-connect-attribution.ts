import type { Prisma } from '@prisma/client';
import { uuid } from './carrier-account-input';

export function supportStaffLabel(staffId: string | null) {
  const label = 'Nhân viên hỗ trợ ShipDe';
  return staffId && uuid.test(staffId) ? `${label} · ${staffId.slice(-8)}` : label;
}

export async function carrierConnectAttributions(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  ids: string[]
) {
  const result = new Map<string, { staff_name: string | null; connected_at: string }>();
  if (!ids.length) return result;
  const rows = await tx.auditLog.findMany({
    where: {
      merchant_id,
      action: 'carrier.connect.accepted',
      entity_type: 'carrier_account',
      entity_id: { in: ids },
    },
    select: { entity_id: true, actor: true, new_value: true, created_at: true },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
  });
  for (const row of rows) {
    const v = row.new_value;
    if (
      !v ||
      typeof v !== 'object' ||
      Array.isArray(v) ||
      v.on_behalf_shop_id !== merchant_id ||
      typeof v.support_grant_id !== 'string' ||
      result.has(row.entity_id)
    )
      continue;
    // Earlier audit snapshots could contain a name from the staff member's personal profile.
    result.set(row.entity_id, {
      staff_name: supportStaffLabel(row.actor),
      connected_at: row.created_at.toISOString(),
    });
  }
  return result;
}
