import test from 'node:test';
import assert from 'node:assert/strict';
import { createPuppeteerCdpConnector } from '../integrations/puppeteer-cdp-connector.mjs';

function page(url) { return { url: () => url, isClosed: () => false }; }

test('Puppeteer connector attaches only to an existing allowed Seller Center tab and disconnects without closing profile', async () => {
  let received = null, disconnected = 0, closed = 0;
  const target = page('https://seller-us.tiktok.com/orders');
  const connector = createPuppeteerCdpConnector({
    allowedHosts: ['seller-us.tiktok.com'],
    loadPuppeteer: async () => ({ connect: async options => { received = options; return { pages: async () => [page('about:blank'), target], disconnect: () => { disconnected++; }, close: () => { closed++; } }; } })
  });
  const session = await connector.connect({ browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/profile-1' });
  assert.equal(session.page, target);
  assert.equal(received.browserWSEndpoint, 'ws://127.0.0.1:9222/devtools/browser/profile-1');
  await session.disconnect();
  assert.equal(disconnected, 1);
  assert.equal(closed, 0);
});

test('CDP inspection returns page metadata only for explicitly allowlisted domains', async () => {
  const outside = { url: () => 'https://mail.example/private?token=secret', title: async () => 'Private tab', isClosed: () => false };
  const allowed = { url: () => 'https://seller-us.tiktok.com/orders?buyer=private#section', title: async () => 'Orders', isClosed: () => false };
  const connector = createPuppeteerCdpConnector({
    allowedHosts: ['seller-us.tiktok.com'],
    loadPuppeteer: async () => ({ connect: async () => ({ pages: async () => [outside, allowed], disconnect() {} }) })
  });
  const inspected = await connector.inspect({ browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/x' });
  assert.equal(inspected.matchingTabCount, 1);
  assert.deepEqual(inspected.tabs.map(tab => tab.url), ['https://seller-us.tiktok.com/orders']);
  assert.equal(inspected.tabs[0].title, 'Orders');
  assert.equal(JSON.stringify(inspected.tabs).includes('secret'), false);
  assert.equal(JSON.stringify(inspected.tabs).includes('Private tab'), false);
  await inspected.disconnect();
});

test('Puppeteer connector rejects external CDP endpoints before loading runtime', async () => {
  let loaded = false;
  const connector = createPuppeteerCdpConnector({ allowedHosts: ['seller-us.tiktok.com'], loadPuppeteer: async () => { loaded = true; return {}; } });
  await assert.rejects(connector.connect({ browserWSEndpoint: 'ws://remote.example/devtools/browser/x' }), error => error.code === 'ADSPOWER_CDP_ENDPOINT_REJECTED');
  assert.equal(loaded, false);
});

test('Puppeteer connector refuses ambiguous or unconfigured Seller Center tabs', async () => {
  const connector = createPuppeteerCdpConnector({
    allowedHosts: ['seller-us.tiktok.com'],
    loadPuppeteer: async () => ({ connect: async () => ({ pages: async () => [page('https://seller-us.tiktok.com/orders'), page('https://seller-us.tiktok.com/inbox')], disconnect() {} }) })
  });
  await assert.rejects(connector.connect({ browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/x' }), error => error.code === 'SELLER_CENTER_TAB_AMBIGUOUS');
  const noHosts = createPuppeteerCdpConnector({ loadPuppeteer: async () => { throw new Error('should not load'); } });
  await assert.rejects(noHosts.connect({ browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/x' }), error => error.code === 'SELLER_CENTER_DOMAIN_NOT_CONFIGURED');
});

test('an allowlisted hostname does not allow a parent or sibling hostname', async () => {
  const connector = createPuppeteerCdpConnector({
    allowedHosts: ['seller-us.tiktok.com'],
    loadPuppeteer: async () => ({ connect: async () => ({ pages: async () => [page('https://tiktok.com'), page('https://seller-uk.tiktok.com')], disconnect() {} }) })
  });
  await assert.rejects(connector.connect({ browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/x' }), error => error.code === 'SELLER_CENTER_PAGE_REQUIRED');
});

test('an exact Orders pathname selects the list tab without selecting an order detail tab', async () => {
  const list = { ...page('https://seller-us.tiktok.com/order?selected_sort=6'), title: async () => 'Orders' };
  const detail = page('https://seller-us.tiktok.com/order/detail?order_no=private');
  const connector = createPuppeteerCdpConnector({
    allowedHosts: ['seller-us.tiktok.com'], allowedPathnames: ['/order'],
    loadPuppeteer: async () => ({ connect: async () => ({ pages: async () => [detail, list], disconnect() {} }) })
  });
  const attached = await connector.connect({ browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/x' });
  assert.equal(attached.page, list);
  await attached.disconnect();
  assert.throws(() => createPuppeteerCdpConnector({ allowedHosts: ['seller-us.tiktok.com'], allowedPathnames: ['*'] }), TypeError);
});

test('a constrained Orders path prefix allows detail routes but excludes sibling sections', async () => {
  const detail = page('https://seller-us.tiktok.com/order/detail?order_no=private');
  const sibling = page('https://seller-us.tiktok.com/orders?tab=all');
  const connector = createPuppeteerCdpConnector({
    allowedHosts: ['seller-us.tiktok.com'], allowedPathnamePrefixes: ['/order'],
    loadPuppeteer: async () => ({ connect: async () => ({ pages: async () => [sibling, detail], disconnect() {} }) })
  });
  const attached = await connector.connect({ browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/x' });
  assert.equal(attached.page, detail);
  await attached.disconnect();
  assert.throws(() => createPuppeteerCdpConnector({ allowedHosts: ['seller-us.tiktok.com'], allowedPathnamePrefixes: ['/order?'] }), TypeError);
});
