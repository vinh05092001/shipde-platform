import { isValidCorrelationId } from '@shipde/config';
import type { BranchActivityItem, BranchActivityState } from '@shipde/contracts';

export function isActivityId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 36 &&
    /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value)
  );
}

export const activityActions = [
  'BRANCH_CREATED',
  'BRANCH_UPDATED',
  'BRANCH_ACTIVATED',
  'BRANCH_DEACTIVATED',
] as const satisfies readonly BranchActivityItem['action'][];

export interface RecordedActivity {
  id: string;
  action: (typeof activityActions)[number];
  occurred_at: string;
  user_id: string | null;
  reason: string | null;
  old_value: unknown;
  new_value: unknown;
}

function snapshot(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function status(value: unknown): value is BranchActivityState['status'] & string {
  return value === 'ACTIVE' || value === 'INACTIVE';
}

function eventCorrelation(reason: string | null) {
  const prefix = 'correlation_id:';
  if (!reason?.startsWith(prefix)) return null;
  const id = reason.slice(prefix.length);
  return id === id.trim() && isValidCorrelationId(id) ? id : null;
}

type Change = Pick<BranchActivityItem, 'before' | 'after' | 'change' | 'protected_changes'>;

function projectChange(row: RecordedActivity): Change {
  const create = row.action === 'BRANCH_CREATED';
  const old = create ? {} : snapshot(row.old_value);
  const next = snapshot(row.new_value);
  const before: BranchActivityState = {};
  const after: BranchActivityState = {};
  if (!next || !old) {
    return { before: null, after: null, change: 'unavailable', protected_changes: false };
  }

  const keys = new Set([...Object.keys(old), ...Object.keys(next)]);
  const protectedChanges = [...keys].some((key) => key !== 'status' && key !== 'is_default');
  let malformed = false;
  if (keys.has('status')) {
    if (status(next.status) && (create || status(old.status))) {
      if (create || next.status !== old.status) {
        after.status = next.status;
        if (!create && status(old.status)) before.status = old.status;
      }
    } else {
      malformed = true;
    }
  }
  if (keys.has('is_default')) {
    if (typeof next.is_default === 'boolean' && (create || typeof old.is_default === 'boolean')) {
      if (create || next.is_default !== old.is_default) {
        after.is_default = next.is_default;
        if (!create && typeof old.is_default === 'boolean') before.is_default = old.is_default;
      }
    } else {
      malformed = true;
    }
  }

  let change: Change['change'];
  const disclosed = Object.keys(after).length > 0;
  if (malformed) change = disclosed ? 'partial' : 'unavailable';
  else if (disclosed) change = create ? 'created' : 'recorded';
  else if (protectedChanges) change = 'protected';
  else change = keys.size ? 'unchanged' : 'unavailable';
  return {
    before: disclosed && !create ? before : null,
    after: disclosed ? after : null,
    change,
    protected_changes: protectedChanges,
  };
}

export function projectActivity(row: RecordedActivity): BranchActivityItem {
  return {
    id: row.id,
    occurred_at: row.occurred_at,
    action: row.action,
    actor_id: isActivityId(row.user_id) ? row.user_id : null,
    correlation_id: eventCorrelation(row.reason),
    ...projectChange(row),
  };
}
