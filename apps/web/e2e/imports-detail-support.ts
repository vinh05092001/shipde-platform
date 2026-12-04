import type { Page } from '@playwright/test';
import { API_PREFIX, type Fulfill } from './imports-support';

// Slice B1c: GET /imports/{id} (detail) and GET /imports/{id}/rows (row results).
export const rowsEnvelope = (
  rows: Record<string, unknown>[],
  total = rows.length,
  page = 1,
  correlationId = 'corr-rows'
) => ({
  success: true,
  data: rows,
  meta: { correlation_id: correlationId, total, page, limit: 50 },
});

/** One ImportRowResult; raw_data carries a marker that must never be rendered. */
export function makeRow(rowNumber: number, status: string, issues: unknown[] = []) {
  const hex = rowNumber.toString(16).padStart(12, '0');
  return {
    id: `33333333-3333-4333-8333-${hex}`,
    import_id: '11111111-1111-4111-8111-111111111111',
    row_number: rowNumber,
    raw_data: { code: 'RAW_CELL_MARKER', name: 'RAW_CELL_MARKER' },
    normalized_data: { code: 'RAW_CELL_MARKER' },
    status,
    scope_identifier: null,
    issues,
    created_at: '2026-12-02T09:31:00.000Z',
  };
}

/** Routes GET /imports/{id} to `answer`, recording each request's bearer token. */
export async function stubDetail(
  page: Page,
  id: string,
  answer: (call: number) => Fulfill | Promise<Fulfill>
): Promise<string[]> {
  const tokens: string[] = [];
  await page.route(`${API_PREFIX}/${id}`, async (route) => {
    tokens.push(route.request().headers().authorization ?? '');
    await route.fulfill(await answer(tokens.length));
  });
  return tokens;
}

/** Routes GET /imports/{id}/rows to `answer` with the parsed query, recording every query. */
export async function stubRows(
  page: Page,
  id: string,
  answer: (query: URLSearchParams) => Fulfill | Promise<Fulfill>
): Promise<string[]> {
  const queries: string[] = [];
  await page.route(new RegExp(`/api/v1/imports/${id}/rows\?`), async (route) => {
    const query = new URL(route.request().url()).searchParams;
    queries.push(query.toString());
    await route.fulfill(await answer(query));
  });
  return queries;
}
