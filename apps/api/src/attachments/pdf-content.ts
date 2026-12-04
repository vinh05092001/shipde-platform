import { constants, inflateSync } from 'node:zlib';
import { scanPolyglotMalware } from './png-content';

/** Names that run code, open other files or carry payloads in a PDF (A2a.4), compared lower-case. */
const ACTIVE_NAMES = new Set([
  'javascript',
  'js',
  'launch',
  'embeddedfile',
  'embeddedfiles',
  'richmedia',
  'xfa',
  'openaction',
  'aa',
  'submitform',
  'importdata',
  'gotor',
]);
const NAME = /\/([^\s/<>[\]()%{}]*)/g;
const HEADER = /^%PDF-(1\.[0-7]|2\.0)/;
// One pass finds object headers (where a stream dictionary starts) and stream keywords.
const TOKENS = /\d+\s+\d+\s+obj\b|stream(?:\r\n|\n)/g;
/** Inflated bytes allowed per upload, as a multiple of the upload size limit (zip-bomb bound). */
const INFLATE_FACTOR = 8;

/** Decodes the #xx escapes PDF allows inside names, so `/J#61vaScript` reads as JavaScript. */
function decodeNames(text: string): string {
  return text.replace(/#([0-9a-f]{2})/gi, (_m, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  );
}

function names(text: string): string[] {
  return [...decodeNames(text).matchAll(NAME)].map((m) => m[1].toLowerCase());
}

function blockedContent(text: string): string | undefined {
  if (scanPolyglotMalware(Buffer.from(text, 'latin1')).isSuspicious)
    return 'MALWARE_SIGNATURE_DETECTED';
  const found = names(text);
  if (found.some((name) => ACTIVE_NAMES.has(name))) return 'PDF_ACTIVE_CONTENT';
  if (found.includes('encrypt')) return 'PDF_UNINSPECTABLE';
  return undefined;
}

/** The filter names of one stream dictionary, after #xx decoding. */
function filters(dict: string): string[] {
  const match = decodeNames(dict).match(/\/Filter\s*(\[[^\]]*\]|\/[^\s/<>[\]()%{}]+)/);
  return match ? names(match[1]) : [];
}

/**
 * Heuristic PDF gate (A2a.3, A2a.4): header, `%%EOF`, and no active-content name in the raw
 * bytes or in any inflated FlateDecode stream. An object stream the gate cannot inflate, a
 * FlateDecode stream that fails to inflate, inflation beyond the bound and encryption all fail
 * closed. Returns a field error code, or undefined when the document passed.
 */
export function inspectPdf(bytes: Buffer, maxBytes: number): string | undefined {
  const text = bytes.toString('latin1');
  if (!HEADER.test(text) || !text.slice(-1024).includes('%%EOF'))
    return 'CORRUPTED_OR_INVALID_CONTENT';
  const raw = blockedContent(text);
  if (raw) return raw;

  let budget = INFLATE_FACTOR * maxBytes;
  let objectStart = 0;
  const tokens = new RegExp(TOKENS);
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    if (!token[0].startsWith('stream')) {
      objectStart = token.index;
      continue;
    }
    const dict = text.slice(objectStart, token.index);
    // `endstream` also matches; a stream keyword must follow a dictionary.
    if (text.slice(token.index - 3, token.index) === 'end' || !dict.trimEnd().endsWith('>>'))
      continue;
    const start = token.index + token[0].length;
    const end = text.indexOf('endstream', start);
    const chain = filters(dict);
    const flate = chain.length === 1 && (chain[0] === 'flatedecode' || chain[0] === 'fl');
    const objectStream = names(dict).includes('objstm');
    if (end < 0) return flate || objectStream ? 'PDF_UNINSPECTABLE' : undefined;
    tokens.lastIndex = end + 'endstream'.length;
    if (!flate) {
      if (objectStream) return 'PDF_UNINSPECTABLE';
      continue;
    }
    if (budget < 1) return 'PDF_UNINSPECTABLE';
    let inflated: Buffer;
    try {
      inflated = inflateSync(bytes.subarray(start, end), {
        maxOutputLength: budget,
        finishFlush: constants.Z_SYNC_FLUSH,
      });
    } catch {
      return 'PDF_UNINSPECTABLE';
    }
    budget -= inflated.length;
    const inner = blockedContent(inflated.toString('latin1'));
    if (inner) return inner;
  }
  return undefined;
}
