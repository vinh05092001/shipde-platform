import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildShipmentsCsv, escapeCsvCell, sanitizeCsvFormula } from './ShipmentListTab';

describe('ShipmentListTab CSV formula neutralization (FEAT-COM-01)', () => {
  it('neutralizes leading spreadsheet formula characters and leading whitespace before formulas', () => {
    assert.equal(sanitizeCsvFormula('=CMD()'), "'=CMD()");
    assert.equal(sanitizeCsvFormula('+1+2'), "'+1+2");
    assert.equal(sanitizeCsvFormula('-100'), "'-100");
    assert.equal(sanitizeCsvFormula('@SUM(A1:A2)'), "'@SUM(A1:A2)");
    assert.equal(sanitizeCsvFormula('\t=1+1'), "'\t=1+1");
    assert.equal(sanitizeCsvFormula('\r=1+1'), "'\r=1+1");
    assert.equal(sanitizeCsvFormula('  =HYPERLINK("http://x")'), '\'  =HYPERLINK("http://x")');
    assert.equal(sanitizeCsvFormula('Nguyen Van A'), 'Nguyen Van A');
  });

  it('escapes commas, quotes, and newlines after formula neutralization', () => {
    assert.equal(escapeCsvCell('=1+1,"test"'), `"'=1+1,""test"""`);
    assert.equal(escapeCsvCell(null), '');
    assert.equal(escapeCsvCell(undefined), '');
    assert.equal(escapeCsvCell(450000), '450000');
  });

  it('builds UTF-8 BOM CSV with neutralized recipient and order values', () => {
    const csv = buildShipmentsCsv([
      {
        tracking_code: 'GHN123',
        order_code: '=HYPERLINK("http://bad")',
        carrier_code: 'GHN',
        recipient_name: '+84901234567, VIP',
        status: 'in_transit',
        cod_amount: 250000,
      },
    ]);

    assert.ok(csv.startsWith('\uFEFF'));
    const lines = csv.slice(1).split('\r\n');
    assert.equal(lines.length, 2);
    assert.equal(
      lines[1],
      `GHN123,"'=HYPERLINK(""http://bad"")",GHN,"'+84901234567, VIP",in_transit,250000`
    );
  });
});
