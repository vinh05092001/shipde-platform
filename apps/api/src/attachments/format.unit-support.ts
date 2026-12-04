import { deflateSync } from 'node:zlib';
import { body } from './upload.unit-support';

/** Smallest byte sequences that pass each A2a content gate (A2a.3); not renderable images. */
export const jpeg = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  Buffer.from('JFIF\0', 'latin1'),
  Buffer.from([0xff, 0xd9]),
]);

export function webp(chunk = 'VP8L', payload = Buffer.from([0x2f, 0, 0, 0, 0])) {
  const rest = Buffer.concat([Buffer.from(`WEBP${chunk}`, 'latin1'), Buffer.alloc(4), payload]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(rest.length);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), size, rest]);
}

/** A one-object PDF; `extra` goes into the catalog dictionary, `streams` become stream objects. */
export function pdf(extra = '', streams: { dict: string; data: Buffer }[] = []) {
  const parts: Buffer[] = [
    Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Type /Catalog ${extra}>>\nendobj\n`),
  ];
  streams.forEach((s, i) => {
    parts.push(Buffer.from(`${i + 2} 0 obj\n<< ${s.dict} /Length ${s.data.length} >>\nstream\n`));
    parts.push(s.data, Buffer.from('\nendstream\nendobj\n'));
  });
  parts.push(Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n'));
  return Buffer.concat(parts);
}

export const flate = (text: string) => ({
  dict: '/Filter /FlateDecode',
  data: deflateSync(Buffer.from(text, 'latin1')),
});

/** The A1 request body for another media type, file name and content. */
export function formatBody(mime_type: string, file_name: string, bytes: Buffer) {
  return { ...body, mime_type, file_name, content_base64: bytes.toString('base64') };
}
