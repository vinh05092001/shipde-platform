import { sessionFetch as fetch } from '@/lib/session-transport';
import { API_BASE, isRecord } from './exceptions-api';

export interface Assignee {
  id: string;
  name: string;
}

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/** D27: ExceptionAssigneesResponse exactly (closed, at most 500 rows of id and display name). */
export function decodeAssignees(body: unknown): Assignee[] | null {
  if (!isRecord(body) || !Array.isArray(body.data) || body.data.length > 500) return null;
  const out: Assignee[] = [];
  for (const row of body.data) {
    if (!isRecord(row) || Object.keys(row).length !== 2) return null;
    const { id, display_name: name } = row;
    if (typeof id !== 'string' || !UUID.test(id)) return null;
    if (typeof name !== 'string' || name.length < 1 || name.length > 255) return null;
    out.push({ id: id.toLowerCase(), name });
  }
  return out;
}

/**
 * The shop's possible case owners for the owner filter (GET /api/v1/exceptions/assignees).
 * Optional like the warehouse names: any failure is null and the screen falls back to a typed id.
 * Read to the end, never cancelled; the caller drops a stale answer.
 */
export async function fetchAssignees(token: string): Promise<Assignee[] | null> {
  try {
    const response = await fetch(`${API_BASE}/api/v1/exceptions/assignees`, {
      cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
    if (response.status !== 200) return null;
    return decodeAssignees(await response.json().catch(() => null));
  } catch {
    return null;
  }
}
