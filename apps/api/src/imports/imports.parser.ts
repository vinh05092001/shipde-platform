import { DuplicateHeaderMappingError } from './import-mapping';

const MAX_CSV_ROWS = 50_000;
const MAX_CSV_FIELDS_PER_ROW = 10_000;
const MAX_RETAINED_SURPLUS_COLUMNS = 10;

export interface CsvParseOptions {
  /** A quote may open a field only as its first character; `A, "1"` is broken quoting. */
  strictQuotes?: boolean;
  /**
   * Mark a row past the field limit only when a dropped field is populated, so a run of empty
   * trailing cells never reads as surplus data.
   */
  populatedOverflowOnly?: boolean;
  /** Blank records count toward the record limit, as they do toward row numbers. */
  countBlankRecords?: boolean;
}

/**
 * Opt-in strictness for a caller that must keep cells exactly as written (FEAT-IMP-05 bank
 * statements). The defaults keep the behavior shared by FEAT-COM-04 imports and carrier statements.
 * The inherited CsvParseOptions are the FEAT-IMP-03 source-order profile switches.
 */
export interface ParseCsvOptions extends CsvParseOptions {
  /**
   * Keep every data cell exactly as written: no trimming, so `" GHN-7"` stays distinct from
   * `"GHN-7"`, and a quote may only open a cell as its first character. Headers are still
   * trimmed, and a record whose cells are all blank is still skipped.
   */
  keepCellWhitespace?: boolean;
  /**
   * Report empty cells beyond the header width (or under an empty header) as surplus `__extra_<n>`
   * keys with an empty value, so `a,b,` against two headers is a structural error, not dropped.
   * A blank record wider than the header (`,,,` under two headers) is kept for the same reason.
   */
  keepEmptySurplus?: boolean;
}

/**
 * Standard RFC-4180 CSV parser supporting quoted values, commas, and CRLF.
 */
