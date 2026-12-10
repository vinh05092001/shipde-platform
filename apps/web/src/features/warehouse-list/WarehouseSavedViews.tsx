'use client';

import { SavedViews } from '@/features/saved-list-views/SavedViews';
import {
  COLUMN_LABELS,
  SAVED_VIEWS_PATH,
  WAREHOUSE_COLUMNS,
  readSavedView,
  readSavedViews,
  savedViewInput,
  type WarehouseColumn,
  type WarehouseSavedView,
} from './saved-views';
import type { WarehouseListQuery } from './list-query';

const config = {
  path: SAVED_VIEWS_PATH,
  labels: COLUMN_LABELS,
  initialColumns: WAREHOUSE_COLUMNS.filter(
    (column) => column !== 'created_at' && column !== 'updated_at'
  ),
  read: readSavedView,
  readAll: readSavedViews,
  input: savedViewInput,
};

export function WarehouseSavedViews(props: {
  token: string;
  query: WarehouseListQuery;
  columns: WarehouseColumn[] | null;
  onColumnsChange: (columns: WarehouseColumn[] | null) => void;
  onApply: (view: WarehouseSavedView) => void;
  onSessionExpired: () => void;
}) {
  return <SavedViews inline config={config} {...props} />;
}
