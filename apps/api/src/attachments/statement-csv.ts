import { parseCsv, spreadsheetSafe } from '../imports/imports.parser';

const decoder = new TextDecoder('utf-8', { fatal: true });
// Bound parser allocations independently of size. Count commas conservatively inside quotes too.
const MAX_CELL_SEPARATORS = 1_000_000;
const SIGNED_NUMBER = /^[+-]\d+(?:\.\d+)?$/;
// Horizontal tabs and record separators are valid CSV; other ASCII control characters are not.
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u;

function literalCell(value: string) {
  const trimmed = value.trimStart();
  return (
    (spreadsheetSafe(value) === value && spreadsheetSafe(trimmed) === trimmed) ||
    SIGNED_NUMBER.test(value.trim())
  );
}

export function isStatementCsv(bytes: Buffer): boolean {
  try {
    const text = decoder.decode(bytes);
    if (CONTROL.test(text)) return false;
    let separators = 0;
    for (
      let position = text.indexOf(',');
      position !== -1;
      position = text.indexOf(',', position + 1)
    ) {
      if (++separators > MAX_CELL_SEPARATORS) return false;
    }
    const { headers, rows } = parseCsv(text, {
      countBlankRecords: true,
      keepCellWhitespace: true,
      keepEmptySurplus: true,
    });
    return (
      headers.length > 0 &&
      headers.every((header) => header && !header.startsWith('__extra_') && literalCell(header)) &&
      rows.every((row) =>
        Object.entries(row).every(
          ([header, value]) => !header.startsWith('__extra_') && literalCell(value)
        )
      )
    );
  } catch {
    return false;
  }
}
