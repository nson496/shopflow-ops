import test from 'node:test';
import assert from 'node:assert/strict';
import { createSellerCenterDemo } from '../integrations/seller-center-demo.mjs';
import { createDemoBrowserControlAdapter } from '../integrations/browser-control.mjs';
import { createDemoWorkflowRunner } from '../integrations/demo-workflow-runner.mjs';
import { mergeSellerCenterOrders, mergeSellerCenterConversations } from '../integrations/seller-center-sync.mjs';
import { mapRowByHeader } from '../integrations/google-workspace.mjs';

const waitFor = async (condition, timeoutMs = 3000) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = condition();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for demo workflow.');
};

test('orders paginate, filter by status, and keep line items under separate order IDs', async () => {
  const seller = createSellerCenterDemo();
  const firstPage = await seller.readOrders({ shopId: 'shop-us', page: 1, pageSize: 1 });
  const secondPage = await seller.readOrders({ shopId: 'shop-us', page: 2, pageSize: 1 });
  assert.equal(firstPage.hasMore, true);
  assert.equal(secondPage.orders.length, 1);
  assert.notEqual(firstPage.orders[0].orderId, secondPage.orders[0].orderId);
  assert.equal((await seller.readOrders({ shopId: 'shop-us', status: 'cancelled' })).total, 0);
  assert.equal(firstPage.orders[0].recipient.masked, true);
});

test('ShopFlow sync deduplicates on shop/order/line and flags a missing line ID', async () => {
  const seller = createSellerCenterDemo();
  const snapshot = await seller.snapshot();
  const orders = [];
  const shop = snapshot.shops.find(item => item.id === 'shop-uk');
  const remote = await seller.readAllOrders({ shopId: shop.id });
  const createId = prefix => `${prefix}-test-${orders.length}`;
  const first = mergeSellerCenterOrders({ orders, shops: snapshot.shops, shopId: shop.id, remoteOrders: remote, createId });
  const rowCount = orders.reduce((sum, order) => sum + order.items.length, 0);
  const second = mergeSellerCenterOrders({ orders, shops: snapshot.shops, shopId: shop.id, remoteOrders: remote, createId });
  assert.equal(first.added, 1);
  assert.equal(first.ambiguous, 1);
  assert.equal(second.added, 0);
  assert.equal(orders.reduce((sum, order) => sum + order.items.length, 0), rowCount);
  assert.equal(orders[0].needsLineItemReview, true);
  assert.equal(orders[0].items.find(item => item.lineItemReview).lineItemReview, true);
  const protectedOrder = { ...orders[0], owner: 'Nhân viên', note: 'Ghi chú thủ công', tracking: 'MANUAL-TRACK', trackingSource: 'manual', items: orders[0].items.map(item => ({ ...item })) };
  const protectedOrders = [protectedOrder];
  mergeSellerCenterOrders({ orders: protectedOrders, shops: snapshot.shops, shopId: shop.id, remoteOrders: remote, createId });
  assert.equal(protectedOrders[0].owner, 'Nhân viên');
  assert.equal(protectedOrders[0].note, 'Ghi chú thủ công');
  assert.equal(protectedOrders[0].tracking, 'MANUAL-TRACK');
});

test('live UI order merge keeps identifiers as text, masks buyers, flags missing line IDs, and is idempotent', async () => {
  const seller = createSellerCenterDemo();
  const snapshot = await seller.snapshot();
  const orders = [];
  const shopId = 'shop-us';
  const remoteOrders = [{ orderId: '0000012345', status: 'unknown', statusLabel: 'Waiting for review', tracking: '001-TRACK', items: [{ lineId: '', product: 'Visible product', quantity: 1, lineItemReview: true }] }];
  const createId = prefix => `${prefix}-live-${orders.length}`;
  const first = mergeSellerCenterOrders({ orders, shops: snapshot.shops, shopId, remoteOrders, createId, sourceSystem: 'seller-center-ui', sourceMode: 'ads-power-browser' });
  const second = mergeSellerCenterOrders({ orders, shops: snapshot.shops, shopId, remoteOrders, createId, sourceSystem: 'seller-center-ui', sourceMode: 'ads-power-browser' });
  assert.equal(first.added, 1);
  assert.equal(first.ambiguous, 1);
  assert.equal(second.added, 0);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].orderId, '0000012345');
  assert.equal(orders[0].tracking, '001-TRACK');
  assert.equal(orders[0].sourceMode, 'ads-power-browser');
  assert.equal(orders[0].status, 'needs_info');
  assert.equal(orders[0].recipient.masked, true);
  assert.equal(orders[0].items[0].lineItemReview, true);
});

