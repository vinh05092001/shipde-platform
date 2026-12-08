import type { NextRequest } from 'next/server';

export function GET(request: NextRequest) {
  const params = new URLSearchParams(request.nextUrl.search);
  params.set('view', 'shipments');
  return new Response(null, { status: 307, headers: { Location: '/?' + params } });
}
