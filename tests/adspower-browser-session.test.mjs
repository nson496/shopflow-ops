import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdsPowerProfileAdapter } from '../integrations/adspower-profile.mjs';
import { createAdsPowerBrowserSessionAdapter } from '../integrations/adspower-browser-session.mjs';

function adspowerFixture({ active = true } = {}) {
  const calls = [];
  const adapter = createAdsPowerProfileAdapter({
    getConfig: () => ({ mode: 'adspower_api', apiBase: 'http://127.0.0.1:50325' }),
    fetchImpl: async url => {
      calls.push(String(url));
      const body = String(url).includes('/start?')
        ? { code: 0, data: { ws: { puppeteer: 'ws://127.0.0.1:9222/devtools/browser/start-session' }, webdriver: 'must-not-be-read', cookies: 'secret' } }
        : { code: 0, data: { status: active ? 'Active' : 'Inactive', ws: active ? { puppeteer: 'ws://127.0.0.1:9222/devtools/browser/already-open' } : undefined, token: 'secret' } };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  return { adapter, calls };
}

test('AdsPower exposes a local CDP endpoint only to the browser session caller', async () => {
  const { adapter, calls } = adspowerFixture();
  const session = await adapter.openBrowserSession('profile-1');
  assert.equal(session.alreadyActive, true);
  assert.equal(session.opened, false);
  assert.equal(session.browserWSEndpoint, 'ws://127.0.0.1:9222/devtools/browser/already-open');
  assert.equal(JSON.stringify(session).includes('secret'), false);
  assert.equal(calls.length, 1);
});

test('existing-profile inspection checks active state and CDP endpoint without starting a profile', async () => {
  const calls = [];
  const adapter = createAdsPowerProfileAdapter({
    getConfig: () => ({ mode: 'adspower_api', apiBase: 'http://127.0.0.1:50325' }),
    fetchImpl: async url => {
      calls.push(String(url));
      const data = String(url).includes('/local-active')
        ? { list: [{ user_id: 'profile-open' }] }
        : { status: 'Active', ws: { puppeteer: 'ws://127.0.0.1:9222/devtools/browser/profile-open' }, cookies: 'must-not-leak' };
      return new Response(JSON.stringify({ code: 0, data }), { status: 200 });
    }
  });
  const result = await adapter.inspectExistingBrowserSession('profile-open');
  assert.equal(result.profileOpen, true);
  assert.equal(result.endpointPresent, true);
  assert.equal(result.browserWSEndpoint, 'ws://127.0.0.1:9222/devtools/browser/profile-open');
  assert.equal(calls.some(url => url.includes('/start?')), false);
  assert.equal(JSON.stringify(result).includes('must-not-leak'), false);
});

test('existing-profile browser session attaches and disconnects without opening or closing the profile', async () => {
  let opened = 0, closed = 0, disconnected = 0;
  const sessions = createAdsPowerBrowserSessionAdapter({
    profileAdapter: {
      openBrowserSession: async () => { opened++; throw new Error('must not start profile'); },
      inspectExistingBrowserSession: async () => ({ profileOpen: true, endpointPresent: true, browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/existing' }),
      closeProfile: async () => { closed++; }
    },
    connect: async () => ({ page: { id: 'read-only-page' }, disconnect: async () => { disconnected++; } })
  });
  const attached = await sessions.connectExistingProfile({ profileId: 'profile-open', shopId: 'shop-us' });
  assert.equal(attached.openedByRun, false);
  await sessions.disconnectProfile({ profileId: 'profile-open' });
  assert.equal(opened, 0);
  assert.equal(closed, 0);
  assert.equal(disconnected, 1);
});

test('browser session adapter disconnects without closing an already-open profile', async () => {
  const { adapter } = adspowerFixture({ active: true });
  let endpoint = '';
  let disconnected = 0;
  let closed = 0;
  const sessions = createAdsPowerBrowserSessionAdapter({
    profileAdapter: { ...adapter, closeProfile: async () => { closed++; } },
    connect: async ({ browserWSEndpoint }) => { endpoint = browserWSEndpoint; return { page: { id: 'page' }, disconnect: async () => { disconnected++; } }; }
  });
  const attached = await sessions.connectProfile({ profileId: 'profile-2', shopId: 'shop-us' });
  assert.equal(attached.alreadyActive, true);
  assert.equal(sessions.getPage('profile-2').id, 'page');
  assert.equal(endpoint, 'ws://127.0.0.1:9222/devtools/browser/already-open');
  await sessions.disconnectProfile({ profileId: 'profile-2' });
  assert.equal(disconnected, 1);
  assert.equal(closed, 0);
});

test('browser session adapter closes only a profile that it opened itself', async () => {
  const { adapter } = adspowerFixture({ active: false });
  let closed = 0;
  const sessions = createAdsPowerBrowserSessionAdapter({
    profileAdapter: { ...adapter, closeProfile: async () => { closed++; } },
    connect: async () => ({ page: {}, disconnect: async () => {} })
  });
  const attached = await sessions.connectProfile({ profileId: 'profile-3', shopId: 'shop-uk' });
  assert.equal(attached.openedByRun, true);
  await sessions.disconnectProfile({ profileId: 'profile-3' });
  assert.equal(closed, 1);
});

test('browser session keeps a job-opened profile available for staff page selection and still closes it on stop', async () => {
  const { adapter } = adspowerFixture({ active: false });
  let closed = 0, connections = 0;
  const sessions = createAdsPowerBrowserSessionAdapter({
    profileAdapter: { ...adapter, closeProfile: async () => { closed++; } },
    connect: async () => {
      connections++;
      if (connections === 1) { const error = new Error('Open Seller Center.'); error.code = 'SELLER_CENTER_PAGE_REQUIRED'; throw error; }
      return { page: { id: 'page' }, disconnect: async () => {} };
    }
  });
  await assert.rejects(sessions.connectProfile({ profileId: 'profile-staff', shopId: 'shop-us' }), error => error.code === 'SELLER_CENTER_PAGE_REQUIRED');
  assert.equal(closed, 0);
  await sessions.connectProfile({ profileId: 'profile-staff', shopId: 'shop-us' });
  await sessions.disconnectProfile({ profileId: 'profile-staff' });
  assert.equal(closed, 1);
});

test('non-local CDP endpoints are rejected before connecting', async () => {
  const { adapter } = adspowerFixture();
  const bad = createAdsPowerProfileAdapter({
    getConfig: () => ({ mode: 'adspower_api', apiBase: 'http://127.0.0.1:50325' }),
    fetchImpl: async () => new Response(JSON.stringify({ code: 0, data: { status: 'Active', ws: { puppeteer: 'ws://example.invalid/devtools/browser/x' } } }), { status: 200 })
  });
  await assert.rejects(bad.openBrowserSession('profile-4'), /endpoint browser cục bộ hợp lệ/);
  assert.ok(adapter);
});
