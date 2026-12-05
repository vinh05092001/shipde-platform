import type { CarrierStatementValidationIssueLine } from '@shipde/contracts';
import { encodeCursor, invalidQuery, paging, splitQuery } from './statement-read-query';
import { corrupt, storedIssues, storedJson } from './statement-read-views';
import { ISSUES, SEVERITIES, type Severity } from './statement-validation-stored';

// FEAT-IMP-02 A2: the issue lines of one import's validation report (pure parts).

type IssueLine = CarrierStatementValidationIssueLine;
type Issue = IssueLine['issues'][number];

/** D8: the codes and fields the FEAT-IMP-04 writer emits (the D6 pair table). */
export const ISSUE_CODES: readonly string[] = Object.keys(ISSUES);
export const ISSUE_FIELDS: readonly string[] = [
  ...new Set(Object.values(ISSUES).flatMap((i) => i.fields)),
];
/** schema.prisma — `row_number` is an INT4 column. */
const MAX_ROW = 2 ** 31 - 1;

export interface IssueFilter {
  severity: Severity | null;
  field: string | null;
  code: string | null;
}

export interface IssueListQuery extends IssueFilter {
  limit: number;
  cursor: string | null;
}

function member(q: Map<string, string>, key: string, allowed: readonly string[]): string | null {
  const value = q.get(key);
  if (value === undefined) return null;
  if (!allowed.includes(value)) invalidQuery(key, 'INVALID_FORMAT');
  return value;
}

/** D8: severity, field, code, limit and cursor, each at most once; nothing else. */
export function issueListQuery(url: string): IssueListQuery {
  const q = splitQuery(url, ['severity', 'field', 'code', 'limit', 'cursor']);
  return {
    severity: member(q, 'severity', SEVERITIES) as Severity | null,
    field: member(q, 'field', ISSUE_FIELDS),
    code: member(q, 'code', ISSUE_CODES),
    ...paging(q),
  };
}

/** D10: the cursor is bound to the listing kind, the shop, the import and every filter. */
export function issueBinding(merchantId: string, importId: string, f: IssueFilter) {
  return [
    'validation-issues',
    merchantId.toLowerCase(),
    importId.toLowerCase(),
    f.severity,
    f.field,
    f.code,
  ];
}

/**
 * D10: the JSONB containment pattern of one issue with every given filter (`[]` without a filter,
 * which every array contains). Values come only from the closed sets above.
 */
export function containment(f: IssueFilter): string {
  const issue: Record<string, string> = {};
  if (f.severity !== null) issue.severity = f.severity;
  if (f.field !== null) issue.field = f.field;
  if (f.code !== null) issue.code = f.code;
  return JSON.stringify(Object.keys(issue).length ? [issue] : []);
}

const matches = (i: Issue, f: IssueFilter) =>
  (f.severity === null || i.severity === f.severity) &&
  (f.field === null || i.field === f.field) &&
  (f.code === null || i.code === f.code);

/** One stored line as the page query returns it: `issues` is the JSONB as PostgreSQL text. */
export interface IssueLineRow {
  row_number: unknown;
  status: unknown;
  issues: string | null;
}

/**
 * D11: one line of the page, decoded strictly (FEAT-IMP-04 `storedIssues`) and held to the
 * writer's pairs: each (code, field) one the writer emits with its code's one severity, no
 * (field, code) twice. A selected line holds a matching issue, else the SQL and the stored data
 * disagree; either way the page fails closed (500), never partial.
 */
export function issueLine(row: IssueLineRow, f: IssueFilter): IssueLine {
  const rowNumber = row.row_number;
  if (typeof rowNumber !== 'number' || !Number.isSafeInteger(rowNumber)) corrupt();
  if (rowNumber < 1 || rowNumber > MAX_ROW) corrupt();
  // SQL NULL is the writer's VALID state; a stored JSONB `null` is text and is corrupt.
  const stored = row.issues === null ? null : (storedJson(row.issues) ?? corrupt());
  const issues = storedIssues(row.status as string, stored);
  const seen = new Set<string>();
  for (const i of issues) {
    const domain = Object.hasOwn(ISSUES, i.code) ? ISSUES[i.code] : undefined;
    if (!domain || domain.severity !== i.severity || !domain.fields.includes(i.field)) corrupt();
    const key = `${i.field}\u0000${i.code}`;
    if (seen.has(key)) corrupt();
    seen.add(key);
  }
  const matching = issues.filter((i) => matches(i, f));
  if (!matching.length) corrupt();
  return { row_number: rowNumber, status: row.status as IssueLine['status'], issues: matching };
}

/**
 * D10: a page from the `limit + 1` lines read after the cursor, in row order. `next_cursor`
 * continues after the last line shown, and is null when no further line was read.
 */
export function issuePage(
  rows: IssueLineRow[],
  f: IssueFilter,
  limit: number,
  binding: Array<string | null>
) {
  const items = rows.slice(0, limit).map((r) => issueLine(r, f));
  for (let k = 1; k < items.length; k++) {
    if (items[k].row_number <= items[k - 1].row_number) corrupt();
  }
  const last = items.at(-1);
  return {
    items,
    next_cursor: rows.length > limit && last ? encodeCursor(binding, last.row_number) : null,
  };
}
