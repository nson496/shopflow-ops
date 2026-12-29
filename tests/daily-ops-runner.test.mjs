import test from 'node:test';
import assert from 'node:assert/strict';
import { createDailyOpsRunner } from '../integrations/daily-ops-runner.mjs';

const completedSync = (newOrders = []) => ({ ok: true, status: 'completed', preview: { orderCount: newOrders.length }, newOrders, sheetSync: { status: 'written', written: newOrders.length } });
const makeRunner = overrides => {
  const calls = { sync: 0, upload: [], saved: [] };
  const runner = createDailyOpsRunner({
    syncOrders: async () => { calls.sync++; return completedSync([{ orderId: 'ORD-1' }]); },
    resolveLabel: async () => ({ status: 'available', label: { id: 'label-1', filename: 'ORD-1.pdf' }, bytes: Buffer.from('fixture') }),
    uploadLabel: async input => { calls.upload.push(input); return { ok: true, id: 'drive-1' }; },
    saveRun: async run => calls.saved.push(run),
    now: () => new Date('2026-12-05T02:00:00.000Z'), createId: () => 'run-1',
    ...overrides
  });
  return { runner, calls };
};

test('runs order and Sheet sync before uploading an existing staged Label', async () => {
  const { runner, calls } = makeRunner();
  const result = await runner.run({ profileId: 'profile-1', shopId: 'shop-1' });
  assert.equal(result.run.status, 'completed');
  assert.equal(result.run.labelsUploaded, 1);
  assert.equal(calls.sync, 1);
  assert.equal(calls.upload.length, 1);
  assert.ok(calls.saved.length >= 3);
});

test('reports missing Label in app result without attempting an upload', async () => {
  const { runner, calls } = makeRunner({ resolveLabel: async () => ({ status: 'missing' }) });
  const result = await runner.run({ profileId: 'profile-1', shopId: 'shop-1' });
  assert.equal(result.run.status, 'partial');
  assert.match(result.run.notifications[0].message, /ORD-1/);
  assert.equal(calls.upload.length, 0);
});

test('counts all scanned orders independently of the orders awaiting shipment', async () => {
  const { runner, calls } = makeRunner({
    syncOrders: async () => ({ ...completedSync(), preview: { scannedOrderCount: 18, orderCount: 0 } })
  });
  const { run } = await runner.run({ profileId: 'profile-1', shopId: 'shop-1' });
  assert.equal(run.status, 'completed');
  assert.equal(run.scannedOrderCount, 18);
  assert.equal(run.results[0].scannedOrderCount, 18);
  assert.equal(run.orderCount, 0);
  assert.equal(run.newOrderCount, 0);
  assert.equal(calls.upload.length, 0);
});

test('auto keeps verified counts and identifies the step when an order detail blocks the scan', async () => {
  const step = 'Đọc chi tiết đơn 001234 · trang 2';
  const { runner, calls } = makeRunner({
    syncOrders: async ({onStage}) => {
      await onStage('Đọc trang 2', {pagesRead:1,scannedOrderCount:10,matchingOrderCount:1,awaitingCollectionCount:1,orderCount:1});
      await onStage(step, {pagesRead:2,scannedOrderCount:19,matchingOrderCount:2,awaitingCollectionCount:1,orderCount:1});
      return {ok:false,status:'error',error:{code:'SELLER_CENTER_NOTICE_WAITING_STAFF',message:'Cần xác nhận.'}};
    }
  });
  const {run}=await runner.run({profileId:'profile-1',shopId:'shop-1'});
  assert.equal(run.status,'needs_review');
  assert.equal(run.scannedOrderCount,19);
  assert.equal(run.matchingOrderCount,2);
  assert.equal(run.awaitingCollectionCount,1);
  assert.equal(run.orderCount,1);
  assert.equal(run.failedStage,step);
  assert.equal(run.results[0].newOrdersKnown,undefined);
  assert.equal(calls.upload.length,0);
});

test('stops after uncertain Drive result and does not retry or upload later orders', async () => {
  const { runner, calls } = makeRunner({
    syncOrders: async () => completedSync([{ orderId: 'ORD-1' }, { orderId: 'ORD-2' }]),
    uploadLabel: async () => { calls.upload.push('attempt'); throw Object.assign(new Error('uncertain'), { code: 'DRIVE_UPLOAD_RECOVERY_PENDING' }); }
  });
  const result = await runner.run({ profileId: 'profile-1', shopId: 'shop-1' });
  assert.equal(result.run.status, 'needs_review');
  assert.equal(calls.upload.length, 1);
  assert.equal(result.run.errorCode, 'DRIVE_UPLOAD_RECOVERY_PENDING');
});

