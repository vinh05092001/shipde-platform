import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { inspectPdf } from './pdf-content';
import { flate, pdf } from './format.unit-support';

test('AC-COM-06-04 passes a plain PDF with compressed text and an image stream', () => {
  const image = { dict: '/Subtype /Image /Filter /DCTDecode', data: Buffer.from([0xff, 0xd8]) };
  assert.equal(inspectPdf(pdf('', [flate('BT (Return 42) Tj ET'), image]), 1024), undefined);
});

test('AC-COM-06-04 rejects PDF active content in raw, escaped and compressed form', () => {
  for (const doc of [
    pdf('/OpenAction 2 0 R '),
    pdf('/Names << /JavaScript 3 0 R >> '),
    pdf('/AA << >> '),
    pdf('/J#61vaScript 3 0 R '),
    pdf('', [flate('<< /S /Launch /F (cmd) >>')]),
    pdf('', [flate('<< /Type /EmbeddedFile >>')]),
    pdf('', [{ dict: '/Filter /Fl#61teDecode', data: deflateSync('<< /S /JS >>') }]),
  ]) {
    assert.equal(inspectPdf(doc, 1024), 'PDF_ACTIVE_CONTENT');
  }
  assert.equal(inspectPdf(pdf('', [flate('<script>')]), 1024), 'MALWARE_SIGNATURE_DETECTED');
});

test('AC-COM-06-04 fails closed on PDFs the gate cannot inspect', () => {
  const hexObjects = {
    dict: '/Type /ObjStm /Filter /ASCIIHexDecode',
    data: Buffer.from('2F4A53>'),
  };
  for (const doc of [
    pdf('/Encrypt 5 0 R '),
    pdf('', [hexObjects]),
    pdf('', [{ dict: '/Filter /FlateDecode', data: Buffer.from('not deflate data') }]),
    // Inflates past eight times the upload limit (zip-bomb bound).
    pdf('', [{ dict: '/Filter /FlateDecode', data: deflateSync(Buffer.alloc(9000)) }]),
  ]) {
    assert.equal(inspectPdf(doc, 1024), 'PDF_UNINSPECTABLE');
  }
});
