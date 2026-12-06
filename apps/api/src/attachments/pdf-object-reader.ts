const MAX_VALUE_DEPTH = 64;
const MAX_VALUES = 200_000;
const MAX_NAME_LENGTH = 512;
const white = (byte: number) =>
  byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32;
const DELIMITERS = Buffer.from('()<>[]{}/%');
const delimiter = (byte: number) => DELIMITERS.includes(byte);
const hex = (byte: number) =>
  (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 70) || (byte >= 97 && byte <= 102);
const NUMBER = /^[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)$/;
const UNSIGNED = /^[0-9]+$/;
const TEXT = Symbol('PDF text');
const REAL = Symbol('PDF real number');

export type PdfReference = { object: number; generation: number };
export type PdfName = { name: string };
export type PdfDictionary = Map<string, PdfValue>;
type PdfValue =
  | number
  | boolean
  | null
  | typeof TEXT
  | typeof REAL
  | PdfName
  | PdfReference
  | PdfDictionary
  | PdfValue[];

export function isPdfReference(value: PdfValue | undefined): value is PdfReference {
  return typeof value === 'object' && value !== null && 'object' in value;
}

export function nameOf(value: PdfValue | undefined): string | undefined {
  return typeof value === 'object' && value !== null && 'name' in value ? value.name : undefined;
}

export function invalidPdf(): never {
  throw new Error('PDF_UNINSPECTABLE');
}

/** Forward-only syntax reader for physical PDF objects, with bounded nesting and token lookahead. */
export class PdfObjectReader {
  offset = 0;
  private values = 0;

  constructor(
    readonly input: Buffer,
    private readonly inspectName: (name: string) => void
  ) {}

  skipWhite() {
    while (white(this.input[this.offset])) this.offset++;
  }

  skipSpace() {
    this.skipWhite();
    while (this.input[this.offset] === 37) {
      while (
        this.offset < this.input.length &&
        this.input[this.offset] !== 10 &&
        this.input[this.offset] !== 13
      ) {
        this.offset++;
      }
      this.skipWhite();
    }
  }

  literal(text: string): boolean {
    for (let index = 0; index < text.length; index++) {
      if (this.input[this.offset + index] !== text.charCodeAt(index)) return false;
    }
    this.offset += text.length;
    return true;
  }

  keyword(text: string): boolean {
    this.skipSpace();
    const start = this.offset;
    if (!this.literal(text)) return false;
    const byte = this.input[this.offset];
    if (this.offset === this.input.length || white(byte) || delimiter(byte)) return true;
    this.offset = start;
    return false;
  }

  expectKeyword(text: string) {
    if (!this.keyword(text)) invalidPdf();
  }

  private bare(): string {
    this.skipSpace();
    const start = this.offset;
    while (
      this.offset < this.input.length &&
      !white(this.input[this.offset]) &&
      !delimiter(this.input[this.offset])
    ) {
      this.offset++;
      if (this.offset - start > 32) invalidPdf();
    }
    return this.input.toString('latin1', start, this.offset);
  }

  unsigned(): number {
    const token = this.bare();
    const value = Number(token);
    if (!UNSIGNED.test(token) || !Number.isSafeInteger(value)) invalidPdf();
    return value;
  }

  private name(): string {
    if (!this.literal('/')) invalidPdf();
    const start = this.offset;
    while (
      this.offset < this.input.length &&
      !white(this.input[this.offset]) &&
      !delimiter(this.input[this.offset])
    ) {
      if (this.input[this.offset] === 35) {
        if (!hex(this.input[this.offset + 1]) || !hex(this.input[this.offset + 2])) invalidPdf();
        this.offset += 3;
      } else {
        this.offset++;
      }
      if (this.offset - start > MAX_NAME_LENGTH) invalidPdf();
    }
    const result = this.input
      .toString('latin1', start, this.offset)
      .replace(/#([0-9A-Fa-f]{2})/g, (_, code: string) =>
        String.fromCharCode(Number.parseInt(code, 16))
      );
    this.inspectName(result);
    return result;
  }

  private string(): typeof TEXT {
    let depth = 1;
    while (this.offset < this.input.length) {
      const byte = this.input[this.offset++];
      if (byte === 92) this.offset++;
      else if (byte === 40 && ++depth > MAX_VALUE_DEPTH) invalidPdf();
      else if (byte === 41 && --depth === 0) return TEXT;
    }
    return invalidPdf();
  }

  private hexString(): typeof TEXT {
    while (this.offset < this.input.length) {
      const byte = this.input[this.offset++];
      if (byte === 62) return TEXT;
      if (!white(byte) && !hex(byte)) invalidPdf();
    }
    return invalidPdf();
  }

  private dictionary(depth: number): PdfDictionary {
    const dict: PdfDictionary = new Map();
    for (;;) {
      this.skipSpace();
      if (this.literal('>>')) return dict;
      const key = this.name();
      if (dict.has(key)) invalidPdf();
      dict.set(key, this.value(depth + 1));
    }
  }

  value(depth = 0): PdfValue {
    if (depth > MAX_VALUE_DEPTH || ++this.values > MAX_VALUES) invalidPdf();
    this.skipSpace();
    if (this.literal('<<')) return this.dictionary(depth);
    if (this.literal('<')) return this.hexString();
    if (this.literal('(')) return this.string();
    if (this.literal('[')) {
      const array: PdfValue[] = [];
      for (;;) {
        this.skipSpace();
        if (this.literal(']')) return array;
        array.push(this.value(depth + 1));
      }
    }
    if (this.input[this.offset] === 47) return { name: this.name() };
    const token = this.bare();
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (token === 'null') return null;
    const numeric = Number(token);
    if (!NUMBER.test(token) || !Number.isFinite(numeric)) invalidPdf();
    if (UNSIGNED.test(token) && Number.isSafeInteger(numeric)) {
      const checkpoint = this.offset;
      const generation = this.bare();
      if (UNSIGNED.test(generation) && Number(generation) <= 65535 && this.keyword('R')) {
        return { object: numeric, generation: Number(generation) };
      }
      this.offset = checkpoint;
    }
    return token.includes('.') ? REAL : numeric;
  }
}
