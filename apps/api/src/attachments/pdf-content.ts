import { inflate } from 'node:zlib';
import {
  invalidPdf,
  isPdfReference,
  nameOf,
  type PdfDictionary,
  PdfObjectReader,
  type PdfReference,
} from './pdf-object-reader';

export const RETURN_PDF_MIME = 'application/pdf';
const MAX_OBJECTS = 20_000;
const MAX_EXPANDED_BYTES = 32 * 1024 * 1024;
const FORBIDDEN_NAMES = new Set([
  'JavaScript',
  'JS',
  'Launch',
  'EmbeddedFile',
  'EmbeddedFiles',
  'RichMedia',
  'XFA',
  'OpenAction',
  'AA',
  'SubmitForm',
  'ImportData',
  'GoToR',
  'GoToE',
  'URI',
  'Rendition',
  'Movie',
  'Sound',
  'FileAttachment',
  'Filespec',
  'ExternalData',
  'AcroForm',
  'AF',
  'A',
  'Annots',
  'Collection',
  'Trans',
  '3D',
  'RichMediaExecute',
]);
const UNSUPPORTED_NAMES = new Set(['Encrypt', 'ObjStm', 'XRef', 'XRefStm', 'Prev']);
type PdfProblem = 'PDF_ACTIVE_CONTENT' | 'PDF_UNINSPECTABLE';
type PhysicalObject = { offset: number; generation: number; dictionary?: PdfDictionary };

export function hasPdfHeader(bytes: Buffer): boolean {
  return /^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/.test(bytes.toString('latin1', 0, 10));
}

function inspectName(name: string) {
  if (FORBIDDEN_NAMES.has(name)) throw new Error('PDF_ACTIVE_CONTENT');
  if (UNSUPPORTED_NAMES.has(name)) invalidPdf();
}

function readStream(reader: PdfObjectReader, dictionary: PdfDictionary): Buffer {
  const length = dictionary.get('Length');
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0) invalidPdf();
  while (reader.literal(' ') || reader.literal('\t')) {
    // PDF readers accept horizontal whitespace before the stream line ending.
  }
  if (reader.literal('\r')) reader.literal('\n');
  else if (!reader.literal('\n')) invalidPdf();
  const start = reader.offset;
  if (length > reader.input.length - start) invalidPdf();
  reader.offset += length;
  reader.skipWhite();
  if (!reader.input.subarray(reader.offset, reader.offset + 9).equals(END_STREAM)) invalidPdf();
  reader.expectKeyword('endstream');
  return reader.input.subarray(start, start + length);
}

const END_STREAM = Buffer.from('endstream');

function inflateLength(bytes: Buffer, limit: number): Promise<number> {
  return new Promise((resolve, reject) => {
    if (limit <= 0) {
      reject(new Error('PDF_UNINSPECTABLE'));
      return;
    }
    inflate(bytes, { info: true, maxOutputLength: limit }, (error, result) => {
      if (error) {
        reject(error);
        return;
      }
      // When info is true, the API returns the bytes the decoder actually consumed.
      const { buffer, engine } = result as unknown as {
        buffer: Buffer;
        engine: { bytesWritten: number };
      };
      if (engine.bytesWritten !== bytes.length) reject(new Error('PDF_UNINSPECTABLE'));
      else resolve(buffer.length);
    });
  });
}

function streamFilter(dict: PdfDictionary): string | undefined {
  if (dict.has('F') || dict.has('FFilter') || dict.has('FDecodeParms')) {
    throw new Error('PDF_ACTIVE_CONTENT');
  }
  const parameters = dict.get('DecodeParms');
  if (parameters !== undefined && parameters !== null) invalidPdf();
  const filter = dict.get('Filter');
  if (filter === undefined || filter === null) return undefined;
  const name = nameOf(Array.isArray(filter) && filter.length === 1 ? filter[0] : filter);
  if (name === 'FlateDecode' || (name === 'DCTDecode' && nameOf(dict.get('Subtype')) === 'Image')) {
    return name;
  }
  return invalidPdf();
}

