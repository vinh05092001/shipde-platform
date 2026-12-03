import { createHash } from 'node:crypto';

/** D4: bounds for one stored body, in UTF-8 bytes, and for its JSON nesting. */
export const MAX_EVIDENCE_BYTES = 65_536;
export const MAX_EVIDENCE_DEPTH = 32;

/**
 * D5: key names that carry credentials. Keys are compared lower-cased with every character other
 * than a-z and 0-9 removed, so `api_key`, `Api-Key` and `APIKEY` all match.
 */
const SECRET_KEY =
  /pass(word|wd)|secret|token|apikey|authori[sz]ation|credential|signature|privatekey|cookie|session/;
const BEARER_VALUE = /^\s*(bearer|basic)\s/i;
/** PostgreSQL text rejects unpaired UTF-16 surrogates; refuse them before the insert. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export class EvidenceError extends Error {
  constructor(readonly field: string) {
    super('EVIDENCE_REJECTED');
  }
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Canonical JSON: object keys sorted at every level, so equal content hashes equally. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function looksSecretKey(key: string): boolean {
  return SECRET_KEY.test(key.toLowerCase().replace(/[^a-z0-9]/g, ''));
}

/** Iterative walk (no recursion, so deep nesting cannot overflow the stack). */
function inspect(root: unknown, field: string): void {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  while (stack.length) {
    const { value, depth } = stack.pop()!;
    if (typeof value === 'string') {
      if (BEARER_VALUE.test(value)) throw new EvidenceError(field);
      continue;
    }
    if (value === null || typeof value !== 'object') continue;
    if (depth >= MAX_EVIDENCE_DEPTH) throw new EvidenceError(field);
    if (Array.isArray(value)) {
      for (const item of value) stack.push({ value: item, depth: depth + 1 });
      continue;
    }
    for (const [key, inner] of Object.entries(value)) {
      if (looksSecretKey(key)) throw new EvidenceError(field);
      stack.push({ value: inner, depth: depth + 1 });
    }
  }
}

/**
 * D4/D5: one exact carrier request or response body kept as evidence. It must be a JSON object or
 * array, well-formed UTF-16 without NUL, 2..65536 UTF-8 bytes, at most 32 levels deep, and free of
 * credential-like keys or Bearer/Basic values (adapters redact before handing it over). The text
 * is stored byte for byte; nothing is reformatted. Failures name the field only.
 */
export function readEvidenceBody(value: unknown, field: string): { body: string; sha256: string } {
  if (typeof value !== 'string' || LONE_SURROGATE.test(value) || value.includes('\u0000')) {
    throw new EvidenceError(field);
  }
  const bytes = Buffer.byteLength(value, 'utf8');
  if (bytes < 2 || bytes > MAX_EVIDENCE_BYTES) throw new EvidenceError(field);
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new EvidenceError(field);
  }
  if (parsed === null || typeof parsed !== 'object') throw new EvidenceError(field);
  inspect(parsed, field);
  return { body: value, sha256: sha256Hex(value) };
}
