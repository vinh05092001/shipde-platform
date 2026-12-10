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
    <div className="console-page md:px-6!" data-testid="sessions-page-wrapper">
      <SessionsTab onToast={handleToast} />

      {toast && (
        <div
          role="status"
          data-testid="session-toast"
          className="fixed bottom-4 right-4 left-4 z-50 rounded-lg border border-(--border-card) bg-card px-4 py-3 text-sm text-foreground shadow-lg sm:left-auto"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
