import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createGoogleWorkspaceAdapter } from '../integrations/google-workspace.mjs';
import { createFileOrderWriteJournal, orderSheetJournalKey, orderSheetTargetHash } from '../integrations/order-sheet-write-journal.mjs';
import { buildOrderSheetPreview } from '../integrations/order-sheet-preview.mjs';
import { createSellerCenterOrderSource } from '../integrations/seller-center-order-source.mjs';

const spreadsheetId='fixture-spreadsheet';
const tab='Orders';
const sheetId=42;
const rawHeaders=['Ngày','ID Order','Xưởng','Tình trạng','SKU','Shape','Dimension','Internal'];
const visibleHeaders=rawHeaders.slice(0,7);
const lineKey=(orderId,lineItemId,shopId='shop-us')=>createHash('sha256').update([shopId,orderId,lineItemId].join('\u001f')).digest('hex');

function makeRow(orderId,lineItemId,overrides={}){
  return {
    shopId:'shop-us',orderId,lineItemId,key:lineKey(orderId,lineItemId),action:'append',
    values:{'Ngày':'2026-12-05','ID Order':orderId,'Xưởng':'MUST STAY BLANK','Tình trạng':'MUST STAY BLANK','SKU':'SKU-1','Shape':'MUST STAY BLANK','Dimension':'MUST STAY BLANK',...overrides}
  };
}

function preview(rows,headers=visibleHeaders){return {mode:'preview-only',canWrite:false,tab,headers,rows};}

function fakeJournal(seed=[]){
  const values=new Map(seed.map(([key,value])=>[key,value]));
  return {durable:true,values,async withExclusiveLock(run){return run({async get(key){return values.get(key)||null;},async list(){return [...values].map(([key,entry])=>({key,...entry}));},async setMany(items){for(const {key,entry} of items)values.set(key,entry);},async deleteMany(keys){for(const key of keys)values.delete(key);}});}};
}

function fakeResponse(body){return {ok:true,status:200,async text(){return JSON.stringify(body);}};}

function fakeGoogle({hiddenIndex=8,throwAfterCommit=false,throwBeforeCommit=false,headers=rawHeaders,preseedMetadata=[],metadataCapacityError=false,existingOrderIds=[]}={}){
  const calls=[];const markers=preseedMetadata.map(item=>({...item}));let batchCalls=0;
  const fetchImpl=async(url,options={})=>{
    const address=String(url);calls.push({url:address,method:options.method||'GET',body:options.body?JSON.parse(String(options.body)):undefined});
    if(address.includes('/developerMetadata:search'))return fakeResponse({matchedDeveloperMetadata:markers.map(developerMetadata=>({developerMetadata}))});
    if(address.includes(':batchUpdate')){
      batchCalls++;
      if(throwBeforeCommit)throw new Error('fixture network interruption before commit');
      if(metadataCapacityError)return {ok:false,status:400,async text(){return JSON.stringify({error:{message:'Maximum developer metadata quota exceeded',errors:[{reason:'badRequest'}]}});}};
      const body=JSON.parse(String(options.body));
      const append=body.requests.find(request=>request.appendCells)?.appendCells;
      for(const request of body.requests){
        const data=request.createDeveloperMetadata?.developerMetadata;
        if(data)markers.push({...data,metadataId:markers.length+1});
      }
      if(throwAfterCommit)throw new Error('fixture response lost after atomic commit');
      return fakeResponse({spreadsheetId,replies:body.requests.map(()=>({}))});
    }
    if(address.includes('/values/')&&decodeURIComponent(address).includes('!B2:B'))return fakeResponse({values:existingOrderIds.map(id=>[id])});
    if(address.includes('/values/'))return fakeResponse({range:`'${tab}'!1:1`,values:[headers]});
    if(address.includes(`/spreadsheets/${spreadsheetId}?`))return fakeResponse({
      spreadsheetId,properties:{title:'Fixture'},sheets:[{properties:{sheetId,title:tab,gridProperties:{columnCount:rawHeaders.length}},data:[{startColumn:0,columnMetadata:rawHeaders.map((_,index)=>({hiddenByUser:index+1===hiddenIndex}))}]}]
    });
    throw new Error(`Unexpected fake URL ${address}`);
  };
  return {calls,markers,fetchImpl,batchCalls:()=>batchCalls};
}

