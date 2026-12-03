import type { Prisma } from '@prisma/client';
import { corrupt, storedJson } from './statement-read-views';

type Tx = Prisma.TransactionClient;

/**
 * D17: Prisma hands JSONB back through JSON.parse, which rounds `1.00000000000000001` to 1. The
 * read path therefore selects every JSONB column it shows as PostgreSQL text and decodes it with
 * the strict reader; a row the text query does not return is corrupt. Like every tenant-owned
 * query, each text read binds the authenticated merchant in the same WHERE as the entity ids.
 */
export async function withImportJson<T extends { id: string; batches: unknown }>(
  tx: Tx,
  merchantId: string,
  rows: T[]
): Promise<T[]> {
  if (!rows.length) return rows;
  const ids = rows.map((r) => r.id);
  const texts = await tx.$queryRaw<{ id: string; batches: string | null }[]>`
    SELECT id::text AS id, batches::text AS batches
    FROM carrier_statement_imports
    WHERE merchant_id = ${merchantId}::uuid AND id = ANY(${ids}::uuid[])`;
  const byId = new Map(texts.map((t) => [t.id, t.batches]));
  return rows.map((r) => {
    if (!byId.has(r.id)) corrupt();
    return { ...r, batches: storedJson(byId.get(r.id)) } as T;
  });
}

/**
 * The same for the lines of one import: `issues` (SQL NULL on a VALID line) and `raw_payload`.
 * `issues::text` keeps SQL NULL apart from a stored JSONB `null` (text "null"), which is corrupt.
 */
export async function withLineJson<T extends { row_number: number; issues: unknown }>(
  tx: Tx,
  merchantId: string,
  importId: string,
  lines: T[]
): Promise<T[]> {
  if (!lines.length) return lines;
  const numbers = lines.map((l) => l.row_number);
  const texts = await tx.$queryRaw<
    { row_number: number; issues: string | null; raw_payload: string | null }[]
  >`
    SELECT row_number, issues::text AS issues, raw_payload::text AS raw_payload
    FROM carrier_statement_import_lines
    WHERE import_id = ${importId}::uuid AND merchant_id = ${merchantId}::uuid
      AND row_number = ANY(${numbers}::int[])`;
  const byRow = new Map(texts.map((t) => [t.row_number, t]));
  return lines.map((l) => {
    const text = byRow.get(l.row_number) ?? corrupt();
    // SQL NULL (no text) is the writer's VALID state; a stored JSONB `null` is text and is corrupt.
    const issues = text.issues === null ? null : (storedJson(text.issues) ?? corrupt());
    if (!('raw_payload' in l)) return { ...l, issues } as T;
    return { ...l, issues, raw_payload: storedJson(text.raw_payload) } as T;
  });
}