test('Inbox sync is idempotent and keeps each shop source', async () => {
  const seller = createSellerCenterDemo();
  const snapshot = await seller.snapshot();
  const messages = [];
  const shop = snapshot.shops.find(item => item.id === 'shop-us');
  const remote = await seller.listConversations({ shopId: shop.id });
  const first = mergeSellerCenterConversations({ messages, shops: snapshot.shops, shopId: shop.id, remoteMessages: remote });
  const second = mergeSellerCenterConversations({ messages, shops: snapshot.shops, shopId: shop.id, remoteMessages: remote });
  assert.deepEqual(first, { added: 1, updated: 0 });
  assert.deepEqual(second, { added: 0, updated: 1 });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].shopId, shop.id);
  assert.equal(messages[0].sourceSystem, 'seller-center-demo');
});

test('Sheet mapping uses header names, stores identifiers as text, and preserves manual/shape fields', () => {
  const headers = ['ID Order', 'Tracking', 'Xưởng', 'Tình trạng', 'Shape', 'Dimension', 'SKU'];
  const mapping = { 'ID Order': 'orderId', Tracking: 'tracking', Xưởng: 'sku', 'Tình trạng': 'note', Shape: 'shape', Dimension: 'shape', SKU: 'sku' };
  const row = mapRowByHeader(headers, mapping, { orderId: '001234567890', tracking: '0000987654321', sku: 'NA-01', note: 'MUST NOT OVERWRITE', shape: 'Oval' });
  assert.equal(row['ID Order'], '001234567890');
  assert.equal(row.Tracking, '0000987654321');
  assert.equal(row.Xưởng, '');
  assert.equal(row['Tình trạng'], '');
  assert.equal(row.Shape, '');
  assert.equal(row.Dimension, '');
  assert.equal(row.SKU, 'NA-01');
});

test('package suggestion requires confirmation and keeps both orders distinct with shared tracking', async () => {
  const seller = createSellerCenterDemo();
  await assert.rejects(seller.confirmPackageSuggestion('pkg-suggest-us-01'), /nhân viên bấm xác nhận/);
  const confirmed = await seller.confirmPackageSuggestion('pkg-suggest-us-01', { confirm: true });
  const orders = (await seller.snapshot()).orders.filter(order => confirmed.orderIds.includes(order.orderId));
  assert.equal(orders.length, 2);
  assert.equal(new Set(orders.map(order => order.orderId)).size, 2);
  assert.equal(new Set(orders.map(order => order.packageId)).size, 1);
  assert.deepEqual(new Set(orders.map(order => order.tracking)), new Set([confirmed.proposedTracking]));
});

test('reply is local, requires confirmation, and is idempotent by request ID', async () => {
  const seller = createSellerCenterDemo();
  await assert.rejects(seller.sendReply({ conversationId: 'SC-MSG-US-01', text: 'Thanks' }), /xác nhận/);
  const input = { conversationId: 'SC-MSG-US-01', text: 'Thanks for checking.', requestId: 'reply-1', confirm: true };
  const sent = await seller.sendReply(input);
  const duplicate = await seller.sendReply(input);
  assert.equal(sent.sent, true);
  assert.equal(sent.message.delivery, 'sent_demo');
  assert.equal(duplicate.duplicate, true);
  assert.equal((await seller.snapshot()).conversations[0].messages.filter(message => message.requestId === 'reply-1').length, 1);
});

