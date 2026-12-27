import test from 'node:test';
import assert from 'node:assert/strict';
import { createSellerCenterLocalReadTest } from '../integrations/seller-center-local-read-test.mjs';

test('one-shot local RPA test reads only the selected open profile and disconnects', async () => {
  const calls = [];
  const page = { url: () => 'https://seller-us.tiktok.com/order?private=1', title: async () => 'Orders' };
  const testRunner = createSellerCenterLocalReadTest({
    profileAdapter: { inspectExistingBrowserSession: async id => { calls.push(['inspect', id]); return { profileOpen: true, endpointPresent: true, browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/x' }; } },
    connector: { connect: async input => { calls.push(['connect', input.browserWSEndpoint]); return { page, disconnect: async () => { calls.push(['disconnect']); } }; } },
    uiAdapter: {
      handleNotifications: async input => { calls.push(['notices', input.maxDismissals]); return []; },
      verifyShop: async input => { calls.push(['verify', input.expectedShopName]); return { shopName: input.expectedShopName }; },
      readOrderPreview: async input => { calls.push(['preview', input.maxRows]); return { scope: 'current-page-only', headers: ['Order','Customer'], rows: [{ orderId: '123456789012345678', status: 'To ship', needsLineItemReview: true }] }; }
    }
  });
  const result = await testRunner.run({ profileId: 'profile-1', shopId: 'shop-1', shopName: 'Example Nail Shop' });
  assert.equal(result.readOnly, true);
  assert.equal(result.profilePreserved, true);
  assert.equal(result.page.url, 'https://seller-us.tiktok.com/order');
  assert.deepEqual(calls.map(call => call[0]), ['inspect','connect','notices','verify','preview','disconnect']);
  assert.deepEqual(calls.find(call => call[0] === 'notices'), ['notices', 0]);
});

test('local RPA test refuses a closed profile and disconnects after UI failure', async () => {
  let connected = 0;
  const closed = createSellerCenterLocalReadTest({
    profileAdapter: { inspectExistingBrowserSession: async () => ({ profileOpen: false }) },
    connector: { connect: async () => { connected++; } },
    uiAdapter: { handleNotifications() {}, verifyShop() {}, readOrderPreview() {} }
  });
  await assert.rejects(closed.run({ profileId: 'profile-1' }), error => error.code === 'ADSPOWER_PROFILE_NOT_OPEN');
  assert.equal(connected, 0);
  let disconnected = 0;
  const broken = createSellerCenterLocalReadTest({
    profileAdapter: { inspectExistingBrowserSession: async () => ({ profileOpen: true, endpointPresent: true, browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/x' }) },
    connector: { connect: async () => ({ page: {}, disconnect: async () => { disconnected++; } }) },
    uiAdapter: { handleNotifications: async () => { throw Object.assign(new Error('Stop'), { code: 'SELLER_CENTER_NOTICE_WAITING_STAFF' }); }, verifyShop() {}, readOrderPreview() {} }
  });
  await assert.rejects(broken.run({ profileId: 'profile-1' }), error => error.code === 'SELLER_CENTER_NOTICE_WAITING_STAFF');
  assert.equal(disconnected, 1);
});

test('read-only order detail test verifies the same mapped shop and always disconnects without closing profile', async () => {
  const calls = [];
  const runner = createSellerCenterLocalReadTest({
    profileAdapter: { inspectExistingBrowserSession: async () => ({ profileOpen: true, endpointPresent: true, browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/x' }) },
    connector: { connect: async () => ({
      page: { url: () => 'https://seller-us.tiktok.com/order/detail?order_no=private', title: async () => 'Order details' },
      disconnect: async () => { calls.push('disconnect'); }
    }) },
    uiAdapter: {
      handleNotifications: async input => { calls.push(`notices:${input.maxDismissals}`); return []; },
      verifyShop: async input => ({ shopId: input.expectedShopId, shopName: input.expectedShopName }),
      readOrderPreview() {},
      openOrderAndReadDetailPreview: async input => {
        calls.push(`detail:${input.orderId}:${input.maxRows}`);
        return { scope: 'visible-order-detail', orderId: input.orderId, openedViaOrderLink: true, items: [{ lineId: 'line-1', quantity: 2, lineItemReview: false }], lineItemCount: 1, truncated: false, recognizedFields: ['lineId','quantity'], personalDataRead: false, writeEnabled: false };
      }
    }
  });
  const result = await runner.runOrderDetail({ profileId: 'profile-1', shopId: 'shop-1', shopName: 'Example Nail Shop', orderId: '777777777777777655' });
  assert.equal(result.readOnly, true);
  assert.equal(result.profilePreserved, true);
  assert.equal(result.page.url, 'https://seller-us.tiktok.com/order/detail');
  assert.equal(result.orderId, '777777777777777655');
  assert.equal(result.openedViaOrderLink, true);
  assert.deepEqual(calls, ['notices:0', 'detail:777777777777777655:20', 'disconnect']);
});