function locate(
  objects: Map<number, PhysicalObject>,
  address: PdfReference
): PdfDictionary | undefined {
  const object = objects.get(address.object);
  return object?.generation === address.generation ? object.dictionary : undefined;
}

function verifyIndex(
  reader: PdfObjectReader,
  objects: Map<number, PhysicalObject>,
  xrefOffset: number
) {
  const indexed = new Set<number>();
  let rows = 0;
  while (!reader.keyword('trailer')) {
    const start = reader.unsigned();
    const size = reader.unsigned();
    rows += size;
    if (rows > MAX_OBJECTS || size === 0 || !Number.isSafeInteger(start + size)) invalidPdf();
    for (let row = 0; row < size; row++) {
      const id = start + row;
      const offset = reader.unsigned();
      const generation = reader.unsigned();
      if (generation > 65535 || indexed.has(id)) invalidPdf();
      indexed.add(id);
      const object = objects.get(id);
      if (reader.keyword('f')) {
        if (object) invalidPdf();
      } else {
        reader.expectKeyword('n');
        if (!object || object.offset !== offset || object.generation !== generation) invalidPdf();
      }
    }
  }
  if (![...objects.keys()].every((id) => indexed.has(id))) invalidPdf();
  const trailer = reader.value();
  if (!(trailer instanceof Map)) invalidPdf();
  const size = trailer.get('Size');
  if (
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size < 2 ||
    [...indexed].some((id) => id >= size)
  ) {
    invalidPdf();
  }
  const root = trailer.get('Root');
  const catalog = isPdfReference(root) ? locate(objects, root) : undefined;
  const pageTree = catalog?.get('Pages');
  if (nameOf(catalog?.get('Type')) !== 'Catalog' || !isPdfReference(pageTree)) invalidPdf();
  const pages = locate(objects, pageTree);
  const children = pages?.get('Kids');
  const count = pages?.get('Count');
  if (
    nameOf(pages?.get('Type')) !== 'Pages' ||
    !Array.isArray(children) ||
    children.length === 0 ||
    !children.every((child) => {
      if (!isPdfReference(child)) return false;
      const type = nameOf(locate(objects, child)?.get('Type'));
      return type === 'Page' || type === 'Pages';
    }) ||
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count <= 0 ||
    count > objects.size
  ) {
    invalidPdf();
  }
  reader.expectKeyword('startxref');
  if (reader.unsigned() !== xrefOffset) invalidPdf();
  reader.skipWhite();
  if (!reader.literal('%%EOF')) invalidPdf();
  reader.skipWhite();
  if (reader.offset !== reader.input.length) invalidPdf();
}

/** Accept passive PDFs with a single classic cross-reference table and bounded inline streams. */
export async function inspectPdf(bytes: Buffer): Promise<PdfProblem | undefined> {
  if (!hasPdfHeader(bytes)) return 'PDF_UNINSPECTABLE';
  try {
    const reader = new PdfObjectReader(bytes, inspectName);
    const objects = new Map<number, PhysicalObject>();
    let expanded = 0;
    for (;;) {
      reader.skipSpace();
      const offset = reader.offset;
      if (reader.keyword('xref')) {
        verifyIndex(reader, objects, offset);
        return undefined;
      }
      if (objects.size === MAX_OBJECTS) invalidPdf();
      const id = reader.unsigned();
      const generation = reader.unsigned();
      if (id === 0 || generation > 65535 || objects.has(id)) invalidPdf();
      reader.expectKeyword('obj');
      const object = reader.value();
      const dictionary = object instanceof Map ? object : undefined;
      if (reader.keyword('stream')) {
        if (!dictionary) invalidPdf();
        const filter = streamFilter(dictionary);
        const stream = readStream(reader, dictionary);
        if (filter === 'FlateDecode') {
          expanded += await inflateLength(stream, MAX_EXPANDED_BYTES - expanded);
        }
      }
      reader.expectKeyword('endobj');
      objects.set(id, { offset, generation, dictionary });
    }
  } catch (error) {
    return error instanceof Error && error.message === 'PDF_ACTIVE_CONTENT'
      ? 'PDF_ACTIVE_CONTENT'
      : 'PDF_UNINSPECTABLE';
  }
}
