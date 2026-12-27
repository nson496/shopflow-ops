import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { matchesUspsLabel } from '../integrations/seller-center-label.mjs';

// Synthetic GS1-128 sample, no recipient or real order data.
function sampleLabel(badChecksum = false) {
  const codes = ['211232','411131','111143', ...Array(10).fill('212222')];
  const checksum = (105+102+2*92)%103;
  assert.equal(checksum,82);
  codes.push(badChecksum ? '212222' : '121241','2331112');
  const pixels = Buffer.alloc(1000*600*3,255);
  for (let y=380; y<480; y++) {
    let pos = (y*1000+90)*3;
    let black = true;
    for (const width of codes.join('')) {
      const next = pos + 12*Number(width);
      if (black) pixels.fill(0,pos,next);
      black = !black;
      pos = next;
    }
  }
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n<< /Type /Page >>\n<< /Subtype /Image /Width 1000 /Height 600 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode >>\nstream\n'),
    deflateSync(pixels), Buffer.from('\nendstream\n%%EOF')
  ]);
}

test('accepts a verified USPS barcode and rejects another order or a damaged checksum', () => {
  const tracking = '92'+'0'.repeat(20);
  const bytes = sampleLabel();
  assert.ok(matchesUspsLabel(bytes,tracking));
  assert.equal(matchesUspsLabel(bytes,tracking.slice(0,-1)+'1'),false);
  assert.equal(matchesUspsLabel(sampleLabel(true),tracking),false);
  assert.equal(matchesUspsLabel(bytes.subarray(0,100),tracking),false);
});
