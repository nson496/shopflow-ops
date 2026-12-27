import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mapRowByHeader } from '../integrations/google-workspace.mjs';
import { createMockOrderSheetAdapter } from '../integrations/mock-order-sheet.mjs';
import { buildOrderSheetPreview } from '../integrations/order-sheet-preview.mjs';
import { createOrderSyncDryRun } from '../integrations/order-sync-workflow.mjs';

const shopId='shop-us';
const shop={id:shopId,name:'Sample Shop',market:'US'};
const mockOrder=(orderId,lineId,extras={})=>({shopId,orderId,placedAt:'2026-12-14T09:15:00+07:00',status:'awaiting_shipment',statusLabel:'Chờ gửi hàng',tracking:'',packageId:'',recipient:{masked:true,country:'US'},items:[{lineId,sku:'NA-OVAL-04',product:'Móng demo',variant:'M · 24',quantity:1,unitPrice:'18.90 USD'}],...extras});
const sheetOptions={headers:['Ngày','Tracking','ID Order','SKU','Xưởng','Tình trạng','Shipping','Scan','Shape','Dimension'],mapping:{'Ngày':'date','Tracking':'tracking','ID Order':'orderId','SKU':'sku','Xưởng':'shopName','Tình trạng':'status','Shipping':'tracking','Scan':'note','Shape':'shape','Dimension':'shape'},defaultMapping:{},mapRowByHeader,formatDate:value=>String(value||'').slice(0,10),tab:'#Order_T12',readAt:'2026-12-14T00:00:00.000Z'};

test('order dry-run paginates local mock data, maps Sheet rows, and leaves every write disabled',async()=>{
  const orders=[mockOrder('SC-1001','LI-1'),mockOrder('SC-1002','LI-2')];
  const requests=[];
  const source={
    async readOrders(input){requests.push(input);const order=orders[input.page-1];return {orders:order?[order]:[],page:input.page,pageSize:input.pageSize,total:orders.length,hasMore:input.page<orders.length,source:'seller-center-local-demo'};},
    async snapshot(){return {packageSuggestions:[{id:'PKG-1',shopId,orderIds:['SC-1001','SC-1002'],proposedTracking:'US-DEMO-TRACK',status:'suggested'}]};}
  };
  const adapter=createMockOrderSheetAdapter({mapRowByHeader});
  const workflow=createOrderSyncDryRun({orderSource:source,sheetAdapter:adapter,now:()=> '2026-12-14T10:00:00.000Z'});
  const originalOrders=[];
  const result=await workflow.run({shopId,pageSize:1,existingOrders:originalOrders,shops:[{...shop}],sheetSyncKeys:[],sheetOptions});

  assert.equal(result.source,'seller-center-local-demo');
  assert.equal(result.pagesRead,2);
  assert.equal(result.ordersRead,2);
  assert.equal(result.lineItemsRead,2);
  assert.deepEqual(requests.map(item=>item.page),[1,2]);
  assert.equal(result.sheetPreview.rows.length,2);
  assert.deepEqual(result.sheetPreview.rows.map(row=>row.orderId),['SC-1001','SC-1002']);
  assert.equal(result.sheetPreview.rows[0].values['Tracking'],'');
  assert.equal(result.sheetPreview.rows[0].suggestedTracking,'US-DEMO-TRACK');
  assert.equal(result.sheetPreview.rows[0].packageGroupHighlight,true);
  assert.equal(result.sheetPreview.rows[0].groupStyle,result.sheetPreview.rows[1].groupStyle);
  assert.equal(result.packageSuggestions[0].trackingIsProposal,true);
  assert.deepEqual(result.packageSuggestions[0].orderIds,['SC-1001','SC-1002']);
  assert.deepEqual(result.sideEffects,{shopFlowWrites:0,sheetWrites:0,driveUploads:0,platformWrites:0,profileStarts:0,profileCloses:0});
  assert.deepEqual(adapter.stats(),{mode:'mock-dry-run',writeAttempts:0});
  assert.deepEqual(originalOrders,[]);
});

