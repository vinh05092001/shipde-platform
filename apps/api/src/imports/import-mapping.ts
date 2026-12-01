import type { TemplateDefinition } from './imports.constants';
export interface HeaderMappingEntry {
  source_header: string | null;
  field: string;
  header: string | null;
  recognized: boolean;
  required: boolean;
  rule: string;
  description: string;
}

/**
 * Raised when the uploaded file supplies the same canonical template field through
 * more than one column (e.g. both `code` and `Mã chi nhánh`). Accepting such files
 * would let row mapping silently pick a different target than the advertised mapping,
 * so they are rejected before staging.
 */
export class DuplicateHeaderMappingError extends Error {
  constructor(public readonly conflicts: Array<{ field: string; headers: string[] }>) {
    super(
      'Ambiguous header mapping: ' +
        conflicts
          .map(
            (c) => `field '${c.field}' is supplied by multiple columns (${c.headers.join(', ')})`
          )
          .join('; ')
    );
    this.name = 'DuplicateHeaderMappingError';
  }
}

/**
 * Normalizes input rows against the canonical template column keys.
 * Handles both Vietnamese human-readable headers and English keys.
 * Also returns the ACTUAL source-header mapping captured from the uploaded file
 * so detail responses describe what was uploaded, not just the template.
 */
export function normalizeRowsWithTemplate(
  template: TemplateDefinition,
  rawHeaders: string[],
  rawRows: Record<string, string>[]
): {
  normalizedRows: Array<{
    rowNumber: number;
    rawData: Record<string, string>;
    mappedData: Record<string, string>;
  }>;
  headerMapping: HeaderMappingEntry[];
} {
  // Build header mapping: lowercased header -> canonical column key
  const headerMap = new Map<string, string>();
  for (const col of template.columns) {
    headerMap.set(col.key.toLowerCase(), col.key);
    headerMap.set(col.header.toLowerCase(), col.key);
    // Also strip diacritics for flexible matching
    headerMap.set(stripDiacritics(col.header.toLowerCase()), col.key);
  }

  // Reject ambiguous mappings before staging: if two different source columns both
  // resolve to the same canonical template field, last-wins row mapping would silently
  // change imported values relative to the first-match mapping metadata.
  const fieldSources = new Map<string, string[]>();
  for (const rawHeader of rawHeaders) {
    const cleanKey = rawHeader.trim().toLowerCase();
    if (!cleanKey) continue;
    const canonicalKey = headerMap.get(cleanKey) || headerMap.get(stripDiacritics(cleanKey));
    if (!canonicalKey) continue;
    const sources = fieldSources.get(canonicalKey);
    if (sources) {
      sources.push(rawHeader.trim());
    } else {
      fieldSources.set(canonicalKey, [rawHeader.trim()]);
    }
  }
  const conflicts = [...fieldSources.entries()]
    .filter(([, sources]) => sources.length > 1)
    .map(([field, headers]) => ({ field, headers }));
  if (conflicts.length > 0) {
    throw new DuplicateHeaderMappingError(conflicts);
  }

  const normalizedRows = rawRows.map((rawRow, idx) => {
    const mapped: Record<string, string> = {};
    for (const [key, val] of Object.entries(rawRow)) {
      const cleanKey = key.trim().toLowerCase();
      const canonicalKey =
        headerMap.get(cleanKey) || headerMap.get(stripDiacritics(cleanKey)) || cleanKey;
      mapped[canonicalKey] = typeof val === 'string' ? val.trim() : String(val ?? '').trim();
    }
    return {
      rowNumber: idx + 1,
      rawData: rawRow,
      mappedData: mapped,
    };
  });

  // Capture the actual source-header mapping: for every template column, record which
  // real header (if any) supplied its values, plus any extra headers the file carried.
  const seenSourceHeaders = new Set<string>();
  const headerMapping: HeaderMappingEntry[] = [];
  for (const col of template.columns) {
    let matchedSource: string | null = null;
    for (const rawHeader of rawHeaders) {
      const cleanKey = rawHeader.trim().toLowerCase();
      if (!cleanKey) continue;
      if (
        headerMap.get(cleanKey) === col.key ||
        headerMap.get(stripDiacritics(cleanKey)) === col.key
      ) {
        matchedSource = rawHeader;
        break;
      }
    }
    if (matchedSource !== null) {
      seenSourceHeaders.add(matchedSource.trim().toLowerCase());
    }
    headerMapping.push({
      source_header: matchedSource,
      field: col.key,
      header: col.header,
      recognized: matchedSource !== null,
      required: Boolean(col.required),
      rule: col.required ? 'Bắt buộc' : 'Tùy chọn',
      description: col.description || '',
    });
  }
  const templateKeys = new Set(template.columns.map((c) => c.key));
  for (const rawHeader of rawHeaders) {
    const cleanKey = rawHeader.trim();
    if (!cleanKey) continue;
    if (seenSourceHeaders.has(cleanKey.toLowerCase())) continue;
    seenSourceHeaders.add(cleanKey.toLowerCase());
    const canonicalKey =
      headerMap.get(cleanKey.toLowerCase()) ||
      headerMap.get(stripDiacritics(cleanKey.toLowerCase())) ||
      cleanKey.toLowerCase();
    const mapsToTemplate = templateKeys.has(canonicalKey);
    headerMapping.push({
      source_header: rawHeader,
      field: canonicalKey,
      header: null,
      recognized: mapsToTemplate,
      required: false,
      rule: mapsToTemplate ? 'Trùng lặp (chỉ dùng cột đầu tiên)' : 'Bỏ qua (không thuộc mẫu)',
      description: mapsToTemplate
        ? 'Cột trùng lặp với một cột mẫu khác; giá trị không được sử dụng'
        : 'Cột trong tệp không thuộc mẫu chuẩn nên không được xử lý',
    });
  }

  return { normalizedRows, headerMapping };
}
function stripDiacritics(str: string): string {
  return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
