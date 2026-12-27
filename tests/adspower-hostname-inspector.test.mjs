import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectExistingProfileHostnames } from '../integrations/adspower-hostname-inspector.mjs';

const endpoint = 'ws://127.0.0.1:9333/devtools/browser/profile';

test('reads HTTPS hostnames only and disconnects without closing the existing browser', async () => {
  let disconnected = 0, closed = 0, connectedTo = '';
  const pages = [
    { isClosed: () => false, url: () => 'https://seller-us.tiktok.com/orders?buyer=private#secret' },
    { isClosed: () => false, url: () => 'https://seller-us.tiktok.com/messages' },
    { isClosed: () => false, url: () => 'https://example.com/path?token=private' },
    { isClosed: () => true, url: () => 'https://closed.example.com/' },
    { isClosed: () => false, url: () => 'chrome://newtab/' }
  ];
  const result = await inspectExistingProfileHostnames({ browserWSEndpoint: endpoint, loadPuppeteer: async () => ({ connect: async ({ browserWSEndpoint }) => {
    connectedTo = browserWSEndpoint;
    return { pages: async () => pages, disconnect: async () => { disconnected++; }, close: async () => { closed++; } };
  } }) });
  assert.equal(connectedTo, endpoint);
  assert.deepEqual(result.hostnames, ['seller-us.tiktok.com', 'example.com']);
  assert.equal(result.tabCount, 4);
  assert.equal(result.cdpConnected, true);
  assert.equal(result.sellerCenterTabVerified, false);
  assert.equal(result.shopOnPageVerified, false);
  assert.equal(disconnected, 1);
  assert.equal(closed, 0);
  assert.equal(JSON.stringify(result).includes('private'), false);
});

test('rejects non-loopback or malformed CDP endpoint before loading runtime', async () => {
  for (const browserWSEndpoint of ['ws://remote.example.com/devtools/browser/profile', 'http://127.0.0.1:9333/devtools/browser/profile', 'ws://127.0.0.1:9333/devtools/page/profile']) {
    let loaded = false;
    await assert.rejects(inspectExistingProfileHostnames({ browserWSEndpoint, loadPuppeteer: async () => { loaded = true; } }), { code: 'ADSPOWER_CDP_ENDPOINT_REJECTED' });
    assert.equal(loaded, false);
  }
});

test('connection errors are sanitized and do not leak endpoint details', async () => {
  await assert.rejects(inspectExistingProfileHostnames({ browserWSEndpoint: endpoint, loadPuppeteer: async () => ({ connect: async () => { throw new Error('secret URL and token'); } }) }), error => {
    assert.equal(error.code, 'ADSPOWER_BROWSER_CONNECT_FAILED');
    assert.equal(error.message.includes('secret'), false);
    return true;
  });
});
