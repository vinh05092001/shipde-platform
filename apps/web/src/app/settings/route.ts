import { legacyDestination } from '@/components/shell/legacy-destination';

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  if (query.get('section') !== 'integrations') return new Response(null, { status: 404 });
  const location = legacyDestination('settings', query)!;
  return new Response(null, { status: 307, headers: { Location: location } });
}
