import test from 'node:test';
import assert from 'node:assert/strict';
import { findExactOrderLinkMatches, inspectExactOrderSheetLinks } from '../integrations/sku-order-history.mjs';

test('SKU history check matches the full Link mockup exactly and never uses buyer or title similarity', () => {
  const link = 'https://example.com/mockup/one';
  const orders = [
    { orderId: 'order-exact', shopId: 'shop-a', items: [{ lineId: 'line-1', productUrl: link }] },
    { orderId: 'order-other', shopId: 'shop-a', items: [{ lineId: 'line-2', productUrl: `${link}/` }] }
  ];
  assert.deepEqual(findExactOrderLinkMatches(orders, link), [{ orderId: 'order-exact', shopId: 'shop-a', lineItemId: 'line-1' }]);
  assert.deepEqual(findExactOrderLinkMatches(orders, 'https://example.com/mockup/two'), []);
});

test('order Sheet history check uses visible URL headers and exact cell values only', () => {
  const exactLink = 'https://example.com/mockup/one';
  const checked = inspectExactOrderSheetLinks({
    headers: ['ID Order', 'Link SP', 'Buyer'],
    values: [['ID Order', 'Link SP', 'Buyer'], ['00123', exactLink, 'private'], ['00124', `${exactLink}/`, 'private'] ],
    linkMockup: exactLink
  });
  assert.equal(checked.available, true);
  assert.equal(checked.matchCount, 1);
  assert.deepEqual(checked.matches, [{ row: 2, orderId: '00123' }]);
  assert.equal(JSON.stringify(checked).includes('private'), false);
  assert.equal(checked.coverage, 'not_certified');
});

test('order Sheet history check follows a cell hyperlink even when its display text is not the URL', () => {
  const exactLink = 'https://example.com/mockup/one';
  const checked = inspectExactOrderSheetLinks({
    headers: ['ID Order', 'Link SP'],
    values: [['ID Order', 'Link SP'], ['00125', { hyperlink: exactLink, effectiveValue: { stringValue: 'Open mockup' } }]],
    linkMockup: exactLink
  });
  assert.equal(checked.matchCount, 1);
  assert.deepEqual(checked.matches, [{ row: 2, orderId: '00125' }]);
});

test('SKU history remains review-required when the order tab has no exact product URL column', () => {
  const checked = inspectExactOrderSheetLinks({ headers: ['ID Order', 'Buyer'], values: [], linkMockup: 'https://example.com/mockup' });
  assert.equal(checked.available, false);
  assert.equal(checked.status, 'needs_review');
});
