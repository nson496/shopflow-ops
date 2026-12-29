import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import net from 'node:net';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForServer(base, child) {
  const started = Date.now();
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  while (Date.now() - started < 6000) {
    if (child.exitCode !== null) throw new Error(`Setup server exited early: ${output}`);
    try { const response = await fetch(`${base}/api/health`); if (response.ok) return; } catch {}
    await delay(40);
  }
  throw new Error(`Setup server did not start: ${output}`);
}

test('default live setup removes sample records, keeps shop/profile/settings and blocks simulator routes', { timeout: 15000 }, async () => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'shopflow-clean-setup-'));
  let child;
  try {
    await Promise.all(['server.mjs', 'integrations', 'public', 'package.json'].map(entry => cp(path.join(projectRoot, entry), path.join(tempRoot, entry), { recursive: true })));
    await mkdir(path.join(tempRoot, 'data'), { recursive: true });
    const fixture = {
      schemaVersion: 4,
      shops: [{ id: 'shop-us', name: 'Configured shop', market: 'US', currency: 'USD', state: 'configured' }],
      orders: [{ id: 'ord-18372', orderId: 'fixture-order' }, { id: 'real-order-row', orderId: 'real-order', shopId: 'shop-us', items: [] }],
      messages: [{ id: 'msg-1' }, { id: 'real-message', shopId: 'shop-us', messages: [] }],
      products: [{ id: 'prd-1' }, { id: 'real-product', name: 'Configured product', skus: [] }],
      labelFiles: [{ id: 'demo-label', source: 'seller-center-demo' }, { id: 'manual-label', source: 'manual' }],
      settings: { sheetUrl: 'https://docs.google.com/spreadsheets/d/configured/edit', sheetTab: 'Orders', driveFolderUrl: 'https://drive.google.com/drive/folders/configured', mapping: { 'Order ID': 'orderId' } },
      adsPower: { mode: 'adspower_api', apiBase: 'http://127.0.0.1:50325', profiles: [{ id: 'profile-1', name: 'Profile one', platform: 'TikTok Shop', region: 'US', shopId: 'shop-us' }], jobs: [], platformLiveEnabled: false },
      demoRuns: [{ id: 'demo-run' }], demoActionRequests: [{ id: 'demo-action' }],
      audit: [{ id: 'seed-audit', actor: 'Admin demo', action: 'Khởi tạo workspace' }, { id: 'mapping-audit', action: 'Profile mapping saved' }]
    };
    await writeFile(path.join(tempRoot, 'data', 'state.json'), JSON.stringify(fixture));
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ['server.mjs'], { cwd: tempRoot, env: {
      ...process.env, APP_MODE: 'live', PORT: String(port), HOST: '127.0.0.1',
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', APP_ENCRYPTION_KEY: '',
      GOOGLE_ORDERS_SPREADSHEET_ID: '', GOOGLE_IDEAS_SPREADSHEET_ID: '', GOOGLE_DRIVE_FOLDER_ID: '',
      GOOGLE_ORDER_WRITES_ENABLED: 'false', SELLER_CENTER_LOCAL_READ_TEST_ENABLED: '',
      SELLER_CENTER_LOCAL_READ_TEST_PROFILE_ID: '', SELLER_CENTER_LOCAL_READ_TEST_SHOP_ID: '',
      SELLER_CENTER_LOCAL_READ_TEST_HOST: '', SELLER_CENTER_ALLOWED_HOSTS: ''
    }, stdio: ['ignore', 'pipe', 'pipe'] });
    await waitForServer(base, child);

    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.mode, 'setup');
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.demoMode, false);
    assert.deepEqual(state.orders.map(item => item.id), ['real-order-row']);
    assert.deepEqual(state.messages.map(item => item.id), ['real-message']);
    assert.deepEqual(state.products.map(item => item.id), ['real-product']);
    assert.deepEqual(state.labelFiles, [], 'expired/local-only Label bytes are not listed in the browser state');
    const persisted = JSON.parse(await readFile(path.join(tempRoot, 'data', 'state.json'), 'utf8'));
    assert.deepEqual(persisted.labelFiles.map(item => item.id), ['manual-label'], 'non-demo Label metadata is preserved in workspace storage');
    assert.equal(state.shops[0].name, 'Configured shop');
    assert.equal(state.adsPower.profiles[0].shopId, 'shop-us');
    assert.equal(state.adsPower.mode, 'adspower_api');
    assert.equal(state.integrations.sellerCenterPreview.ready, true, 'RPA is enabled without per-machine approval metadata');
    assert.equal(state.integrations.sellerCenterLocalReadTest.googleOrderWritesEnabled, true);
    assert.equal(state.settings.sheetTab, 'Orders');
    assert.equal(state.dailyOps.schedule.enabled, false);
    const dailyStatus = await (await fetch(`${base}/api/automation/daily/status`)).json();
    assert.equal(dailyStatus.readiness.ready, false);
    assert.equal((await fetch(`${base}/api/automation/daily/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 409);
    const scheduleResponse = await fetch(`${base}/api/automation/daily/schedule`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, time: '09:00' }) });
    assert.equal(scheduleResponse.status, 423, 'schedule remains blocked until all local read, Sheet, and Drive prerequisites are configured');
    assert.equal(state.settings.mapping['Order ID'], 'orderId');
    assert.deepEqual(state.demoRuns, []);
    assert.deepEqual(state.demoActionRequests, []);
    assert.equal(state.audit.some(item => item.id === 'mapping-audit'), true);
    for (const route of ['/api/demo/seller-center', '/api/automation/orders/dry-run', '/seller-center-demo']) {
      assert.equal((await fetch(`${base}${route}`)).status, 404, `${route} must be disabled in setup mode`);
    }
  } finally {
    if (child && child.exitCode === null) { child.kill(); await new Promise(resolve => child.once('exit', resolve)); }
    await rm(tempRoot, { recursive: true, force: true });
  }
});
