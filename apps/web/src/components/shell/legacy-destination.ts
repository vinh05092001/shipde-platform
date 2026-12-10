/**
 * Legacy `/?view=` bookmarks that have a live screen. The prototype Control Tower,
 * shipment list and three-ledger report showed sample figures as if they were the
 * shop's own; their views now open the live overview, the shipment section
 * (waybill lookup) and COD reconciliation dashboard. Signed-in `/` is handled by overview-entry. Query
 * filters survive the move.
 */
export function legacyDestination(view: string, query: URLSearchParams) {
  const params = new URLSearchParams(query);
  let path: string;
  switch (view) {
    case 'dashboard':
      path = '/dashboard';
      break;
    case 'shipments':
      // The shipment section index decides from the session's grants (waybill lookup first).
      path = '/shipments';
      break;
    case 'three_ledgers':
      path = '/reconciliation/cod-dashboard';
      break;
    case 'exceptions':
      path = '/exceptions';
      break;
    case 'reconciliation':
      path = '/reconciliation/audit-dashboard';
      break;
    case 'claims':
      path = '/search';
      params.set('type', 'CASE');
      break;
    case 'settings':
      path = params.get('section') === 'integrations' ? '/settings/carriers' : '/settings/shop';
      params.delete('section');
      break;
    case 'admin_matrix':
      path = '/admin/catalog';
      break;
    case 'admin_unmapped':
      path = '/admin/tracking-status-mappings';
      break;
    default:
      return null;
  }
  params.delete('view');
  return params.size ? path + '?' + params : path;
}

/** Older search results include entity URLs for screens that only exist as subroutes. */
export function consoleResultDestination(item: { type: string; code: string; url: string }) {
  // Only same-origin paths ("/x", never "//host" or "scheme:") are followed.
  if (!/^\/(?![/\\])/.test(item.url)) return '/search?' + new URLSearchParams({ q: item.code });
  if (item.type === 'WAYBILL' && /^\/shipments\/[^/]+$/.test(item.url)) {
    return item.url + '/tracking';
  }
  if (item.type === 'CASE' && /^\/exceptions\/[^/]+$/.test(item.url)) {
    return item.url + '/assignment';
  }
  if (item.type === 'TRANSACTION' && /^\/discrepancies\/[^/]+$/.test(item.url)) {
    return '/search?' + new URLSearchParams({ type: 'TRANSACTION', q: item.code });
  }
  return item.url;
}
