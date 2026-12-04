const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Client help only (D30): the server decides whether the account exists and is in scope. */
export const isAccountId = (value: string) => UUID.test(value.trim());

/** Same rule as the A1 body check: at least one character before `.csv`, no path separator. */
export const isCsvName = (name: string) => {
  const trimmed = name.trim();
  return (
    trimmed.length >= 5 &&
    trimmed.length <= 255 &&
    !/[\\/]/.test(trimmed) &&
    /\.csv$/i.test(trimmed)
  );
};

export type FileProblem = 'empty' | 'not-utf8' | 'not-csv';
export type ReadFile =
  | { ok: true; fileName: string; content: string }
  | { ok: false; problem: FileProblem };

/**
 * D31: the bytes are decoded with a fatal UTF-8 decoder that keeps a byte order mark, so the
 * content re-encodes to exactly the chosen file and the SHA-256 the server stores is the file's own.
 * A file the decoder would have to repair is refused here, with nothing sent.
 */
export async function readStatementFile(file: {
  name: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}): Promise<ReadFile> {
  if (!isCsvName(file.name)) return { ok: false, problem: 'not-csv' };
  if (file.size === 0) return { ok: false, problem: 'empty' };
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength === 0) return { ok: false, problem: 'empty' };
  try {
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return { ok: true, fileName: file.name.trim(), content };
  } catch {
    return { ok: false, problem: 'not-utf8' };
  }
}