test('listing requires staff confirmation, approved rights, and returns an idempotent local result', async () => {
  const seller = createSellerCenterDemo();
  const product = { id: 'prd-demo', status: 'approved', rightsConfirmed: true };
  const listing = { title: 'Nail art press on design verified product with silver chrome details for daily wear '.repeat(2).slice(0, 145), price: '18.50 USD', skuLimit: 5 };
  await assert.rejects(seller.publishListing({ product, shopId: 'shop-us', listing }), /nhân viên bấm xác nhận/);
  const first = await seller.publishListing({ product, shopId: 'shop-us', listing, confirm: true });
  const duplicate = await seller.publishListing({ product, shopId: 'shop-us', listing, confirm: true });
  const secondShop = await seller.publishListing({ product, shopId: 'shop-uk', listing: { ...listing, price: '15 GBP' }, confirm: true });
  assert.match(first.listingId, /^DEMO-LIST-/);
  assert.equal(duplicate.listingId, first.listingId);
  assert.equal(duplicate.duplicate, true);
  assert.equal(secondShop.shopId, 'shop-uk');
  assert.equal((await seller.snapshot()).listings.length, 2);
});

test('shared package label is a PDF tied to both order IDs and one tracking number', async () => {
  const seller = createSellerCenterDemo();
  const group = await seller.confirmPackageSuggestion('pkg-suggest-us-01', { confirm: true });
  const label = await seller.createLabel({ shopId: 'shop-us', packageId: group.packageId });
  const downloaded = await seller.getLabel(label.id);
  assert.equal(label.orderIds.length, 2);
  assert.match(label.filename, /SC-DEMO-US-1001_SC-DEMO-US-1002\.pdf/);
  assert.equal(label.tracking, group.proposedTracking);
  assert.equal(downloaded.bytes.subarray(0, 8).toString('ascii'), '%PDF-1.4');
  assert.deepEqual((await seller.getLabel(label.id)).orderIds, label.orderIds);
});

test('browser adapter rejects a shop mismatch and preserves an already-open simulator profile', async () => {
  const seller = createSellerCenterDemo();
  const browser = createDemoBrowserControlAdapter(seller);
  const session = await browser.connectProfile({ shopId: 'shop-us' });
  await assert.rejects(browser.verifyShop({ profileId: session.profileId, expectedShopId: 'shop-uk' }), error => error.code === 'SHOP_MISMATCH');
  await browser.closeProfile({ profileId: session.profileId, openedByRun: session.openedByRun });
  await seller.seedPreopenedProfile('shop-th');
  const already = await browser.connectProfile({ shopId: 'shop-th' });
  assert.equal(already.alreadyActive, true);
  await browser.closeProfile({ profileId: already.profileId, openedByRun: already.openedByRun });
  assert.equal((await seller.verifyShop(already.profileId, 'shop-th')).verified, true);
});

test('workflow pause/resume records steps and closes only profiles it opened', async () => {
  const seller = createSellerCenterDemo();
  const browser = createDemoBrowserControlAdapter(seller);
  const runs = [];
  const runner = createDemoWorkflowRunner({ browser, getRuns: () => runs, persist: async () => {}, stepDelayMs: 40 });
  const run = await runner.start({ type: 'test', shopIds: ['shop-us', 'shop-uk'], steps: ['Read orders', 'Save results'], execute: async ({ shopId }) => ({ shopId }) });
  await waitFor(() => run.steps.some(step => step.status === 'running'));
  await runner.control(run.id, 'pause');
  await waitFor(() => run.status === 'paused');
  await runner.control(run.id, 'resume');
  await waitFor(() => ['completed', 'error', 'stopped'].includes(run.status));
  assert.equal(run.status, 'completed');
  assert.equal(run.results.length, 2);
  assert.equal(run.progress, 100);
  assert.equal(run.steps.every(step => step.status === 'completed'), true);
});

