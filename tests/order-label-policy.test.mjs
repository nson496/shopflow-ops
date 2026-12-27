import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachOrderLabelFile,
  findExistingOrderLabel,
  findOrderLabelsForOrder,
  orderLabelDriveIdempotencyKey,
  orderLabelFilename,
  orderLabelMimeType,
  resolveOrderLabelTarget
} from '../integrations/order-label-policy.mjs';

const orders = [
  { id: 'local-1', shopId: 'shop-a', orderId: '001234' },
  { id: 'local-2', shopId: 'shop-b', orderId: '001234' }
];

test('label target uses exact Order ID and Shop mapping', () => {
  assert.equal(resolveOrderLabelTarget({ orders, shopId: 'shop-b', orderId: '001234' }), orders[1]);
  assert.equal(resolveOrderLabelTarget({ orders, shopId: 'shop-b', orderKey: 'local-2', orderId: '001234' }), orders[1]);
  assert.throws(() => resolveOrderLabelTarget({ orders, shopId: 'shop-a', orderKey: 'local-2', orderId: '001234' }), error => error.code === 'ORDER_LABEL_ORDER_NOT_FOUND');
});

test('ambiguous Order ID within one Shop fails closed', () => {
  const duplicated = [...orders, { id: 'local-3', shopId: 'shop-a', orderId: '001234' }];
  assert.throws(() => resolveOrderLabelTarget({ orders: duplicated, shopId: 'shop-a', orderId: '001234' }), error => error.code === 'ORDER_LABEL_ORDER_AMBIGUOUS');
});

test('existing label lookup prevents a second label for the same order', () => {
  const existing = { id: 'label-1', shopId: 'shop-a', orderKey: 'local-1', orderId: '001234' };
  assert.equal(findExistingOrderLabel([existing], { shopId: 'shop-a', order: orders[0] }), existing);
  assert.equal(findExistingOrderLabel([existing], { shopId: 'shop-b', order: orders[1] }), null);
  assert.equal(findOrderLabelsForOrder([existing, { ...existing, id: 'label-2' }], { shopId: 'shop-a', order: orders[0] }).length, 2);
});

test('label filename and MIME type are derived from Order ID and validated extension', () => {
  assert.equal(orderLabelFilename('001234', '.pdf'), '001234.pdf');
  assert.equal(orderLabelFilename('Order 1/2', 'jpeg'), 'Order-1-2.jpg');
  assert.equal(orderLabelMimeType('png'), 'image/png');
  assert.throws(() => orderLabelFilename('001234', 'html'), error => error.code === 'LABEL_FILE_TYPE_UNSUPPORTED');
});

test('Drive upload key is stable per Shop + Order ID and distinct across shops', () => {
  const first = orderLabelDriveIdempotencyKey({ shopId: 'shop-a', orderId: '001234' });
  assert.equal(first, orderLabelDriveIdempotencyKey({ shopId: 'shop-a', orderId: '001234' }));
  assert.notEqual(first, orderLabelDriveIdempotencyKey({ shopId: 'shop-b', orderId: '001234' }));
});

test('an exported label file is staged under the exact Order ID and blocks a duplicate while bytes remain', () => {
  const localOrders = [{ id: 'local-live', shopId: 'shop-a', orderId: '001234', tracking: '' }];
  const labels = [];
  const manualLabelData = new Map();
  const attached = attachOrderLabelFile({
    orders: localOrders, labels, manualLabelData, shopId: 'shop-a', orderId: '001234',
    filename: 'download.pdf', bytes: Buffer.from('%PDF-test'), labelId: 'label-one', at: '2026-12-25T00:00:00Z', currentMs: 1000
  });
  assert.equal(attached.reused, false);
  assert.equal(attached.label.filename, '001234.pdf');
  assert.equal(attached.label.orderKey, 'local-live');
  assert.equal(attached.label.orderId, '001234');
  assert.equal(attached.label.driveUploadKey, orderLabelDriveIdempotencyKey({ shopId: 'shop-a', orderId: '001234' }));
  assert.equal(localOrders[0].labelId, 'label-one');
  assert.equal(manualLabelData.get('label-one').mimeType, 'application/pdf');
  assert.throws(() => attachOrderLabelFile({ orders: localOrders, labels, manualLabelData, shopId: 'shop-a', orderId: '001234', filename: 'again.pdf', bytes: Buffer.from('pdf'), labelId: 'label-two', currentMs: 1001 }), error => error.code === 'ORDER_LABEL_ALREADY_EXISTS');
  assert.equal(labels.length, 1);
});

test('expired local label bytes can be reattached under the same label and Drive key', () => {
  const localOrder = { id: 'local-live', shopId: 'shop-a', orderId: '001234' };
  const labels = [{ id: 'label-one', orderKey: 'local-live', shopId: 'shop-a', orderId: '001234', filename: '001234.pdf', source: 'seller-center-file', driveStatus: 'pending', driveUploadKey: 'stable-key' }];
  const manualLabelData = new Map([['label-one', { bytes: Buffer.from('old'), mimeType: 'application/pdf', expiresAt: 500 }]]);
  const attached = attachOrderLabelFile({ orders: [localOrder], labels, manualLabelData, shopId: 'shop-a', orderId: '001234', filename: 'download.pdf', bytes: Buffer.from('new'), currentMs: 1000 });
  assert.equal(attached.reused, true);
  assert.equal(attached.label.id, 'label-one');
  assert.equal(attached.label.driveUploadKey, 'stable-key');
  assert.equal(labels.length, 1);
  assert.equal(manualLabelData.get('label-one').bytes.toString(), 'new');
});
