export function shopSearchFromUrl(params: Pick<URLSearchParams, 'get'>): string {
  return params.get('search') ?? params.get('q') ?? '';
}

export function setShopSearch(params: URLSearchParams, draft: string) {
  const search = draft.trim();
  params.delete('q');
  if (search) params.set('search', search);
  else params.delete('search');
}