function createAdapter(fake,journal,{allowOrderWrites=true}={}){
  return createGoogleWorkspaceAdapter({GOOGLE_ORDERS_SPREADSHEET_ID:spreadsheetId,GOOGLE_ORDERS_TAB:tab},{
    fetchImpl:fake.fetchImpl,accessTokenProvider:async()=>'fixture-access-token',allowOrderWrites,orderWriteJournal:journal
  });
}

const writeOptions=rows=>({spreadsheetId,tab,preview:preview(rows),confirm:true,mappingConfirmed:true,idempotencyConfirmed:true});
test('skip previously entered Order IDs while all lines of a new order are added',async()=>{
  const fake=fakeGoogle({existingOrderIds:['00001234']});
  const adapter=createAdapter(fake,fakeJournal());
  const rows=[makeRow('00001234','a'),makeRow('00001235','b'),makeRow('00001235','c')];
  const result=await adapter.appendOrderRows({...writeOptions(rows),skipExistingOrders:true});
  assert.equal(result.written,2);
  assert.equal(result.duplicates,1);
  const request=fake.calls.find(call=>call.url.includes(':batchUpdate')).body.requests[0];
  assert.deepEqual(request.appendCells.rows.map(row=>row.values[1].userEnteredValue.stringValue), ['00001235','00001235']);
});

test('canceling after writing the local pending marker never sends the batch',async()=>{
  const fake=fakeGoogle();
  const journal=fakeJournal();
  const controller=new AbortController();
  const lock=journal.withExclusiveLock;
  journal.withExclusiveLock=run=>lock(locked=>run({...locked,async setMany(items){
    await locked.setMany(items);
    if(items.some(item=>item.entry.status==='pending'))controller.abort();
  }}));
  await assert.rejects(createAdapter(fake,journal).appendOrderRows({
    ...writeOptions([makeRow('00001234','a')]),signal:controller.signal
  }),{name:'AbortError'});
  assert.equal(fake.batchCalls(),0);
  assert.equal(journal.values.size,0);
});
test('Preserve exact header keys with trailing spaces while protecting manual columns',async()=>{
  const headers=rawHeaders.slice();headers[0]='Nguồn Acc ';headers[2]='Xưởng ';
  const fake=fakeGoogle({headers});
  const options=writeOptions([makeRow('12345','l1',{'Nguồn Acc ':'US','Xưởng ':'avoid'})]);
  delete options.preview.rows[0].values['Ngày'];
  delete options.preview.rows[0].values['Xưởng'];
  options.preview.headers=headers.slice(0,7);
  await createAdapter(fake,fakeJournal()).appendOrderRows(options);
  const values=fake.calls.find(call=>call.url.includes(':batchUpdate')).body.requests[0].appendCells.rows[0].values;
  assert.equal(values[0].userEnteredValue.stringValue,'US');
  assert.equal(values[2].userEnteredValue.stringValue,'');
});

const localJournalKey=row=>orderSheetJournalKey({lineKey:row.key,targetHash:orderSheetTargetHash(spreadsheetId,tab)});

test('Google Sheet order writer atomically appends mapped text rows with line-item markers and leaves hidden/manual fields blank',async()=>{
  const fake=fakeGoogle();const journal=fakeJournal();const adapter=createAdapter(fake,journal);
  const rows=[makeRow('00001234','line-1'),makeRow('00001235','line-2')];
  const result=await adapter.appendOrderRows(writeOptions(rows));
  assert.deepEqual({written:result.written,duplicates:result.duplicates,recovered:result.recovered},{written:2,duplicates:0,recovered:false});
  const batch=fake.calls.find(call=>call.url.includes(':batchUpdate'));
  assert.equal(batch.method,'POST');
  assert.equal(batch.body.requests.length,3);
  const append=batch.body.requests[0].appendCells;
  assert.equal(append.sheetId,sheetId);
  assert.equal(append.fields,'userEnteredValue');
  assert.equal(append.rows.length,2);
  assert.equal(append.rows[0].values.length,rawHeaders.length);
  assert.deepEqual(append.rows[0].values.map(cell=>cell.userEnteredValue.stringValue),['2026-12-05','00001234','','','SKU-1','','','']);
  assert.deepEqual(batch.body.requests.slice(1).map(request=>request.createDeveloperMetadata.developerMetadata.metadataValue),rows.map(row=>row.key));
  assert.ok(batch.body.requests.slice(1).every(request=>request.createDeveloperMetadata.developerMetadata.location.sheetId===sheetId));
  assert.ok([...journal.values.values()].every(item=>item.status==='confirmed'));
});

