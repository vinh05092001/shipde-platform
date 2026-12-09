import { Suspense } from 'react';
import { SupportList } from '@/features/support';

export default function SupportListPage() {
  return (
    <main className="p-6">
      {/* The list reads its filters from the address. */}
      <Suspense fallback={null}>
        <SupportList />
      </Suspense>
    </main>
  );
}
