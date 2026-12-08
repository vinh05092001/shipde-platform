import type { ReactNode } from 'react';
import { SettingsFrame } from '@/components/settings/SettingsFrame';

export default function SessionsLayout({ children }: { children: ReactNode }) {
  return <SettingsFrame>{children}</SettingsFrame>;
}