export function parseCsv(csvText: string, options: ParseCsvOptions = {}) {
  const keepWhitespace = options.keepCellWhitespace === true;
  const keepEmptySurplus = options.keepEmptySurplus === true;
  const cellValue = (value: string) => (keepWhitespace ? value : value.trim());
  // Strip UTF-8 BOM if present
  let text = csvText;
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }

  const rawRows: string[][] = [];
  const sourceOrdinals: number[] = [];
  let ordinal = 0;
  const overflowedRowIndexes = new Set<number>();
  let currentRow: string[] = [];
  let currentField = '';
  let insideQuotes = false;
  let rowOverflowed = false;
  // Any character (a quote or delimiter included) starts a record; with countBlankRecords a
  // final `""` without a trailing newline is a record too.
  let recordStarted = false;

  const pushField = (value: string): void => {
    if (currentRow.length < MAX_CSV_FIELDS_PER_ROW) {
      currentRow.push(value);
    } else if (!options.populatedOverflowOnly || value.length > 0) {
      rowOverflowed = true;
    }
  };

  const finishRow = (): void => {
    pushField(cellValue(currentField));
    if ((options.countBlankRecords ? ordinal : rawRows.length) >= MAX_CSV_ROWS) {
      throw new Error(`CSV contains too many rows (more than ${MAX_CSV_ROWS})`);
    }
    ordinal++;
    // With keepEmptySurplus, a blank record wider than the header (`,,,,` under four headers) is
    // kept, so the caller reports its surplus cells instead of losing the record.
    const widerThanHeader =
      keepEmptySurplus && rawRows.length > 0 && currentRow.length > rawRows[0].length;
    if (rowOverflowed || widerThanHeader || currentRow.some((field) => field.trim().length > 0)) {
      if (rowOverflowed) overflowedRowIndexes.add(rawRows.length);
      sourceOrdinals.push(ordinal);
      rawRows.push(currentRow);
    }
    currentRow = [];
    currentField = '';
    rowOverflowed = false;
    recordStarted = false;
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i + 1];
    recordStarted = true;

    if (insideQuotes) {
      if (char === '"') {
        if (nextChar === '"') {
          // Escaped quote
          currentField += '"';
          i++; // Skip next quote
        } else {
          // Closing quote: only a delimiter, a record end or end of input may follow.
          if (
            nextChar !== undefined &&
            nextChar !== ',' &&
            nextChar !== '\r' &&
            nextChar !== '\n'
          ) {
            throw new Error('CSV contains characters after a closing quote');
          }
          insideQuotes = false;
        }
      } else {
        currentField += char;
      }
    } else {
      if (char === '"') {
        // RFC 4180: a quote may only open a field; mid-field it means a malformed row.
        if ((options.strictQuotes ? currentField : cellValue(currentField)).length > 0) {
          throw new Error('CSV contains a quote inside an unquoted field');
        }
        insideQuotes = true;
      } else if (char === ',') {
        pushField(cellValue(currentField));
        currentField = '';
      } else if (char === '\r') {
        if (nextChar === '\n') {
          i++; // Consume \n
        }
        finishRow();
      } else if (char === '\n') {
        finishRow();
      } else {
        currentField += char;
      }
    }
  }

  if (insideQuotes) {
    throw new Error('CSV contains an unterminated quoted field');
  }
  if (
    currentField.length > 0 ||
    currentRow.length > 0 ||
    (options.countBlankRecords && recordStarted)
  ) {
    finishRow();
  }

  if (rawRows.length === 0) {
    return { headers: [], rows: [], rowNumbers: [] };
  }

  const headers = rawRows[0].map((h) => h.trim());
  const namedHeaders = headers.filter(Boolean).map((header) => header.toLowerCase());
  if (new Set(namedHeaders).size !== namedHeaders.length) throw new DuplicateHeaderMappingError();
  const rows: Record<string, string>[] = [];
  // Data records are one-based after the header, including intervening blank records.

  for (let r = 1; r < rawRows.length; r++) {
    const rowValues = rawRows[r];
    const rowObj: Record<string, string> = Object.create(null);
    for (let c = 0; c < rowValues.length; c++) {
      const value = rowValues[c] ?? '';
      if (c < headers.length) {
        const header = headers[c];
        if (header) {
          rowObj[header] = value;
        } else {
          // A populated cell under an empty header is a structural error, never dropped.
          appendSurplusValue(rowObj, c, value, keepEmptySurplus);
        }
      } else if (value.length > 0 || keepEmptySurplus) {
        // Preserve surplus values beyond the header width so structurally malformed
        // rows survive parsing and are reported instead of disappearing silently.
        appendSurplusValue(rowObj, c, value, keepEmptySurplus);
      }
    }
    if (overflowedRowIndexes.has(r)) {
      rowObj['__extra_overflow'] = '1';
    }
    rows.push(rowObj);
  }

  return { headers, rows, rowNumbers: sourceOrdinals.slice(1).map((n) => n - sourceOrdinals[0]) };
}

/**
 * Standard RFC-4180 CSV serializer
 */
export function generateCsv(headers: string[], rows: Record<string, string>[]): string {
  const escapeCell = (cell: string | undefined | null): string => {
    const str = cell === null || cell === undefined ? '' : String(cell);
    if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines: string[] = [];
  lines.push(headers.map(escapeCell).join(','));
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCell(row[h])).join(','));
  }
  return lines.join('\r\n');
}
/** Neutralizes spreadsheet formula prefixes in untrusted report cells (CSV injection). */
export function spreadsheetSafe(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  return /^[-=+@\t\r]/.test(str) ? `'${str}` : str;
}

export function columnIndexToLetters(idx: number): string {
  let letters = '';
  let temp = idx;
  while (temp >= 0) {
    letters = String.fromCharCode((temp % 26) + 65) + letters;
    temp = Math.floor(temp / 26) - 1;
  }
  return letters;
}

function appendSurplusValue(
  rowObj: Record<string, string>,
  colIndex: number,
  value: string,
  keepEmpty = false
): void {
  if (!value && !keepEmpty) return;
  const retained = Object.keys(rowObj).filter(
    (k) => k.startsWith('__extra_') && k !== '__extra_overflow'
  ).length;
  if (retained < MAX_RETAINED_SURPLUS_COLUMNS) {
    rowObj[`__extra_${colIndex}`] = value;
  } else if (!rowObj['__extra_overflow']) {
    rowObj['__extra_overflow'] = '1';
  }
}
