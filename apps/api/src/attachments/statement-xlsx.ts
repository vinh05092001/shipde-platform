import { posix } from 'node:path';
import type { Readable } from 'node:stream';
import { SaxesParser } from 'saxes';
import * as yauzl from 'yauzl';
import type { Entry, ZipFile } from 'yauzl';

export const STATEMENT_XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const MAX_ENTRIES = 256;
const MAX_PART_BYTES = 8 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 32 * 1024 * 1024;
const PACKAGE_CONTENT_TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types';
const PACKAGE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const WORKBOOK_NAMESPACE = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const WORKBOOK_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
const RELATIONSHIPS_CONTENT_TYPE = 'application/vnd.openxmlformats-package.relationships+xml';
const ALLOWED_CONTENT_TYPES = new Set([
  'application/vnd.openxmlformats-package.core-properties+xml',
  'application/vnd.openxmlformats-officedocument.extended-properties+xml',
  'application/vnd.openxmlformats-officedocument.custom-properties+xml',
  'application/vnd.openxmlformats-officedocument.theme+xml',
  WORKBOOK_CONTENT_TYPE,
  ...['worksheet', 'styles', 'sharedStrings', 'table', 'calcChain'].map(
    (name) => 'application/vnd.openxmlformats-officedocument.spreadsheetml.' + name + '+xml'
  ),
]);

const XML_PART =
  /^(?:\[content_types\]\.xml|_rels\/\.rels|docprops\/(?:app|core|custom)\.xml|xl\/(?:workbook|styles|sharedstrings|calcchain)\.xml|xl\/(?:_rels\/workbook\.xml\.rels|(?:worksheets|tables|theme)\/[a-z0-9_-]+\.xml))$/;

const ALLOWED_RELATIONSHIPS = new Set([
  'officeDocument',
  'worksheet',
  'styles',
  'theme',
  'sharedStrings',
  'table',
  'calcChain',
  'extended-properties',
  'custom-properties',
]);

// The promise/iterator API was added in yauzl 3.4 after the current DefinitelyTyped definitions.
type WorkbookZip = ZipFile & {
  eachEntry(): AsyncIterable<Entry & { fileNameRaw: Buffer }>;
  openReadStreamPromise(entry: Entry): Promise<Readable>;
  readLocalFileHeaderPromise(
    entry: Entry,
    options: { minimal: false }
  ): Promise<Pick<Entry, 'compressionMethod' | 'generalPurposeBitFlag'> & { fileName: Buffer }>;
};
const { fromBufferPromise } = yauzl as typeof yauzl & {
  fromBufferPromise(
    bytes: Buffer,
    options: { strictFileNames: boolean; validateEntrySizes: boolean }
  ): Promise<WorkbookZip>;
};

type Link = { target: string; kind: string };

export function hasStatementZipHeader(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50;
}

function invalid(): never {
  throw new Error('Invalid statement workbook');
}

function resolveRelationship(part: string, target: string): string {
  if (!/^\/?[A-Za-z0-9._/-]+$/.test(target) || target.startsWith('//')) invalid();
  const base = part === '_rels/.rels' ? '' : posix.dirname(posix.dirname(part));
  return (target.startsWith('/') ? target.slice(1) : posix.join(base, target)).toLowerCase();
}

