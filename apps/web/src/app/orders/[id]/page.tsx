import { SourceOrderDetailLoader } from '@/features/orders/source-order';

export default async function SourceOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main className="p-6 flex flex-col gap-4">
      <h1 className="text-lg font-semibold text-[var(--text-primary)]">Đơn nguồn</h1>
      <SourceOrderDetailLoader orderId={id} />
    </main>
  );
}