test('a repeated confirmation finds stored metadata and never appends the same line item twice',async()=>{
  const fake=fakeGoogle();const journal=fakeJournal();const adapter=createAdapter(fake,journal);const rows=[makeRow('00001234','line-1')];
  await adapter.appendOrderRows(writeOptions(rows));
  const repeated=await adapter.appendOrderRows(writeOptions(rows));
  assert.equal(repeated.written,0);
  assert.equal(repeated.duplicates,1);
  assert.equal(fake.batchCalls(),1);
});

test('a lost response after atomic commit is recovered from the marker without a second append',async()=>{
  const fake=fakeGoogle({throwAfterCommit:true});const journal=fakeJournal();const adapter=createAdapter(fake,journal);const rows=[makeRow('00001234','line-1')];
  const result=await adapter.appendOrderRows(writeOptions(rows));
  assert.equal(result.recovered,true);
  assert.equal(result.written,1);
  assert.equal(fake.batchCalls(),1);
  assert.equal(journal.values.get(localJournalKey(rows[0])).status,'confirmed');
});

test('an uncertain write with no readable marker becomes blocked and is never automatically retried',async()=>{
  const fake=fakeGoogle({throwBeforeCommit:true});const journal=fakeJournal();const adapter=createAdapter(fake,journal);const rows=[makeRow('00001234','line-1')];
  await assert.rejects(adapter.appendOrderRows(writeOptions(rows)),error=>error.code==='ORDER_SHEET_WRITE_OUTCOME_UNKNOWN');
  await assert.rejects(adapter.appendOrderRows(writeOptions(rows)),error=>error.code==='ORDER_SHEET_WRITE_NEEDS_RECONCILIATION');
  assert.equal(fake.batchCalls(),1);
  assert.equal(journal.values.get(localJournalKey(rows[0])).status,'uncertain');
});

test('writer rejects changed schema, duplicate input keys, missing stable line IDs, and unconfirmed mapping before batch write',async t=>{
  await t.test('changed headers',async()=>{
    const fake=fakeGoogle({headers:['Ngày','Xưởng','ID Order','Tình trạng','SKU','Shape','Dimension','Internal']});const adapter=createAdapter(fake,fakeJournal());
    await assert.rejects(adapter.appendOrderRows(writeOptions([makeRow('00001234','line-1')])),error=>error.code==='ORDER_SHEET_SCHEMA_CHANGED');
    assert.equal(fake.batchCalls(),0);
  });
  await t.test('duplicate headers remain blocked',async()=>{
    const fake=fakeGoogle({headers:['Ngày','ID Order','ID Order','Tình trạng','SKU','Shape','Dimension','Internal']});const adapter=createAdapter(fake,fakeJournal());
    await assert.rejects(adapter.appendOrderRows(writeOptions([makeRow('00001234','line-1')])),error=>error.code==='ORDER_SHEET_HEADER_AMBIGUOUS');
    assert.equal(fake.batchCalls(),0);
  });
  await t.test('duplicate key in input',async()=>{
    const fake=fakeGoogle();const row=makeRow('00001234','line-1');const adapter=createAdapter(fake,fakeJournal());
    await assert.rejects(adapter.appendOrderRows(writeOptions([row,{...row}])),error=>error.code==='ORDER_SHEET_DUPLICATE_INPUT');
    assert.equal(fake.batchCalls(),0);
  });
  await t.test('missing stable line id',async()=>{
    const fake=fakeGoogle();const row=makeRow('00001234','');const adapter=createAdapter(fake,fakeJournal());
    await assert.rejects(adapter.appendOrderRows(writeOptions([row])),error=>error.code==='ORDER_SHEET_LINE_ID_REQUIRED');
    assert.equal(fake.batchCalls(),0);
  });
  await t.test('mapping confirmation missing',async()=>{
    const fake=fakeGoogle();const adapter=createAdapter(fake,fakeJournal());
    await assert.rejects(adapter.appendOrderRows({...writeOptions([makeRow('00001234','line-1')]),mappingConfirmed:false}),error=>error.code==='SHEET_WRITE_CONFIRMATION_REQUIRED');
    assert.equal(fake.calls.length,0);
  });
});

test('server-default writer gate blocks before any fetch even when caller confirms',async()=>{
  const fake=fakeGoogle();const adapter=createAdapter(fake,fakeJournal(),{allowOrderWrites:false});
  await assert.rejects(adapter.appendOrderRows(writeOptions([makeRow('00001234','line-1')])),error=>error.code==='SHEET_WRITE_BLOCKED');
  assert.equal(fake.calls.length,0);
});