async function inspectXml(
  stream: Readable,
  part: string,
  size: number
): Promise<{ links: Link[]; hasWorkbookContentType: boolean }> {
  const isTypes = part === '[content_types].xml';
  const isLinks = part.endsWith('.rels');
  const parser = new SaxesParser({ xmlns: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const links: Link[] = [];
  const declaredNames = new Set<string>();
  let rootSeen = false;
  let hasWorkbookContentType = false;
  let depth = 0;
  let bytes = 0;
  parser.on('doctype', invalid);
  parser.on('processinginstruction', invalid);
  parser.on('opentag', (tag) => {
    if (++depth > 64) invalid();
    if (!rootSeen) {
      rootSeen = true;
      if (isTypes && (tag.local !== 'Types' || tag.uri !== PACKAGE_CONTENT_TYPES)) invalid();
      if (isLinks && (tag.local !== 'Relationships' || tag.uri !== PACKAGE_RELATIONSHIPS))
        invalid();
      if (
        part === 'xl/workbook.xml' &&
        (tag.local !== 'workbook' || tag.uri !== WORKBOOK_NAMESPACE)
      ) {
        invalid();
      }
      if (
        part.startsWith('xl/worksheets/') &&
        (tag.local !== 'worksheet' || tag.uri !== WORKBOOK_NAMESPACE)
      ) {
        invalid();
      }
      return;
    }
    if (isTypes) {
      if (depth !== 2 || tag.uri !== PACKAGE_CONTENT_TYPES) invalid();
      const contentType = tag.attributes.ContentType?.value ?? '';
      const name = tag.attributes.PartName?.value.toLowerCase() ?? '';
      const extension = tag.attributes.Extension?.value.toLowerCase() ?? '';
      if (tag.local === 'Default') {
        if (
          (extension !== 'xml' || contentType !== 'application/xml') &&
          (extension !== 'rels' || contentType !== RELATIONSHIPS_CONTENT_TYPE)
        ) {
          invalid();
        }
      } else if (
        tag.local !== 'Override' ||
        !name.startsWith('/') ||
        !XML_PART.test(name.slice(1)) ||
        !ALLOWED_CONTENT_TYPES.has(contentType)
      ) {
        invalid();
      }
      const declaration = tag.local === 'Default' ? extension : name;
      if (declaredNames.has(declaration) || declaredNames.size === MAX_ENTRIES) invalid();
      declaredNames.add(declaration);
      if (name === '/xl/workbook.xml') {
        if (tag.local !== 'Override' || contentType !== WORKBOOK_CONTENT_TYPE) invalid();
        hasWorkbookContentType = true;
      }
    }
    if (isLinks) {
      if (
        depth !== 2 ||
        tag.local !== 'Relationship' ||
        tag.uri !== PACKAGE_RELATIONSHIPS ||
        links.length === MAX_ENTRIES
      ) {
        invalid();
      }
      const { Type, Target, TargetMode } = tag.attributes;
      const type = Type?.value ?? '';
      const kind = type.startsWith(OFFICE_RELATIONSHIPS)
        ? type.slice(OFFICE_RELATIONSHIPS.length)
        : '';
      const isCore = type === PACKAGE_RELATIONSHIPS + '/metadata/core-properties';
      if (
        (!isCore && !ALLOWED_RELATIONSHIPS.has(kind)) ||
        (TargetMode && TargetMode.value !== 'Internal')
      ) {
        invalid();
      }
      links.push({ target: resolveRelationship(part, Target?.value ?? ''), kind });
    }
    if (
      tag.uri === WORKBOOK_NAMESPACE &&
      [
        'f',
        'formula',
        'formula1',
        'formula2',
        'definedName',
        'externalReference',
        'oleObject',
      ].includes(tag.local)
    ) {
      invalid();
    }
  });
  parser.on('closetag', () => {
    depth--;
  });
  for await (const chunk of stream) {
    const data = Buffer.from(chunk);
    bytes += data.length;
    if (bytes > size) invalid();
    parser.write(decoder.decode(data, { stream: true }));
  }
  parser.write(decoder.decode()).close();
  if (!rootSeen || bytes !== size) invalid();
  return { links, hasWorkbookContentType };
}

/** Inspect the package without extracting files or evaluating spreadsheet cells. */
export async function isStatementXlsx(input: Buffer): Promise<boolean> {
  if (!hasStatementZipHeader(input)) return false;
  try {
    const zip = await fromBufferPromise(input, { strictFileNames: true, validateEntrySizes: true });
    if (zip.entryCount > MAX_ENTRIES) return false;
    const parts = new Map<string, Awaited<ReturnType<typeof inspectXml>>>();
    let expanded = 0;
    for await (const entry of zip.eachEntry()) {
      const part = entry.fileName.toLowerCase();
      if (part.endsWith('/') && entry.uncompressedSize === 0) continue;
      expanded += entry.uncompressedSize;
      if (
        !XML_PART.test(part) ||
        parts.has(part) ||
        entry.uncompressedSize > MAX_PART_BYTES ||
        expanded > MAX_EXPANDED_BYTES
      ) {
        return false;
      }
      const local = await zip.readLocalFileHeaderPromise(entry, { minimal: false });
      if (
        !local.fileName.equals(entry.fileNameRaw) ||
        local.compressionMethod !== entry.compressionMethod ||
        local.generalPurposeBitFlag !== entry.generalPurposeBitFlag
      ) {
        return false;
      }
      const stream = await zip.openReadStreamPromise(entry);
      parts.set(part, await inspectXml(stream, part, entry.uncompressedSize));
    }
    const workbook = parts.get('_rels/.rels')?.links;
    const sheets = parts.get('xl/_rels/workbook.xml.rels')?.links;
    return (
      parts.get('[content_types].xml')?.hasWorkbookContentType === true &&
      workbook?.some(
        (link) => link.kind === 'officeDocument' && link.target === 'xl/workbook.xml'
      ) === true &&
      sheets?.some(
        (link) => link.kind === 'worksheet' && link.target.startsWith('xl/worksheets/')
      ) === true &&
      [...parts.values()].every(({ links }) => links.every(({ target }) => parts.has(target)))
    );
  } catch {
    return false;
  }
}
