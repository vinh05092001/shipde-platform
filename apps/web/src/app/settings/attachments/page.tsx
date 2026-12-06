import React from 'react';
import { ReturnEvidenceListPanel } from '@/features/return-evidence/ReturnEvidenceListPanel';
import { ReturnEvidencePanel } from '@/features/return-evidence/ReturnEvidencePanel';

export default function AttachmentsSettingsPage() {
  return (
    <main className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6">
      <h1 className="text-2xl font-bold">Tệp đính kèm</h1>
      <ReturnEvidenceListPanel />
      <ReturnEvidencePanel />
    </main>
  );
}