test('treats unclear order or Sheet sync result as needs review and does not inspect Labels', async () => {
  let lookedUp = false;
  const { runner, calls } = makeRunner({
    syncOrders: async () => ({ ok: true, status: 'partial', sheetSync: { status: 'error', code: 'WRITE_UNKNOWN' }, newOrders: [{ orderId: 'ORD-1' }] }),
    resolveLabel: async () => { lookedUp = true; return { status: 'missing' }; }
  });
  const result = await runner.run({ profileId: 'profile-1', shopId: 'shop-1' });
  assert.equal(result.run.status, 'needs_review');
  assert.equal(lookedUp, false);
  assert.equal(calls.upload.length, 0);
});

test('rejects a concurrent in-process run while the first sync is pending', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const { runner } = makeRunner({ syncOrders: async () => { await pending; return completedSync([]); } });
  const first = runner.run({ profileId: 'profile-1', shopId: 'shop-1' });
  await new Promise(resolve => setImmediate(resolve));
  const second = await runner.run({ profileId: 'profile-1', shopId: 'shop-1' });
  assert.equal(second.code, 'DAILY_RUN_ALREADY_ACTIVE');
  release();
  await first;
});

test('a waiting order can finish on a later pass without writing the Sheet twice', async () => {
  const order = {orderId:'ORD-1'};
  let pass = 0;
  const {runner,calls} = makeRunner({
    syncOrders: async () => ({...completedSync(++pass === 1 ? [order] : []), labelOrders:[order]}),
    resolveLabel: async () => pass === 1 ? {status:'missing'} :
      {status:'available',label:{id:'label-1'},bytes:Buffer.from('pdf')}
  });
  const target = {profileId:'profile-1',shopId:'shop-1'};
  const first = await runner.run(target);
  assert.equal(first.run.labelsPending,1);
  assert.equal(first.run.status,'partial');
  const second = await runner.run(target);
  assert.equal(second.run.sheetWritten,0);
  assert.equal(second.run.labelsUploaded,1);
  assert.equal(second.run.status,'completed');
  assert.equal(second.run.notifications[0].kind,'completed');
  assert.ok(second.run.finishedAt);
  assert.equal(runner.isRunning(),false);
  assert.equal(calls.upload.length,1);
});

test('a mismatched barcode stops the job before Drive', async () => {
  const {runner,calls} = makeRunner({
    resolveLabel: async () => { throw Object.assign(new Error('wrong label'),{code:'LABEL_BARCODE_MISMATCH'}); }
  });
  const {run} = await runner.run({profileId:'profile-1',shopId:'shop-1'});
  assert.equal(run.status,'needs_review');
  assert.equal(calls.upload.length,0);
  assert.equal(runner.isRunning(),false);
});

test('one daily pass processes selected profiles sequentially and aggregates their report', async () => {
  const order=[];
  const {runner}=makeRunner({
    syncOrders:async ({profileId})=>{order.push(profileId);return completedSync(profileId==='profile-1'?[]:[{orderId:'ORD-2'}]);},
    resolveLabel:async()=>({status:'available',label:{id:'label-2'},bytes:Buffer.from('pdf')})
  });
  const {run}=await runner.run({targets:[{profileId:'profile-1',shopId:'shop-1',shopName:'One'},{profileId:'profile-2',shopId:'shop-2',shopName:'Two'}]});
  assert.deepEqual(order,['profile-1','profile-2']);
  assert.equal(run.status,'completed');
  assert.equal(run.results.length,2);
  assert.equal(run.results[0].newOrderCount,0);
  assert.equal(run.results[1].newOrderCount,1);
  assert.equal(run.newOrderCount,1);
  assert.equal(run.sheetWritten,1);
  assert.equal(run.labelsUploaded,1);
  assert.ok(run.finishedAt);
});

test('missing Label in one profile is reported while the next profile still runs', async () => {
  const scanned=[];
  const {runner}=makeRunner({syncOrders:async ({profileId})=>{scanned.push(profileId);return completedSync([{orderId:'ORD-1'}]);},resolveLabel:async()=>({status:'missing'})});
  const {run}=await runner.run({targets:[{profileId:'p1',shopId:'s1'},{profileId:'p2',shopId:'s2'}]});
  assert.deepEqual(scanned,['p1','p2']);
  assert.equal(run.status,'partial');
  assert.equal(run.labelsPending,2);
  assert.deepEqual(run.results.map(item=>item.status),['partial','partial']);
});

test('uncertain Drive result stops the remaining profiles', async () => {
  const scanned=[];
  const {runner}=makeRunner({syncOrders:async ({profileId})=>{scanned.push(profileId);return completedSync([{orderId:'ORD-1'}]);},uploadLabel:async()=>{throw new Error('uncertain');}});
  const {run}=await runner.run({targets:[{profileId:'p1',shopId:'s1'},{profileId:'p2',shopId:'s2'}]});
  assert.deepEqual(scanned,['p1']);
  assert.equal(run.status,'needs_review');
  assert.equal(run.results.length,1);
});