test('stop-all waits for the active step and profile close before reporting stopped', async () => {
  const seller = createSellerCenterDemo();
  const browser = createDemoBrowserControlAdapter(seller);
  const runs = [];
  const runner = createDemoWorkflowRunner({ browser, getRuns: () => runs, persist: async () => {}, stepDelayMs: 70 });
  const run = await runner.start({ type: 'test-stop', shopIds: ['shop-us', 'shop-uk'], steps: ['Read orders', 'Save results'], execute: async () => ({ ok: true }) });
  await waitFor(() => run.steps.length > 0);
  await runner.control(run.id, 'stop');
  await waitFor(() => run.status === 'stopped');
  assert.deepEqual(run.cancelledShopIds, ['shop-uk']);
  assert.equal(run.currentProfileId, '');
  assert.equal(run.finishedAt.length > 0, true);
});

test('demo workflows share a sequential queue and a queued run can be cancelled before opening a profile', async () => {
  const seller = createSellerCenterDemo();
  const browser = createDemoBrowserControlAdapter(seller);
  const runs = [];
  const runner = createDemoWorkflowRunner({ browser, getRuns: () => runs, persist: async () => {}, stepDelayMs: 55 });
  const executed = [];
  const job = shopIds => runner.start({ type: 'queued-test', shopIds, steps: ['First step', 'Second step'], execute: async ({ shopId }) => { executed.push(shopId); await new Promise(resolve => setTimeout(resolve, 15)); return { shopId }; } });
  const first = await job(['shop-us']);
  const second = await job(['shop-uk']);
  assert.equal(second.status, 'queued');
  await waitFor(() => first.status === 'running' && second.status === 'queued');
  const stopped = await runner.control(second.id, 'stop');
  assert.equal(stopped.status, 'stopped');
  await waitFor(() => first.status === 'completed');
  assert.deepEqual(executed, ['shop-us']);
  assert.equal(second.cancelledShopIds[0], 'shop-uk');
});

test('live browser workflow pauses for staff on verification and retries the same shop without duplicating results', async () => {
  const runs = [];
  const calls = { connect: [], verify: 0, close: 0, read: 0 };
  let needsStaff = true;
  const browser = {
    async connectProfile({ profileId, shopId }) { calls.connect.push({ profileId, shopId }); return { openedByRun: true }; },
    async verifyShop() { calls.verify++; if (needsStaff) { const error = new Error('Staff must solve challenge.'); error.code = 'SELLER_CENTER_STAFF_ACTION_REQUIRED'; throw error; } return { verified: true }; },
    async closeProfile() { calls.close++; },
    async readOrders() { calls.read++; return ['read-only']; }
  };
  const runner = createDemoWorkflowRunner({ browser, getRuns: () => runs, persist: async () => {}, stepDelayMs: 0 });
  const run = await runner.start({
    type: 'seller_center_order_sync', mode: 'seller-center-live', shopIds: ['shop-us', 'shop-uk'],
    profileByShop: { 'shop-us': 'adspower-us', 'shop-uk': 'adspower-uk' },
    shopNames: { 'shop-us': 'Shop US', 'shop-uk': 'Shop UK' },
    steps: ['Read orders'], execute: async ({ shopId, profileId }) => { await browser.readOrders({ shopId, profileId }); return { shopId, profileId }; }
  });
  await waitFor(() => run.status === 'waiting_staff');
  assert.equal(run.currentProfileId, 'adspower-us');
  assert.equal(run.results.length, 0);
  assert.equal(calls.close, 0);
  assert.equal(run.profileIds[1], 'adspower-uk');
  needsStaff = false;
  await runner.control(run.id, 'resume');
  await waitFor(() => ['completed', 'error'].includes(run.status));
  assert.equal(run.status, 'completed');
  assert.equal(run.results.length, 2);
  assert.deepEqual(calls.connect.map(call => call.profileId), ['adspower-us', 'adspower-us', 'adspower-uk']);
  assert.equal(calls.close, 2);
  assert.equal(calls.read, 2);
  assert.ok(run.errors[0].resolvedAt);
});
