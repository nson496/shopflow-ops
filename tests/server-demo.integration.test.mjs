import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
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

async function waitForServer(base, child, timeoutMs = 6000) {
  const start = Date.now();
  let childOutput = '';
  child.stdout.on('data', chunk => { childOutput += chunk.toString(); });
  child.stderr.on('data', chunk => { childOutput += chunk.toString(); });
  while (Date.now() - start < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`ShopFlow test server exited early: ${childOutput}`);
    try { const response = await fetch(`${base}/api/health`); if (response.ok) return; } catch {}
    await delay(40);
  }
  throw new Error(`ShopFlow test server did not start: ${childOutput}`);
}

async function postJSON(base, route, body) {
  const response = await fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const json = await response.json();
  if (!response.ok) throw new Error(`${route} returned ${response.status}: ${json.error || 'unknown error'}`);
  return json;
}

async function waitForRun(base, runId, timeoutMs = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const response = await fetch(`${base}/api/demo/runs/${encodeURIComponent(runId)}`);
    const { run } = await response.json();
    if (['completed', 'stopped', 'error'].includes(run.status)) return run;
    await delay(20);
  }
  throw new Error(`Demo run ${runId} did not finish in time.`);
}

test('local HTTP simulator sync, package, label, inbox, preview, and XLSX stay isolated from workspace data', { timeout: 20000 }, async () => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'shopflow-local-demo-'));
  let child;
  try {
    await Promise.all(['server.mjs', 'integrations', 'public', 'package.json'].map(entry => cp(path.join(projectRoot, entry), path.join(tempRoot, entry), { recursive: true })));
    await mkdir(path.join(tempRoot, 'data'), { recursive: true });
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ['server.mjs'], { cwd: tempRoot, env: { ...process.env, APP_MODE: 'demo', PORT: String(port), HOST: '127.0.0.1', DEMO_STEP_DELAY_MS: '0', SELLER_CENTER_PREVIEW_ENABLED: 'false', SELLER_CENTER_AUTHORIZATION_CONFIRMED: 'false', SELLER_CENTER_ALLOWED_HOSTS: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', APP_ENCRYPTION_KEY: '', GOOGLE_ORDERS_SPREADSHEET_ID: '', GOOGLE_IDEAS_SPREADSHEET_ID: '', GOOGLE_DRIVE_FOLDER_ID: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    await waitForServer(base, child);

    const simulatorPage = await fetch(`${base}/seller-center-demo`);
    assert.equal(simulatorPage.status, 200);
    assert.match(await simulatorPage.text(), /Local Simulator/);
    const opsScript=await fetch(`${base}/ops.js`);
    assert.equal(opsScript.status,200);
    assert.match(await opsScript.text(),/orders-dry-run/);

    const initialState = await (await fetch(`${base}/api/state`)).json();
    assert.equal(initialState.integrations.browserSession.serverIntegrated, true);
    assert.equal(initialState.integrations.browserSession.enabled, false);
    assert.equal(initialState.integrations.browserControl.live.enabled, false);
    assert.equal(initialState.integrations.sellerCenterUi.integrated, true);
    assert.equal(initialState.integrations.sellerCenterUi.enabled, false);
    assert.equal(initialState.integrations.sellerCenterCapabilities.find(item => item.key === 'inbox_send').liveActionEnabled, false);
    assert.equal(initialState.integrations.sellerCenterPreview.ready, false);
    assert.ok(initialState.integrations.sellerCenterPreview.reasons.length >= 3);
    const initialOrderCount = initialState.orders.length;
    const liveSync = await fetch(`${base}/api/orders/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profileIds: ['profile-that-must-not-open'] }) });
    assert.equal(liveSync.status, 423);
    assert.equal((await liveSync.json()).code, 'SELLER_CENTER_ORDER_SYNC_DISABLED');
    const disabledPreview = await fetch(`${base}/api/seller-center/preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profileId: 'profile-that-must-not-open', shopId: 'shop-us', confirmShopMapping: true }) });
    assert.equal(disabledPreview.status, 423);
    assert.equal((await disabledPreview.json()).code, 'SELLER_CENTER_PREVIEW_DISABLED');
    const afterDisabled = await (await fetch(`${base}/api/state`)).json();
    assert.equal(afterDisabled.orders.length, initialOrderCount);

    const dryRunShop=initialState.shops.find(item=>item.id==='shop-us');
    await postJSON(base,'/api/profiles/link',{id:'dry-run-shop-us',name:'Dry Run Shop US',shopId:'shop-us',platform:'TikTok Shop',region:dryRunShop.market});
    const beforeDryRun=await (await fetch(`${base}/api/state`)).json();
    const dryRun=await postJSON(base,'/api/automation/orders/dry-run',{shopId:'shop-us',profileId:'dry-run-shop-us',status:'awaiting_shipment',pageSize:1});
    assert.equal(dryRun.live,false);
    assert.equal(dryRun.readOnly,true);
    assert.equal(dryRun.persisted,false);
    assert.equal(dryRun.source,'seller-center-local-demo');
    assert.equal(dryRun.ordersRead,2);
    assert.equal(dryRun.pagesRead,2);
    assert.equal(dryRun.sheetPreview.tab,'#Order_T12');
    assert.equal(dryRun.sheetPreview.rows.length,2);
    assert.deepEqual(dryRun.sheetPreview.rows.map(row=>row.orderId),['SC-DEMO-US-1001','SC-DEMO-US-1002']);
    assert.ok(dryRun.sheetPreview.rows.every(row=>row.action==='append'));
    assert.ok(dryRun.sheetPreview.rows.every(row=>row.packageGroupHighlight));
    assert.ok(dryRun.packageSuggestions.some(item=>item.orderIds.length===2&&item.trackingIsProposal));
    assert.deepEqual(dryRun.sideEffects,{shopFlowWrites:0,sheetWrites:0,driveUploads:0,platformWrites:0,profileStarts:0,profileCloses:0});
    const afterDryRun=await (await fetch(`${base}/api/state`)).json();
    for(const key of ['orders','sheetSyncKeys','demoRuns','audit','automationConfirmations'])assert.deepEqual(afterDryRun[key],beforeDryRun[key],`dry-run changed state.${key}`);
    const invalidDryRun=await fetch(`${base}/api/automation/orders/dry-run`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({shopId:'shop-uk',profileId:'dry-run-shop-us'})});
    assert.equal(invalidDryRun.status,422);
    assert.equal((await invalidDryRun.json()).code,'PROFILE_SHOP_MAPPING_INVALID');

    for (const shopId of ['shop-us', 'shop-uk']) {
      const shop = initialState.shops.find(item => item.id === shopId);
      await postJSON(base, '/api/profiles/link', { id: `demo-${shopId}`, name: `Demo ${shopId}`, shopId, platform: 'TikTok Shop', region: shop.market });
      const sync = await postJSON(base, '/api/automation/demo/run', { workflow: 'orders', shopId, profileId: `demo-${shopId}`, targetCount: 100 });
      const syncRun = await waitForRun(base, sync.run.id);
      assert.equal(syncRun.status, 'completed');
      const read = syncRun.results[0].result;
      assert.ok(read.previewRows.length > 0);
      await postJSON(base, '/api/automation/demo/confirm', { previewId: read.previewId, idempotencyKey: read.idempotencyKey, shopId, profileId: `demo-${shopId}`, confirm: true });
    }
    let stateResponse = await fetch(`${base}/api/state`);
    let state = await stateResponse.json();
    let demoOrders = state.orders.filter(order => order.sourceSystem === 'seller-center-demo');
    assert.equal(demoOrders.length, 3);

    const repeat = await postJSON(base, '/api/automation/demo/run', { workflow: 'orders', shopId: 'shop-us', profileId: 'demo-shop-us', targetCount: 100 });
    const repeatRun = await waitForRun(base, repeat.run.id);
    assert.equal(repeatRun.status, 'completed');
    const repeatedPreview = repeatRun.results[0].result;
    const duplicate = await postJSON(base, '/api/automation/demo/confirm', { previewId: repeatedPreview.previewId, idempotencyKey: repeatedPreview.idempotencyKey, shopId: 'shop-us', profileId: 'demo-shop-us', confirm: true });
    assert.equal(duplicate.duplicate, true);
    state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.orders.filter(order => order.sourceSystem === 'seller-center-demo').length, 3);

    const packageSuggestion = state.demoPackageSuggestions.find(item => item.id === 'pkg-suggest-us-01');
    const packageRun = await postJSON(base, `/api/demo/packages/${packageSuggestion.id}/confirm`, { confirm: true });
    assert.equal((await waitForRun(base, packageRun.runId)).status, 'completed');
    state = await (await fetch(`${base}/api/state`)).json();
    const packageOrders = state.orders.filter(order => order.sourceSystem === 'seller-center-demo' && packageSuggestion.orderIds.includes(order.orderId));
    assert.equal(packageOrders.length, 2);
    assert.equal(new Set(packageOrders.map(order => order.orderId)).size, 2);
    assert.equal(new Set(packageOrders.map(order => order.tracking)).size, 1);

    const labelRun = await postJSON(base, `/api/demo/orders/${packageOrders[0].id}/label`, { confirm: true });
    const labelWorkflow = await waitForRun(base, labelRun.runId);
    assert.equal(labelWorkflow.status, 'completed');
    const labelId = labelWorkflow.results[0].result.labelId;
    const labelFile = await fetch(`${base}/api/labels/${labelId}`);
    assert.equal(labelFile.status, 200, `labelId=${labelId}; response=${await labelFile.clone().text()}`);
    assert.equal(Buffer.from(await labelFile.arrayBuffer()).subarray(0, 8).toString('ascii'), '%PDF-1.4');

    const inbox = await postJSON(base, '/api/automation/demo/run', { workflow: 'inbox', shopId: 'shop-us', profileId: 'demo-shop-us', targetCount: 100 });
    const inboxRun = await waitForRun(base, inbox.run.id);
    assert.equal(inboxRun.status, 'completed');
    const inboxPreview = inboxRun.results[0].result;
    await postJSON(base, '/api/automation/demo/confirm', { previewId: inboxPreview.previewId, idempotencyKey: inboxPreview.idempotencyKey, shopId: 'shop-us', profileId: 'demo-shop-us', confirm: true });
    const reply = await postJSON(base, '/api/demo/messages/send', { conversationId: 'SC-MSG-US-01', text: 'Thanks for checking.', requestId: 'integration-reply-1', confirm: true });
    assert.equal((await waitForRun(base, reply.runId)).status, 'completed');
    state = await (await fetch(`${base}/api/state`)).json();
    const conversation = state.messages.find(item => item.id === 'SC-MSG-US-01');
    assert.equal(conversation.messages.at(-1).delivery, 'sent_demo');

    await postJSON(base, '/api/products/prd-3/review', { status: 'approved', rightsConfirmed: true });
    const listingTitle = 'Verified press on nail art design with chrome details for daily wear and gift-ready packaging '.repeat(2).slice(0, 145);
    await postJSON(base, '/api/products/prd-3/listing', { shopIds: ['shop-us', 'shop-th'], shopTitles: { 'shop-us': listingTitle, 'shop-th': listingTitle }, shopPrices: { 'shop-us': '18.90 USD', 'shop-th': '590 THB' }, shopLimits: { 'shop-us': 5, 'shop-th': 5 }, status: 'draft · demo' });
    const listingRun = await postJSON(base, '/api/demo/listings/publish', { productId: 'prd-3', shopIds: ['shop-us', 'shop-th'], requestId: 'integration-listing-prd-3', confirm: true });
    const listingWorkflow = await waitForRun(base, listingRun.runId);
    assert.equal(listingWorkflow.status, 'completed');
    assert.equal(listingWorkflow.results.length, 2);
    const sellerCenter = await (await fetch(`${base}/api/demo/seller-center`)).json();
    assert.equal(sellerCenter.listings.length, 2);
    assert.ok(sellerCenter.listings.every(item => item.status === 'published_demo' && item.url.startsWith('http://127.0.0.1:')));

    const preview = await postJSON(base, '/api/sheets/preview', {});
    assert.equal(preview.mode, 'preview-only');
    assert.equal(preview.canWrite, false);
    assert.ok(preview.counts.needsReview >= 1);
    const xlsx = await fetch(`${base}/api/sheets/export-preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(xlsx.status, 200);
    assert.equal(Buffer.from(await xlsx.arrayBuffer()).subarray(0, 2).toString('ascii'), 'PK');
    assert.equal(state.integrations.browserControl.live.enabled, false);
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(1200)]);
    }
    if (tempRoot.startsWith(tmpdir())) await rm(tempRoot, { recursive: true, force: true });
  }
});
