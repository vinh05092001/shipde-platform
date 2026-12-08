'use client';

import React, { useState } from 'react';
import { SessionsTab } from '@/components/sessions/SessionsTab';

export default function SessionsPage() {
  const [toast, setToast] = useState<string | null>(null);

  const handleToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3000);
  };

  return (
    <div className="relative" data-testid="sessions-page-wrapper">
      <SessionsTab onToast={handleToast} />

      {toast && (
        <div
          role="status"
          data-testid="session-toast"
          className="fixed bottom-4 right-4 bg-slate-800 text-white px-4 py-2 rounded shadow-lg transition-opacity text-xs font-medium"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
