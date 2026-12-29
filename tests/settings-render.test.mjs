import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

test('fresh saved profile mapping wins over AdsPower snapshot while availability is preserved', async () => {
  const source=await readFile(path.join(projectRoot,'public','ops.js'),'utf8');
  const start=source.indexOf('const currentProfiles =');
  const end=source.indexOf('const statusBadge =',start);
  const select=new Function('profilesSnapshot',source.slice(start,end)+';return currentProfiles;')([{id:'p',shopId:'old',platform:'',region:'',available:false}]);
  const result=select({adsPower:{profiles:[{id:'p',shopId:'new',platform:'TikTok Shop',region:'US'}]}});
  assert.equal(result[0].shopId,'new');
  assert.equal(result[0].region,'US');
  assert.equal(result[0].available,false);
});

test('settings page can append the AdsPower card without throwing on a const reassignment', async () => {
  const source = await readFile(path.join(projectRoot, 'public', 'app.js'), 'utf8');
  assert.match(source, /let googleConnectionCard=/);
  assert.doesNotMatch(source, /const googleConnectionCard=/);
  assert.match(source, /googleConnectionCard\+=`<section class="panel settings-card">/);
});

test('settings page renders with an empty setup workspace state', async () => {
  const source = await readFile(path.join(projectRoot, 'public', 'app.js'), 'utf8');
  const start = source.indexOf('function settingsPage(){');
  const end = source.indexOf('function orderDrawer(', start);
  assert.ok(start >= 0 && end > start, 'settings renderer and its helpers must be present');
  const renderSettings = new Function('store', 'esc', 'EXPORT_FIELDS', 'FIELD_KEY', 'appUpdateCard', `${source.slice(start, end)}; return settingsPage();`);
  const state = {
    settings: { headers: [], mapping: {} },
    integrations: { google: {}, browserSession: {}, sellerCenterPreview: {}, adspower: {} },
    audit: []
  };
  const html = renderSettings(() => state, value => String(value ?? ''), [], {}, () => '');
  assert.match(html, /Kết nối Google/);
  assert.match(html, /AdsPower browser/);
  assert.match(html, /Lịch sử thao tác workspace/);
});

test('profile queue renders before any RPA preview exists', async () => {
  const source = await readFile(path.join(projectRoot, 'public', 'ops.js'), 'utf8');
  const start = source.indexOf('const renderJobs = data => {');
  const end = source.indexOf('const mappingSelect =', start);
  assert.ok(start >= 0 && end > start, 'job renderer must be present');
  const renderJobs = new Function(
    'currentProfiles', 'selectedProfileIds', 'orderDetailTestResult', 'allOrdersTestResult',
    'allOrdersSyncResult', 'allOrdersTestStatus', 'esc', 'jobProgress', 'labels',
    'renderRunControls', 'activeSummary', 'data', 'taskDescriptions', 'selectedTaskType',
    `${source.slice(start, end)}; return renderJobs(data);`
  );
  const descriptions = { order_check: 'Tạo job kiểm tra đơn cho nhân viên.' };
  const html = renderJobs(() => [], new Set(), null, null, null, '', String, () => ({}), {}, () => '', () => '', {
    adsPower: { jobs: [] }, integrations: { sellerCenterLocalReadTest: null }, shops: []
  }, descriptions, 'order_check');
  assert.match(html, /2\. Chọn việc cần làm và theo dõi/);
  assert.match(html, /Chưa có job/);
});

test('order job UI shows the Sheet sync action only when both live read and Sheet gates are ready', async () => {
  const source = await readFile(path.join(projectRoot, 'public', 'ops.js'), 'utf8');
  const start = source.indexOf('const renderJobs = data => {');
  const end = source.indexOf('const mappingSelect =', start);
  assert.ok(start >= 0 && end > start, 'job renderer must be present');
  const renderJobs = new Function(
    'currentProfiles', 'selectedProfileIds', 'orderDetailTestResult', 'allOrdersTestResult',
    'allOrdersSyncResult', 'allOrdersTestStatus', 'esc', 'jobProgress', 'labels',
    'renderRunControls', 'activeSummary', 'data', 'jobStatus', 'taskDescriptions', 'selectedTaskType',
    `${source.slice(start, end)}; return renderJobs(data);`
  );
  const profile = { id: 'profile-1', name: 'Profile one', shopId: 'shop-1', platform: 'TikTok Shop', region: 'US' };
  const job = { id: 'job-1', runId: 'run-1', profileId: 'profile-1', profileName: 'Profile one', shopId: 'shop-1', platform: 'TikTok Shop', region: 'US', type: 'order_check', status: 'waiting_staff', targetSuccesses: 1, targetRows: 0, records: [], profileOpenedByJob: true };
  const base = { adsPower: { jobs: [job] }, shops: [{ id: 'shop-1', name: 'Shop one', market: 'US' }], integrations: { sellerCenterLocalReadTest: { enabled: true, profileId: 'profile-1', shopId: 'shop-1', autoOrderSyncReady: false, googleOrderWritesEnabled: false, googleConnected: true } } };
  const descriptions = { order_check: 'Tạo job kiểm tra đơn cho nhân viên.' };
  const render = data => renderJobs(() => [profile], new Set(), null, null, null, '', String, item => ({ progress: { processed: 0, success: 0, errors: 0 }, percent: 0 }), { order_check: 'Kiểm tra đơn' }, () => '', () => '', data, { waiting_staff: 'Chờ nhân viên' }, descriptions, 'order_check');
  const locked = render(base);
  assert.match(locked, /Tự đồng bộ chưa sẵn sàng/);
  assert.doesNotMatch(locked, /data-ops-action="sync-order-job"/);
  const ready = render({ ...base, integrations: { sellerCenterLocalReadTest: { ...base.integrations.sellerCenterLocalReadTest, autoOrderSyncReady: true, googleOrderWritesEnabled: true } } });
  assert.match(ready, /data-ops-action="sync-order-job"/);
  assert.match(ready, /Đọc đơn → ghi Sheet → dừng job/);
});

test('profile refresh handles a 503 with a visible error path and restores the button', async () => {
  const source = await readFile(path.join(projectRoot, 'public', 'ops.js'), 'utf8');
  const start = source.indexOf("if(action==='refresh-profiles'){");
  const end = source.indexOf("if(action==='select-all')", start);
  assert.ok(start >= 0 && end > start, 'refresh action must be present');
  const refreshBranch = source.slice(start, end);
  assert.match(refreshBranch, /catch\(error\)/);
  assert.match(refreshBranch, /finally\{if\(button\.isConnected\)\{button\.disabled=false;button\.textContent='↻ Refresh';\}\}/);
  assert.match(refreshBranch, /response\.error\|\|error\?\.message/);
});

test('HTML, JavaScript, and CSS are served without stale browser caching', async () => {
  const source = await readFile(path.join(projectRoot, 'server.mjs'), 'utf8');
  assert.match(source, /\['\.html','\.js','\.css'\]\.includes\(ext\)\?'no-cache'/);
  const html = await readFile(path.join(projectRoot, 'public', 'index.html'), 'utf8');
  assert.match(html, /src="\/app\.js\?v=[^"]+"/);
  assert.match(html, /src="\/setup\.js\?v=[^"]+"/);
  const { version } = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'));
  assert.ok(html.includes(`src="/ops.js?v=${version}"`));
});

test('completed daily run shows one report with zero new orders and escaped shop text', async () => {
  const source=await readFile(path.join(projectRoot,'public','ops.js'),'utf8');
  const modal={innerHTML:''};
  const document={addEventListener(){},querySelector:selector=>selector==='#modal-root'?modal:null};
  const window={};
  new Function('window','document','fetch','setTimeout',source)(window,document,async()=>({}),()=>{});
  window.ShopFlowOps.observeDailyRun(null);
  window.ShopFlowOps.observeDailyRun({id:'run-1',status:'completed',orderCount:3,newOrderCount:0,sheetWritten:0,labelsUploaded:0,results:[{profileName:'Profile',shopName:'<Shop>',newOrderCount:0,status:'completed'}]});
  assert.match(modal.innerHTML,/Không có đơn mới/);
  assert.match(modal.innerHTML,/&lt;Shop&gt;/);
  assert.doesNotMatch(modal.innerHTML,/<Shop>/);
  modal.innerHTML='';
  window.ShopFlowOps.observeDailyRun({id:'run-1',status:'completed',shopName:'<Shop>'});
  assert.equal(modal.innerHTML,'');
});

test('Automation Center offers every mapped profile for the daily batch', async () => {
  const source=await readFile(path.join(projectRoot,'public','ops.js'),'utf8');
  const window={};
  new Function('window','document','fetch','setTimeout',source)(window,{addEventListener(){}},async()=>({}),()=>{});
  const profiles=[{id:'p1',name:'One',shopId:'s1',platform:'TikTok Shop',region:'US'},{id:'p2',name:'Two',shopId:'s2',platform:'TikTok Shop',region:'US'}];
  const data={demoMode:false,adsPower:{profiles,jobs:[]},shops:[{id:'s1',name:'Shop one',market:'US'},{id:'s2',name:'Shop two',market:'US'}],dailyOps:{},integrations:{dailyOps:{readiness:{ready:true,selectedProfileIds:['p1','p2'],targets:profiles.map(p=>({profileName:p.name,shopName:p.shopId}))}}}};
  const html=window.ShopFlowOps.renderAutomationCenter(data);
  assert.match(html,/value="p1" checked/);
  assert.match(html,/value="p2" checked/);
  assert.match(html,/2 Profile đã chọn/);
  assert.match(html,/daily-save-targets/);
});

test('RPA clicks resolve the current profile and shop and never act on mismatched data', async () => {
  const source=await readFile(path.join(projectRoot,'public','ops.js'),'utf8');
  const handlers={}, calls=[],opened=[],progress={};
  const document={
    addEventListener(event,fn){handlers[event]=fn;},
    querySelector(selector){
      if(selector==='#ops-local-order-detail-id')return {value:'123456789012345678'};
      if(selector==='#ops-local-all-orders-status')return progress;
      return null;
    }
  };
  const window={dispatchEvent(){},shopflowOpenLocalRpaTest:id=>opened.push(id)};
  const fetch=async (url,request)=>{
    if(request.method!=='POST')return {json:async()=>({queue:{}})};
    calls.push({url,body:JSON.parse(request.body)});
    return {ok:false,json:async()=>({error:{message:'Không xác minh được nút Next.'}})};
  };
  new Function('window','document','fetch','setTimeout',source)(window,document,fetch,fn=>fn());
  const config={enabled:true,profileId:'p',shopId:'shop',googleOrderWritesEnabled:false};
  const profile={id:'p',shopId:'shop',name:'Test',platform:'TikTok Shop',region:'US'};
  const data={integrations:{sellerCenterLocalReadTest:config,google:{connected:true,lastCheck:{sheets:{ok:true},drive:{ok:false}}}},adsPower:{profiles:[profile],jobs:[]},shops:[{id:'shop',name:'Shop',market:'US'}]};
  const automation=window.ShopFlowOps.renderAutomationCenter(data);
  assert.match(automation,/Đã đọc Sheet · Chưa truy cập được thư mục Drive/);
  assert.match(automation,/data-ops-action="run-local-rpa-test"/);
  const click=async(opsAction,profileId='p')=>{
    const button={dataset:{opsAction,profileId},textContent:'Test',disabled:false};
    await handlers.click({target:{closest:()=>button}});
    assert.equal(button.disabled,false);
    return button;
  };
  await click('run-local-rpa-test','other');
  profile.shopId='other';
  await click('run-local-rpa-test');
  await click('run-local-orders-sync');
  profile.shopId='shop';
  config.enabled=false;
  await click('run-local-order-detail-test');
  assert.deepEqual(opened,[]);
  assert.deepEqual(calls,[]);
  config.enabled=true;
  await click('run-local-rpa-test');
  assert.deepEqual(opened,['p']);
  await click('run-local-order-detail-test');
  await click('run-local-all-orders');
  assert.match(progress.textContent,/Không xác minh được nút Next/);
  assert.equal((await click('run-local-orders-sync')).textContent,'Test');
  assert.deepEqual(calls.map(c=>c.url),['/api/seller-center/local-order-detail-test','/api/seller-center/local-orders-sheet-preview','/api/seller-center/local-orders-sync']);
  for(const {body} of calls){
    assert.equal(body.profileId,'p');
    assert.equal(body.shopId,'shop');
    assert.equal(body.confirmReadOnlyTest,true);
  }
});

test('Seller Center preview renders keyed rows, escapes text and excludes unmapped columns',async()=>{
  const source=await readFile(path.join(projectRoot,'public','app.js'),'utf8');
  const start=source.indexOf('function renderSellerPreview(');
  const end=source.indexOf('async function runSellerCenterRead(',start);
  assert.ok(start>=0 && end>start);
  const root={};
  const render=new Function('$','esc',source.slice(start,end)+';return renderSellerPreview;')(()=>root,v=>String(v??'').replaceAll('<','&lt;'));
  const preview={shop:{name:'Test'},page:{domain:'test.invalid'},headers:['Order','Customer','Status'],rows:[{orderId:'123456',status:'Awaiting collection',product:'<script>',customer:'Private value'}]};
  render({ok:true,preview});
  assert.match(root.innerHTML,/Đã đọc 1 dòng/);
  assert.match(root.innerHTML,/<td>123456<\/td><td>Awaiting collection<\/td>/);
  assert.match(root.innerHTML,/&lt;script>/);
  assert.doesNotMatch(root.innerHTML,/Customer|Private value|<script>|undefined/);
  render({ok:true,preview:{...preview,rows:[]}});
  assert.match(root.innerHTML,/Không có dòng phù hợp/);
});
