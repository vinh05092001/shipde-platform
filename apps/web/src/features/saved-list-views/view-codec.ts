import type { SavedListView } from '@shipde/contracts';

export type ListView<Query, Column extends string> = Pick<SavedListView, 'id' | 'name'> & {
  query: Query;
  columns: Column[];
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createViewDecoder<Query, Column extends string>(
  listKey: SavedListView['list_key'],
  labels: Record<Column, string>,
  readQuery: (query: unknown) => Query | null
) {
  const isColumn = (value: unknown): value is Column =>
    typeof value === 'string' && Object.hasOwn(labels, value);

  function view(value: unknown): ListView<Query, Column> | null {
    if (!isRecord(value) || value.list_key !== listKey) return null;
    const { id, name, columns } = value;
    if (typeof id !== 'string' || !UUID.test(id) || typeof name !== 'string' || !name.trim())
      return null;
    if (!Array.isArray(columns) || !columns.length || !columns.every(isColumn)) return null;
    if (new Set(columns).size !== columns.length) return null;
    const query = readQuery(value.query);
    return query ? { id, name, query, columns } : null;
  }

  return {
    read: (body: unknown) => (isRecord(body) ? view(body.data) : null),
    readAll: (body: unknown) => {
      if (!isRecord(body) || !Array.isArray(body.data)) return null;
      const views = body.data.map(view);
      return views.every((entry) => entry !== null) ? views : null;
    },
  };
}
