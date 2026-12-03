'use client';

import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { CapabilityEvidencePanel } from '@/features/carriers/capabilities';
import { useAuth } from '@/context/AuthContext';

/** SCR-CAR-01 capability evidence (FEAT-CAR-06 Slice B); the Accounts tab can link here. */
export default function CarrierCapabilitiesPage() {
  const { token, isHydrating, logout } = useAuth();
  return (
    <main className="min-h-screen bg-(--bg-app) py-8 px-4 sm:px-6 lg:px-8">
      <div className="max-w-7xl mx-auto space-y-6">
        <nav aria-label="Đường dẫn" className="flex items-center gap-3 text-sm">
          <Link
            href="/settings/carriers"
            className="inline-flex items-center gap-1.5 text-(--text-muted) hover:text-(--text-primary)"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            <span>Hãng vận chuyển</span>
          </Link>
          <span className="text-(--text-muted)">/</span>
          <span className="font-semibold text-(--text-secondary)">Năng lực tài khoản</span>
        </nav>
        <CapabilityEvidencePanel hydrating={isHydrating} token={token} onSignIn={logout} />
      </div>
    </main>
  );
}
