import test from 'node:test';
import assert from 'node:assert/strict';
import { createSellerCenterOrderSource, validateSellerCenterOrderSnapshot } from '../integrations/seller-center-order-source.mjs';
import { createSellerCenterBrowserControlAdapter } from '../integrations/browser-control.mjs';

const validOrder={orderId:'000123',status:'awaiting_shipment',statusLabel:'Awaiting shipment',items:[{lineId:'line-1',quantity:2,sku:'S-1'}]};
const validSnapshot={source:'seller-center-ui',scope:'all-pages',paginationComplete:true,pagesRead:2,headers:['Order ID','Line item ID'],orders:[validOrder]};

test('Seller Center order source validates paginated contract and preserves order/line IDs as text',async()=>{
  const source=createSellerCenterOrderSource({browserControl:{async readOrders(input){assert.deepEqual(input,{profileId:'profile-1',shopId:'shop-us',status:'awaiting_shipment',requireStableLineIds:false});return structuredClone(validSnapshot);}}});
  const result=await source.readOrders({profileId:'profile-1',shopId:'shop-us',status:'awaiting_shipment'});
  assert.equal(result.shopId,'shop-us');
  assert.equal(result.orders[0].orderId,'000123');
  assert.equal(result.orders[0].items[0].lineId,'line-1');
  assert.equal(result.scope,'all-pages');
});

test('Seller Center source fails closed on incomplete pagination, unmapped state, duplicate IDs, or invalid quantities',()=>{
  const cases=[
    [{...validSnapshot,paginationComplete:false},'SELLER_CENTER_PAGINATION_UNVERIFIED'],
    [{...validSnapshot,orders:[{...validOrder,status:'unknown'}]},'SELLER_CENTER_STATUS_UNMAPPED'],
    [{...validSnapshot,orders:[validOrder,validOrder]},'SELLER_CENTER_DUPLICATE_ORDER'],
    [{...validSnapshot,orders:[{...validOrder,items:[{lineId:'line-1',quantity:0}]}]},'SELLER_CENTER_QUANTITY_UNMAPPED'],
    [{...validSnapshot,orders:[{...validOrder,items:[{lineId:'line-1',quantity:1},{lineId:'line-1',quantity:1}]}]},'SELLER_CENTER_DUPLICATE_LINE_ITEM']
  ];
  for(const [snapshot,code] of cases)assert.throws(()=>validateSellerCenterOrderSnapshot(snapshot,{shopId:'shop-us'}),error=>error.code===code);
});

test('missing line item ID is visible for review and is rejected when a stable key is required',()=>{
  const snapshot={...validSnapshot,orders:[{...validOrder,items:[{lineId:'',quantity:1}]}]};
  const result=validateSellerCenterOrderSnapshot(snapshot,{shopId:'shop-us'});
  assert.equal(result.needsLineItemReview,1);
  assert.equal(result.orders[0].needsLineItemReview,true);
  assert.throws(()=>validateSellerCenterOrderSnapshot(snapshot,{shopId:'shop-us',requireStableLineIds:true}),error=>error.code==='SELLER_CENTER_LINE_ITEM_ID_MISSING');
});

test('live browser-control boundary validates the paginated result after explicit fake shop mapping',async()=>{
  const adapter=createSellerCenterBrowserControlAdapter({
    browserSessions:{getPage:()=>({id:'fixture-page'}),async connectProfile(){return {profileId:'profile-1'}},async disconnectProfile(){return {closedProfile:false}}},
    sellerCenterUiAdapter:{enabled:true,async verifyShop(){return {verified:true,shopId:'shop-us',shopName:'Fixture Shop'}},async readOrders(){return structuredClone(validSnapshot);}},
    enabled:true,capabilities:{readOrders:true}
  });
  await adapter.verifyShop({profileId:'profile-1',expectedShopId:'shop-us',expectedShopName:'Fixture Shop'});
  const result=await adapter.readOrders({profileId:'profile-1',shopId:'shop-us',requireStableLineIds:true});
  assert.equal(result.shopId,'shop-us');
  assert.equal(result.paginationComplete,true);
  assert.equal(result.orders[0].orderId,'000123');
});

test('live browser-control rejects UI results with a repeated line-item ID',async()=>{
  const adapter=createSellerCenterBrowserControlAdapter({
    browserSessions:{getPage:()=>({id:'fixture-page'})},
    sellerCenterUiAdapter:{enabled:true,async verifyShop(){return {verified:true,shopId:'shop-us'}},async readOrders(){return {...validSnapshot,orders:[{...validOrder,items:[{lineId:'line-1',quantity:1},{lineId:'line-1',quantity:1}]}]};}},
    enabled:true,capabilities:{readOrders:true}
  });
  await adapter.verifyShop({profileId:'profile-1',expectedShopId:'shop-us'});
  await assert.rejects(adapter.readOrders({profileId:'profile-1',shopId:'shop-us'}),error=>error.code==='SELLER_CENTER_DUPLICATE_LINE_ITEM');
});
