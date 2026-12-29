import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import http from 'node:http';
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
  while (Date.now() - started < 8000) {
    if (child.exitCode !== null) throw new Error(`Test server exited early: ${output}`);
    try { if ((await fetch(`${base}/api/health`)).ok) return; } catch {}
    await delay(40);
  }
  throw new Error(`Test server did not start: ${output}`);
}

async function post(base, route, body) {
  const response = await fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

test('Seller Center RPA order sync merges locally, reports Sheet gate, and preserves the selected fake profile', { timeout: 25000 }, async () => {
  const tempRoot = await mkdtemp(path.join(tmpdir(), 'shopflow-seller-preview-'));
  let child;
  const adspowerCalls = [];
  const adspowerServer = http.createServer((req, res) => {
    adspowerCalls.push(req.url);
    const data = req.url.includes('/local-active')
      ? { list: [{ user_id: 'fake-profile' }] }
      : req.url.includes('/browser/active')
        ? { status: 'Active', ws: { puppeteer: 'ws://127.0.0.1:9333/devtools/browser/fake' }, cookies: 'secret-cookie-fixture' }
        : {};
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 0, data }));
  });
  try {
    await Promise.all(['server.mjs', 'integrations', 'public', 'package.json'].map(entry => cp(path.join(projectRoot, entry), path.join(tempRoot, entry), { recursive: true })));
    await mkdir(path.join(tempRoot, 'data'), { recursive: true });
    await writeFile(path.join(tempRoot, 'data', 'state.json'), JSON.stringify({
      shops: [{ id: 'test-shop', name: 'Configured shop', market: 'US', state: 'ready' }],
      orders: [], messages: [], products: [], settings: { mapping: {} },
      adsPower: { mode: 'adspower_api', profiles: [], jobs: [] }
    }));
    await mkdir(path.join(tempRoot, 'node_modules', 'puppeteer-core'), { recursive: true });
    await new Promise(resolve => adspowerServer.listen(0, '127.0.0.1', resolve));
    const adspowerPort = adspowerServer.address().port;
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ['server.mjs'], { cwd: tempRoot, env: {
      ...process.env,
      APP_MODE: 'live', PORT: String(port), HOST: '127.0.0.1',
      ADSPOWER_LOCAL_API_BASE: `http://127.0.0.1:${adspowerPort}`,
      SELLER_CENTER_PREVIEW_ENABLED: 'false', SELLER_CENTER_TIKTOK_WRITTEN_APPROVAL_CONFIRMED: 'false',
      SELLER_CENTER_TIKTOK_APPROVAL_REFERENCE: '',
      SELLER_CENTER_TIKTOK_APPROVED_SCOPES: '',
      SELLER_CENTER_TIKTOK_APPROVED_TARGETS_JSON: '[]',
      SELLER_CENTER_ALLOWED_HOSTS: 'seller-us.tiktok.com',
      SELLER_CENTER_LOCAL_READ_TEST_ENABLED: 'false', SELLER_CENTER_LOCAL_READ_TEST_PROFILE_ID: '', SELLER_CENTER_LOCAL_READ_TEST_SHOP_ID: '', SELLER_CENTER_LOCAL_READ_TEST_HOST: 'seller-us.tiktok.com',
      GOOGLE_ORDER_WRITES_ENABLED: 'false',
      GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', APP_ENCRYPTION_KEY: '', GOOGLE_ORDERS_SPREADSHEET_ID: '', GOOGLE_IDEAS_SPREADSHEET_ID: '', GOOGLE_DRIVE_FOLDER_ID: ''
    }, stdio: ['ignore', 'pipe', 'pipe'] });
    await waitForServer(base, child);
    const initial = await (await fetch(`${base}/api/state`)).json();
    assert.equal(initial.integrations.sellerCenterLocalReadTest.enabled,true);
    assert.equal(initial.integrations.sellerCenterLocalReadTest.profileId,'');
    const shop = initial.shops.find(item => item.state !== 'removed');
    const addedShop=await post(base,'/api/shops',{name:'Second test shop',market:' us ',currency:'usd'});
    assert.equal(addedShop.status,201);
    assert.equal(addedShop.body.shop.market,'US');
    const duplicateShop=await post(base,'/api/shops',{name:' second test shop ',market:'US'});
    assert.equal(duplicateShop.status,409);
    const secondLink=await post(base,'/api/profiles/link',{id:'second-profile',name:'Second test profile',shopId:addedShop.body.shop.id,platform:'TikTok Shop',region:'us'});
    assert.equal(secondLink.status,200);
    const reloaded=await (await fetch(`${base}/api/state`)).json();
    assert.equal(reloaded.shops.find(item=>item.id===addedShop.body.shop.id)?.name,'Second test shop');
    assert.equal(reloaded.adsPower.profiles.find(item=>item.id==='second-profile')?.shopId,addedShop.body.shop.id);
    const secondRpa=await post(base,'/api/seller-center/local-read-test',{profileId:'second-profile',shopId:addedShop.body.shop.id,confirmShopMapping:true,confirmReadOnlyTest:true});
    assert.equal(secondRpa.status,409);
    assert.equal(secondRpa.body.error.code,'ADSPOWER_PROFILE_NOT_OPEN');
    const baselineOrderCount = initial.orders.length;
    const config = await post(base, '/api/adspower/config', { mode: 'adspower_api', apiBase: `http://127.0.0.1:${adspowerPort}` });
    assert.equal(config.status, 200);
    const linked = await post(base, '/api/profiles/link', { id: 'fake-profile', name: 'Fake profile', shopId: shop.id, platform: 'TikTok Shop', region: shop.market });
    assert.equal(linked.status, 200);
    const selection=await post(base,'/api/automation/daily/targets',{profileIds:['second-profile','fake-profile']});
    assert.equal(selection.status,200);
    assert.deepEqual(selection.body.readiness.selectedProfileIds,['second-profile','fake-profile']);
    const selectedState=await (await fetch(`${base}/api/state`)).json();
    assert.deepEqual(selectedState.dailyOps.selectedProfileIds,['second-profile','fake-profile']);
    assert.equal(selectedState.integrations.dailyOps.readiness.targets.length,2);
    const normalized = await post(base, '/api/profiles/link', { id: 'fake-profile', name: 'Fake profile', shopId: shop.id, platform: 'TikTok Shop', region: ' us ' });
    assert.equal(normalized.status,200);
    assert.equal(normalized.body.profile.region,'US');
    const mismatch = await post(base, '/api/profiles/link', { id: 'fake-profile', shopId: shop.id, platform: 'TikTok Shop', region: 'UK' });
    assert.equal(mismatch.status,422);
    const saved=JSON.parse(await readFile(path.join(tempRoot,'data','state.json'),'utf8'));
    assert.equal(saved.adsPower.profiles.find(item=>item.id==='fake-profile').shopId,shop.id);
    assert.equal(saved.adsPower.profiles.find(item=>item.id==='fake-profile').region,'US');

    const fakeModule = `
      const shopName = ${JSON.stringify(shop.name)};
      globalThis.getComputedStyle = () => ({display:'block',visibility:'visible'});
      const headers = ['Order ID','Order status','Buyer name','Order date','Line item ID','Product name','Quantity','Tracking number','Shipping label'];
      const rowValues = ['001234','Awaiting shipment','DO NOT READ BUYER','2026-12-15','line-1','Nail set','2','TRACK-123','Download'];
      let detailMode = false;
      const node = (role,text,name=text,children=[]) => ({role,text,name,children,
        async $$(selector){if(selector.startsWith('::-p-text-normalized'))return [];const foundRole=selector.match(/\\[role="([^"]+)"\\]/)?.[1];const foundName=selector.match(/\\[name="((?:\\\\.|[^"])*)"\\]/)?.[1];return this.children.filter(item=>item.role===foundRole&&(!foundName||item.name===foundName));},
        async evaluate(fn){return fn({innerText:this.text,textContent:this.text,href:this.href||'',getAttribute:key=>key==='aria-label'?this.name:key==='href'?this.href||'':null,matches:()=>false,getBoundingClientRect:()=>({width:10,height:10})});},async click(){}});
      const orderLink=node('link','001234');orderLink.href='https://seller-us.tiktok.com/order/detail?order_no=001234';orderLink.click=async()=>{detailMode=true;};
      const cells = rowValues.map((text,i) => node('cell',text,text,i===0?[orderLink]:i===8?[node('link','Download')]:[]));
      const table = node('table','', '',[...headers.map(text=>node('columnheader',text)),node('row','', '',cells)]);
      const detailHeaders=['Line item ID','Product name','Buyer','Variation','Seller SKU','Quantity'];
      const detailValues=['line-1','Nail set','PRIVATE DETAIL BUYER','Medium','NAIL-1','2'];
      const detailTable=node('table','', '',[...detailHeaders.map(text=>node('columnheader',text)),node('row','', '',detailValues.map(text=>node('cell',text)))]);
      const page = node('page','');page.url=()=> detailMode?'https://seller-us.tiktok.com/order/detail?private=1':'https://seller-us.tiktok.com/order?private=1#top';page.title=async()=> 'Orders';page.isClosed=()=>false;page.goBack=async()=>{detailMode=false;};page.waitForNetworkIdle=async()=>{};
      page.getByText=(text,options={})=>{if(options.exact&&String(text)==='001234'){detailMode=true;return {count:async()=>1};}return {count:async()=>0};};
      const shopButton=node('button',shopName,shopName);const nextButton=node('button','Next','Next');nextButton.evaluate=async fn=>fn({innerText:'Next',textContent:'Next',href:'',getAttribute:key=>key==='aria-label'?'Next':key==='aria-disabled'?'true':null,matches:()=>false,getBoundingClientRect:()=>({width:40,height:20})});
      page.children=[table,shopButton,nextButton];
      const originalPageQuery=page.$$;
      page.$$=async selector=>selector.includes('[role="table"]')?[detailMode?detailTable:table]:selector.includes('[role="button"]')?(selector.includes('name="'+shopName+'"')?[shopButton]:[nextButton]):originalPageQuery.call(page,selector);
      page.getByRole=(role,options={})=>role==='table'?{count:async()=>1,nth:()=>detailMode?detailTable:table,first:()=>detailMode?detailTable:table,allTextContents:async()=>[]}:role==='heading'?{count:async()=>0,allTextContents:async()=>[]}:role==='button'&&options.name===shopName?{count:async()=>1,nth:()=>({isVisible:async()=>true}),first:()=>({isVisible:async()=>true}),isVisible:async()=>true}:role==='button'&&options.name instanceof RegExp&&options.name.test('Next')?{count:async()=>1,nth:()=>nextButton,first:()=>nextButton,isVisible:async()=>true,isDisabled:async()=>true,click:async()=>{}}: {count:async()=>0,nth:()=>({}),first:()=>({}),allTextContents:async()=>[]};
      export async function connect({browserWSEndpoint}) { if (browserWSEndpoint !== 'ws://127.0.0.1:9333/devtools/browser/fake') throw new Error('wrong endpoint'); return { pages: async () => [page], disconnect: async () => {} }; }
    `;
    await writeFile(path.join(tempRoot, 'node_modules', 'puppeteer-core', 'package.json'), JSON.stringify({ name: 'puppeteer-core', version: '0.0.0-test', type: 'module', exports: './index.js' }));
    await writeFile(path.join(tempRoot, 'node_modules', 'puppeteer-core', 'index.js'), fakeModule);

    const hosts = await post(base, '/api/adspower/browser/hostnames', { profileId: 'fake-profile', shopId: shop.id });
    assert.equal(hosts.status, 200);
    assert.equal(hosts.body.adsPowerApi, 'reachable');
    assert.equal(hosts.body.profileOpen, 'open');
    assert.equal(hosts.body.cdpEndpoint, 'present');
    assert.equal(hosts.body.browserConnection, 'connected');
    assert.deepEqual(hosts.body.hostnames, ['seller-us.tiktok.com']);
    assert.equal(hosts.body.sellerCenterTab, 'not_verified');
    assert.equal(hosts.body.shopRecognition, 'not_verified');
    assert.equal(JSON.stringify(hosts.body).includes('9333'), false);
    assert.equal(JSON.stringify(hosts.body).includes('secret-cookie-fixture'), false);
    const diag = await post(base, '/api/seller-center/diagnostics', { profileId: 'fake-profile', shopId: shop.id, confirmShopMapping: true });
    assert.equal(diag.status, 200);
    assert.equal(diag.body.adsPowerApi.status, 'reachable');
    assert.equal(diag.body.profileOpen.status, 'open');
    assert.equal(diag.body.cdpEndpoint.status, 'present');
    assert.equal(diag.body.browserConnection.status, 'connected');
    assert.equal(diag.body.sellerCenterTab.status, 'found');
    assert.equal(diag.body.shopRecognition.status, 'verified', JSON.stringify(diag.body.shopRecognition));
    assert.equal(JSON.stringify(diag.body).includes('9333'), false);

    const preview = await post(base, '/api/seller-center/preview', { profileId: 'fake-profile', shopId: shop.id, confirmShopMapping: true });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.preview.page.url, 'https://seller-us.tiktok.com/order');
    assert.equal(preview.body.preview.page.domain, 'seller-us.tiktok.com');
    assert.equal(preview.body.preview.shop.id, shop.id);
    assert.equal(preview.body.preview.rows[0].values[2], '[đã che / không đọc]');
    assert.equal(JSON.stringify(preview.body).includes('DO NOT READ BUYER'), false);
    assert.equal(JSON.stringify(preview.body).includes('secret-cookie-fixture'), false);
    const localTest = await post(base, '/api/seller-center/local-read-test', { profileId: 'fake-profile', shopId: shop.id, confirmShopMapping: true, confirmReadOnlyTest: true });
    assert.equal(localTest.status, 200, JSON.stringify(localTest.body));
    assert.equal(localTest.body.preview.page.url, 'https://seller-us.tiktok.com/order');
    assert.equal(localTest.body.preview.readOnly, true);
    assert.equal(JSON.stringify(localTest.body).includes('DO NOT READ BUYER'), false);
    const allOrdersPreview = await post(base, '/api/seller-center/local-orders-sheet-preview', { profileId: 'fake-profile', shopId: shop.id, confirmShopMapping: true, confirmReadOnlyTest: true, maxOrders: 10, maxPages: 5 });
    assert.equal(allOrdersPreview.status, 200, JSON.stringify(allOrdersPreview.body));
    assert.equal(allOrdersPreview.body.preview.orderCount, 1);
    assert.equal(allOrdersPreview.body.preview.lineItemCount, 1);
    assert.equal(allOrdersPreview.body.preview.paginationComplete, true);
    assert.equal(allOrdersPreview.body.sheetWriteEnabled, false);
    assert.equal(allOrdersPreview.body.sheetPreview.rows.length, 1);
    assert.equal(allOrdersPreview.body.sheetPreview.rows[0].values.SKU, '');
    assert.equal(JSON.stringify(allOrdersPreview.body).includes('PRIVATE DETAIL BUYER'), false);
    const createdJob = await post(base, '/api/jobs', { profileIds: ['fake-profile'], type: 'order_check', targetSuccesses: 1, targetRows: 0 });
    assert.equal(createdJob.status, 202);
    assert.equal(createdJob.body.jobs[0].status, 'waiting_staff');
    const orderJobId = createdJob.body.jobs[0].id;
    const blockedJobSync = await post(base, '/api/seller-center/local-orders-sync', { jobId: orderJobId, profileId: 'fake-profile', shopId: shop.id, confirmShopMapping: true, confirmReadOnlyTest: true, maxOrders: 10, maxPages: 5 });
    assert.equal(blockedJobSync.status, 409);
    assert.equal(blockedJobSync.body.code, 'ORDER_JOB_GOOGLE_NOT_CONNECTED');
    const syncedOrders = await post(base, '/api/seller-center/local-orders-sync', { profileId: 'fake-profile', shopId: shop.id, confirmShopMapping: true, confirmReadOnlyTest: true, maxOrders: 10, maxPages: 5 });
    assert.equal(syncedOrders.status, 200, JSON.stringify(syncedOrders.body));
    assert.equal(syncedOrders.body.status, 'partial');
    assert.equal(syncedOrders.body.appSync.added, 1);
    assert.equal(syncedOrders.body.appSync.updated, 0);
    assert.equal(syncedOrders.body.shop.name, shop.name);
    assert.equal(syncedOrders.body.profile.name, 'Fake profile');
    assert.equal(syncedOrders.body.sheetSync.status, 'not_connected');
    assert.equal(syncedOrders.body.workspaceWritten, true);
    assert.equal(syncedOrders.body.platformReadOnly, true);
    assert.equal(JSON.stringify(syncedOrders.body).includes('PRIVATE DETAIL BUYER'), false);
    const afterFirstSync = await (await fetch(`${base}/api/state`)).json();
    const syncedOrder = afterFirstSync.orders.find(item => item.shopId === shop.id && item.orderId === '001234' && item.sourceSystem === 'seller-center-rpa');
    assert.ok(syncedOrder);
    assert.equal(syncedOrder.recipient.masked, true);
    // SKU stays in the Google Sheet workflow; the app response omits it.
    assert.equal(Object.hasOwn(syncedOrder.items[0], 'sku'), false);
    assert.equal(afterFirstSync.orders.length, baselineOrderCount + 1);
    const repeatedSync = await post(base, '/api/seller-center/local-orders-sync', { profileId: 'fake-profile', shopId: shop.id, confirmShopMapping: true, confirmReadOnlyTest: true, maxOrders: 10, maxPages: 5 });
    assert.equal(repeatedSync.status, 200, JSON.stringify(repeatedSync.body));
    assert.equal(repeatedSync.body.appSync.added, 0);
    assert.equal(repeatedSync.body.appSync.updated, 0);
    assert.equal(repeatedSync.body.preview.orderCount, 1);
    const detailTest = await post(base, '/api/seller-center/local-order-detail-test', { profileId: 'fake-profile', shopId: shop.id, orderId: '001234', confirmShopMapping: true, confirmReadOnlyTest: true });
    assert.equal(detailTest.status, 200, JSON.stringify(detailTest.body));
    assert.equal(detailTest.body.preview.orderId, '001234');
    assert.equal(detailTest.body.preview.lineItemCount, 1);
    assert.equal(detailTest.body.preview.items[0].quantity, 2);
    assert.equal(detailTest.body.preview.readOnly, true);
    assert.equal(detailTest.body.preview.profilePreserved, true);
    assert.equal(detailTest.body.preview.openedViaOrderLink, true);
    assert.equal(detailTest.body.sheetWriteEnabled, false);
    assert.equal(detailTest.body.sheetPreview.mode, 'preview-only');
    assert.equal(detailTest.body.sheetPreview.rows.length, 1);
    assert.equal(detailTest.body.sheetPreview.rows[0].values.SKU, '');
    assert.equal(JSON.stringify(detailTest.body).includes('PRIVATE DETAIL BUYER'), false);
    assert.equal(adspowerCalls.some(url => url.includes('/start?') || url.includes('/stop?')), false);
    const after = await (await fetch(`${base}/api/state`)).json();
    assert.equal(after.orders.length, baselineOrderCount + 1);
    const savedOrderJob = after.adsPower.jobs.find(item => item.id === orderJobId);
    assert.equal(savedOrderJob.status, 'waiting_staff');
    assert.equal(savedOrderJob.orderSync, undefined);
    const stoppedOrderJob = await post(base, `/api/jobs/${encodeURIComponent(orderJobId)}/stop`, {});
    assert.equal(stoppedOrderJob.status, 200);
    assert.equal(stoppedOrderJob.body.job.status, 'stopped');
  } finally {
    if (child && child.exitCode === null) { child.kill('SIGTERM'); await new Promise(resolve => child.once('exit', resolve)); }
    await new Promise(resolve => adspowerServer.close(resolve));
    await rm(tempRoot, { recursive: true, force: true });
  }
});
