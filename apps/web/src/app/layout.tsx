import type { Metadata } from 'next';
import { Be_Vietnam_Pro, JetBrains_Mono } from 'next/font/google';
import './globals.css';
import { Suspense } from 'react';
import { cookies, headers } from 'next/headers';
import { NuqsAdapter } from 'nuqs/adapters/next/app';
import { AppShell, ShellSkeleton } from '@/components/shell/AppShell';
import { StyleNonce } from '@/components/StyleNonce';

export const metadata: Metadata = {
  title: 'Ship Dễ — Nền Tảng Điều Hành & Kiểm Soát Vận Chuyển',
  description: 'Kiểm soát cước phí, đối soát COD và cứu đơn giao thất bại cho Shop Online',
};

import { AuthProvider } from '@/context/AuthContext';

// Navy theme (FEAT-COM-13): Be Vietnam Pro is drawn for Vietnamese diacritics; JetBrains Mono
// stays for waybill codes and money. next/font self-hosts both, so no Google request at runtime.
const sans = Be_Vietnam_Pro({
  subsets: ['latin', 'vietnamese'],
  weight: ['400', '500', '600', '700'],
  display: 'swap',
  variable: '--font-be-vietnam-pro',
});
const mono = JetBrains_Mono({
  subsets: ['latin', 'vietnamese'],
  weight: ['400', '500', '600', '700'],
  display: 'swap',
  variable: '--font-jetbrains-mono',
});

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const defaultOpen = (await cookies()).get('sidebar_state')?.value !== 'false';
  // proxy.ts puts the per-request policy on the request; its style nonce lets the Radix scroll
  // lock inject its <style> under the production CSP.
  const nonce = /'nonce-([^']+)'/.exec((await headers()).get('content-security-policy') ?? '')?.[1];
  return (
    <html lang="vi" className={`${sans.variable} ${mono.variable}`}>
      <body className="antialiased">
        <StyleNonce nonce={nonce} />
        <NuqsAdapter>
          <AuthProvider>
            <Suspense fallback={<ShellSkeleton />}>
              <AppShell defaultOpen={defaultOpen}>{children}</AppShell>
            </Suspense>
          </AuthProvider>
        </NuqsAdapter>
      </body>
    </html>
  );
}
