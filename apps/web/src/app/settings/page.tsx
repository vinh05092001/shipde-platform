'use client';

import React from 'react';
import { ShellTargets } from '@/components/shell/AppShell';
import { SettingsMenu, settingsMenu } from '@/components/settings/SettingsFrame';

/** `/settings`: the section list (mobile entry point and the target of "Cài đặt" back links). */
export default function SettingsIndexPage() {
  const targets = React.useContext(ShellTargets);
  return (
    <div className="max-w-xl space-y-4">
      <h1 className="text-2xl font-bold text-slate-900">Cài đặt</h1>
      <div className="rounded-xl border border-slate-200 bg-white p-3">
        <SettingsMenu groups={settingsMenu(targets)} pathname="/settings" />
      </div>
    </div>
  );
}