test('order Sheet preview excludes hidden columns, blanks manual/Shape/Dimension fields, and flags ambiguous line IDs',()=>{
  const order={...mockOrder('SC-2001',''),items:[
    {lineId:'',sku:'SKU-1',product:'A',variant:'S',quantity:1},
    {lineId:'',sku:'SKU-2',product:'B',variant:'M',quantity:1}
  ]};
  const headers=['ID Order','SKU','Xưởng','Tình trạng','Shipping','Scan','Shape','Dimension'];
  const result=buildOrderSheetPreview({orders:[order],shopId,headers,hiddenHeaders:[{index:2,header:'SKU'}],mapping:{'ID Order':'orderId','SKU':'sku','Xưởng':'shopName','Tình trạng':'status','Shipping':'tracking','Scan':'note','Shape':'shape','Dimension':'shape'},mapRowByHeader,tab:'#Order_T12'});
  assert.deepEqual(result.headers,['ID Order','Xưởng','Tình trạng','Shipping','Scan','Shape','Dimension']);
  assert.equal(result.counts.needsReview,2);
  assert.equal(result.counts.append,0);
  assert.equal(result.rows[0].action,'needs-review');
  assert.notEqual(result.rows[0].key,result.rows[1].key);
  for(const row of result.rows){
    assert.equal(row.values['Xưởng'],'');
    assert.equal(row.values['Tình trạng'],'');
    assert.equal(row.values.Shipping,'');
    assert.equal(row.values.Scan,'');
    assert.equal(row.values.Shape,'');
    assert.equal(row.values.Dimension,'');
  }
});

test('order dry-run treats recorded line-item keys as duplicates and never calls mock write method',async()=>{
  const order=mockOrder('SC-3001','LI-1');
  const key=createHash('sha256').update([shopId,order.orderId,'LI-1'].join('\u001f')).digest('hex');
  const source={async readOrders(input){return {orders:input.page===1?[order]:[],page:input.page,pageSize:input.pageSize,total:1,hasMore:false,source:'seller-center-local-demo'};},async snapshot(){return {packageSuggestions:[]};}};
  const adapter=createMockOrderSheetAdapter({mapRowByHeader});
  const result=await createOrderSyncDryRun({orderSource:source,sheetAdapter:adapter}).run({shopId,existingOrders:[],shops:[{...shop}],sheetSyncKeys:[key],sheetOptions});
  assert.equal(result.sheetPreview.rows[0].action,'duplicate');
  assert.equal(result.sheetPreview.counts.duplicates,1);
  assert.equal(adapter.stats().writeAttempts,0);
  await assert.rejects(adapter.appendRows([]),error=>error.code==='DRY_RUN_WRITE_BLOCKED');
  assert.equal(adapter.stats().writeAttempts,1);
});

test('order dry-run stops on repeated pagination, changing totals, and non-local source',async t=>{
  const order=mockOrder('SC-4001','LI-1');
  const cases=[
    ['repeated page',{async readOrders(input){return {orders:[order],page:input.page,pageSize:input.pageSize,total:2,hasMore:true,source:'seller-center-local-demo'};}},'PAGINATION_REPEAT'],
    ['changed total',{async readOrders(input){return {orders:[order],page:input.page,pageSize:input.pageSize,total:input.page===1?2:3,hasMore:true,source:'seller-center-local-demo'};}},'PAGINATION_TOTAL_CHANGED'],
    ['non-local source',{async readOrders(input){return {orders:[order],page:input.page,pageSize:input.pageSize,total:1,hasMore:false,source:'seller-center-live'};}},'NON_MOCK_SOURCE_REJECTED']
  ];
  for(const [name,source,code] of cases){
    await t.test(name,async()=>{
      const adapter=createMockOrderSheetAdapter({mapRowByHeader});
      const workflow=createOrderSyncDryRun({orderSource:source,sheetAdapter:adapter});
      await assert.rejects(workflow.run({shopId,pageSize:1,existingOrders:[],shops:[{...shop}],sheetOptions}),error=>error.code===code);
      assert.equal(adapter.stats().writeAttempts,0);
    });
  }
  const second=mockOrder('SC-4002','LI-2');
  const duplicateAcrossPages={async readOrders(input){return input.page===1?{orders:[order,second],page:1,pageSize:input.pageSize,total:3,hasMore:true,source:'seller-center-local-demo'}:{orders:[second],page:2,pageSize:input.pageSize,total:3,hasMore:false,source:'seller-center-local-demo'};}};
  const adapter=createMockOrderSheetAdapter({mapRowByHeader});
  await assert.rejects(createOrderSyncDryRun({orderSource:duplicateAcrossPages,sheetAdapter:adapter}).run({shopId,pageSize:2,existingOrders:[],shops:[{...shop}],sheetOptions}),error=>error.code==='PAGINATION_DUPLICATE_ORDER');
  assert.equal(adapter.stats().writeAttempts,0);
});