test('fake Seller Center source → header mapper → Google Sheet writer completes one isolated line-item batch',async()=>{
  const source=createSellerCenterOrderSource({browserControl:{async readOrders(){return {
    source:'seller-center-ui',scope:'all-pages',paginationComplete:true,pagesRead:2,headers:['Order ID','Line item ID'],orders:[
      {orderId:'00007890',status:'awaiting_shipment',statusLabel:'Awaiting shipment',placedAt:'2026-12-15T08:00:00Z',tracking:'',items:[{lineId:'LI-900',sku:'NAIL900',product:'Press-on set',variant:'M',quantity:2,unitPrice:'18 USD'}]}
    ]
  };}}});
  const snapshot=await source.readOrders({profileId:'fake-profile',shopId:'shop-us',requireStableLineIds:true});
  const orders=snapshot.orders.map(order=>({...order,shopId:'shop-us',shopName:'Fixture Shop',items:order.items.map(item=>({...item,skuFromSheet:item.sku}))}));
  const mapped=buildOrderSheetPreview({
    orders,shopId:'shop-us',headers:visibleHeaders,hiddenHeaders:[{index:8,header:'Internal'}],
    mapping:{'Ngày':'date','ID Order':'orderId','Xưởng':'shopName','Tình trạng':'status','SKU':'sku','Shape':'shape','Dimension':'shape'},
    mapRowByHeader:(headers,mapping,row)=>Object.fromEntries(headers.map(header=>[header,mapping[header]?row[mapping[header]]??'':''])),
    tab
  });
  assert.equal(mapped.counts.append,1);
  assert.equal(mapped.rows[0].orderId,'00007890');
  const fake=fakeGoogle();const adapter=createAdapter(fake,fakeJournal());
  const result=await adapter.appendOrderRows(writeOptions(mapped.rows));
  assert.equal(result.written,1);
  assert.equal(fake.batchCalls(),1);
});

test('a new order is written to Sheets before the verified PDF is sent once to Drive', async () => {
  const {createDailyOpsRunner} = await import('../integrations/daily-ops-runner.mjs');
  const {createLabelUploadCoordinator} = await import('../integrations/label-upload-recovery.mjs');
  const {attachOrderLabelFile} = await import('../integrations/order-label-policy.mjs');
  const order = {id:'internal',orderId:'123456789012345678',shopId:'shop-us'};
  const sheet = fakeGoogle();
  const writer = createAdapter(sheet,fakeJournal());
  let file;
  const drive = createGoogleWorkspaceAdapter({}, {
    accessTokenProvider: async () => 'fixture',
    fetchImpl: async (url,request) => {
      if (!String(url).includes('/upload/')) return fakeResponse({files:file?[file]:[]});
      assert.equal(sheet.batchCalls(),1);
      assert.equal(file,undefined);
      assert.ok(request.body.includes('fixture-pdf'));
      const metadata = JSON.parse(request.body.toString().split('\r\n')[3]);
      file = {...metadata, id:'file-1'};
      return fakeResponse(file);
    }
  });
  const coordinator = createLabelUploadCoordinator({
    uploadLabel:input=>drive.uploadLabel(input), persist:async()=>{}, applyInternal:async()=>{}
  });
  const labels = [];
  const runner = createDailyOpsRunner({
    syncOrders:async()=>({
      ok:true,status:'completed',newOrders:[order],
      sheetSync:{status:'written',...await writer.appendOrderRows(writeOptions([makeRow(order.orderId,'line-1')]))}
    }),
    resolveLabel:async()=>{
      const bytes=Buffer.from('fixture-pdf');
      const {label,mimeType}=attachOrderLabelFile({
        orders:[order],labels,manualLabelData:new Map(),shopId:order.shopId,
        orderId:order.orderId,filename:'label.pdf',bytes,labelId:'label-1'
      });
      return {status:'available',label,mimeType,bytes};
    },
    uploadLabel:async input=>({ok:true,...await coordinator.upload({...input,folderId:'shipping-labels'})}),
    saveRun:async()=>{}
  });
  const {run} = await runner.run({profileId:'profile-1',shopId:order.shopId});
  assert.equal(run.status,'completed');
  assert.equal(run.sheetWritten,1);
  assert.equal(run.labelsUploaded,1);
  assert.equal(file.name,order.orderId+'.pdf');
  assert.deepEqual(file.parents,['shipping-labels']);
  assert.equal(labels[0].driveStatus,'uploaded');
});
