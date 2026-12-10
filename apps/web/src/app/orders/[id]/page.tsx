import { notFound } from 'next/navigation';
import { SourceOrderDetailLoader } from '@/features/orders/source-order';

export default async function SourceOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Only UUIDs name order resources. Other paths under /orders keep the shared 404.
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) notFound();
  return (
    <main className="console-page md:p-6!">
      <SourceOrderDetailLoader orderId={id} />
    </main>
  );
}
