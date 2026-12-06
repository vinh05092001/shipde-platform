import { SupportAuditLogPanel } from '@/features/support-audit-log/SupportAuditLogPanel';

export default async function AdminShopAuditLogsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <SupportAuditLogPanel merchantId={id} />;
}
