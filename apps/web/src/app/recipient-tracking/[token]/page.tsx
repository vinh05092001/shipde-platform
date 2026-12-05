import type { Metadata } from 'next';
import { RecipientTrackingPage } from '@/features/recipient-tracking/RecipientTrackingPage';

export const metadata: Metadata = {
  title: 'Theo dõi vận đơn | Ship Dễ',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const validToken = /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
  return <RecipientTrackingPage key={validToken} token={validToken} />;
}
