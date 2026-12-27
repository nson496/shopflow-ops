import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createFileOrderWriteJournal, orderSheetJournalKey, orderSheetTargetHash } from '../integrations/order-sheet-write-journal.mjs';
import { createGoogleWorkspaceAdapter } from '../integrations/google-workspace.mjs';

const spreadsheetId='fixture-spreadsheet';
const tab='Orders';
const sheetId=42;
const headers=['Ngày','ID Order','Xưởng','Tình trạng','SKU','Shape','Dimension','Internal'];
const visibleHeaders=headers.slice(0,7);
const lineKey=createHashForLine('00001234','line-1','shop-us');
const targetHash=orderSheetTargetHash(spreadsheetId,tab);
const localKey=orderSheetJournalKey({lineKey,targetHash});

function createHashForLine(orderId,lineItemId,shopId){
  return createHash('sha256').update([shopId,orderId,lineItemId].join('\u001f')).digest('hex');
}

function makeRow(){
  return {shopId:'shop-us',orderId:'00001234',lineItemId:'line-1',key:lineKey,action:'append',values:{'Ngày':'2026-12-05','ID Order':'00001234','Xưởng':'','Tình trạng':'','SKU':'SKU-1','Shape':'','Dimension':''}};
}
const options={spreadsheetId,tab,preview:{mode:'preview-only',canWrite:false,tab,headers:visibleHeaders,rows:[makeRow()]},confirm:true,mappingConfirmed:true,idempotencyConfirmed:true};
function response(body,status=200){return {ok:status>=200&&status<300,status,async text(){return JSON.stringify(body);}};}
function fakeSheets({markers=[],throwBeforeCommit=false,throwAfterCommit=false,metadataCapacityError=false}={}){
  const calls=[];let batchCalls=0;const metadata=markers.map(item=>({...item}));
  const fetchImpl=async(url,request={})=>{
    const address=String(url);calls.push({url:address,method:request.method||'GET'});
    if(address.includes('/developerMetadata:search'))return response({matchedDeveloperMetadata:metadata.map(developerMetadata=>({developerMetadata}))});
    if(address.includes(':batchUpdate')){
      batchCalls++;
      if(throwBeforeCommit)throw new Error('fixture disconnected before commit');
      if(metadataCapacityError)return response({error:{message:'Maximum developer metadata quota exceeded',errors:[{reason:'badRequest'}]}},400);
      const body=JSON.parse(String(request.body));
      for(const item of body.requests){const marker=item.createDeveloperMetadata?.developerMetadata;if(marker)metadata.push({...marker,metadataId:metadata.length+1});}
      if(throwAfterCommit)throw new Error('fixture response lost after commit');
      return response({spreadsheetId,replies:[]});
    }
    if(address.includes('/values/'))return response({range:`'${tab}'!1:1`,values:[headers]});
    if(address.includes(`/spreadsheets/${spreadsheetId}?`))return response({spreadsheetId,properties:{title:'Fixture'},sheets:[{properties:{sheetId,title:tab,gridProperties:{columnCount:headers.length}},data:[{startColumn:0,columnMetadata:headers.map((_,index)=>({hiddenByUser:index===7}))}]}]});
    throw new Error('Unexpected fixture URL');
  };
  return {fetchImpl,metadata,calls,batchCalls:()=>batchCalls};
}
function adapter(fake,journal){return createGoogleWorkspaceAdapter({GOOGLE_ORDERS_SPREADSHEET_ID:spreadsheetId,GOOGLE_ORDERS_TAB:tab},{fetchImpl:fake.fetchImpl,accessTokenProvider:async()=>'fixture-token',allowOrderWrites:true,orderWriteJournal:journal});}
async function tempJournal(t){
  const directory=await mkdtemp(path.join(os.tmpdir(),'shopflow-journal-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  return {directory,filePath:path.join(directory,'journal.json')};
}

test('file journal survives adapter restart and stores only hashes/status metadata',async t=>{
  const {filePath}=await tempJournal(t);
  const journal=createFileOrderWriteJournal({filePath});
  await journal.withExclusiveLock(store=>store.setMany([{key:localKey,entry:{status:'uncertain',targetHash,sheetId,updatedAt:new Date().toISOString()}}]));
  const reloaded=createFileOrderWriteJournal({filePath});
  const summary=await reloaded.initialize();
  assert.equal(summary.counts.uncertain,1);
  assert.equal(summary.requiresReconciliation,true);
  const raw=await readFile(filePath,'utf8');
  assert.equal(raw.includes('00001234'),false);
  assert.equal(raw.includes('line-1'),false);
  assert.match(raw,new RegExp(localKey));
});

test('journal fails closed on corrupt state and leaves a stale lock untouched',async t=>{
  const {filePath}=await tempJournal(t);
  const corrupt=createFileOrderWriteJournal({filePath});
  await writeFile(filePath,'{broken');
  await assert.rejects(corrupt.initialize(),error=>error.code==='ORDER_SHEET_JOURNAL_CORRUPT');
  await rm(filePath);
  await writeFile(`${filePath}.lock`,'stale lock');
  const locked=createFileOrderWriteJournal({filePath});
  assert.equal((await locked.initialize()).lockPresent,true);
  await assert.rejects(locked.withExclusiveLock(async()=>{}),error=>error.code==='ORDER_SHEET_JOURNAL_LOCKED');
  assert.equal(await readFile(`${filePath}.lock`,'utf8'),'stale lock');
});

test('same-path concurrent journal instance is rejected by the exclusive file lock',async t=>{
  const {filePath}=await tempJournal(t);
  const first=createFileOrderWriteJournal({filePath});
  const second=createFileOrderWriteJournal({filePath});
  let entered;
  const waiting=new Promise(resolve=>{entered=resolve;});
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  const task=first.withExclusiveLock(async()=>{entered();await held;});
  await waiting;
  await assert.rejects(second.withExclusiveLock(async()=>{}),error=>error.code==='ORDER_SHEET_JOURNAL_LOCKED');
  release();
  await task;
});

test('uncertain result remains blocked after restart when no marker can be found',async t=>{
  const {filePath}=await tempJournal(t);
  const firstJournal=createFileOrderWriteJournal({filePath});
  const firstFake=fakeSheets({throwBeforeCommit:true});
  await assert.rejects(adapter(firstFake,firstJournal).appendOrderRows(options),error=>error.code==='ORDER_SHEET_WRITE_OUTCOME_UNKNOWN');
  const restartedJournal=createFileOrderWriteJournal({filePath});
  const secondFake=fakeSheets();
  await assert.rejects(adapter(secondFake,restartedJournal).appendOrderRows(options),error=>error.code==='ORDER_SHEET_WRITE_NEEDS_RECONCILIATION');
  assert.equal(firstFake.batchCalls(),1);
  assert.equal(secondFake.batchCalls(),0);
});

test('startup recovery confirms pending journal entry when atomic marker exists',async t=>{
  const {filePath}=await tempJournal(t);
  const journal=createFileOrderWriteJournal({filePath});
  await journal.withExclusiveLock(store=>store.setMany([{key:localKey,entry:{status:'pending',targetHash,sheetId,updatedAt:new Date().toISOString()}}]));
  const marker={metadataId:99,metadataKey:'shopflow_order_line_v1',metadataValue:lineKey,location:{sheetId},visibility:'DOCUMENT'};
  const fake=fakeSheets({markers:[marker]});
  const result=await adapter(fake,createFileOrderWriteJournal({filePath})).appendOrderRows(options);
  assert.equal(result.written,0);
  assert.equal(result.duplicates,1);
  assert.deepEqual(result.recoveredKeys,[lineKey]);
  assert.equal(fake.batchCalls(),0);
  const restarted=createFileOrderWriteJournal({filePath});
  await restarted.withExclusiveLock(async store=>assert.equal((await store.get(localKey)).status,'confirmed'));
});

test('preflight developer metadata budget blocks before row batch and persists capacity state',async t=>{
  const {filePath}=await tempJournal(t);
  const fake=fakeSheets({markers:[{metadataId:1,metadataKey:'other',metadataValue:'x'.repeat(30_000),location:{sheetId},visibility:'DOCUMENT'}]});
  const journal=createFileOrderWriteJournal({filePath});
  await assert.rejects(adapter(fake,journal).appendOrderRows(options),error=>error.code==='ORDER_SHEET_METADATA_CAPACITY');
  assert.equal(fake.batchCalls(),0);
  await assert.rejects(adapter(fake,createFileOrderWriteJournal({filePath})).appendOrderRows(options),error=>error.code==='ORDER_SHEET_METADATA_CAPACITY');
  assert.equal(fake.batchCalls(),0);
});

test('Google quota rejection records capacity block and prevents automatic replay',async t=>{
  const {filePath}=await tempJournal(t);
  const fake=fakeSheets({metadataCapacityError:true});
  const journal=createFileOrderWriteJournal({filePath});
  await assert.rejects(adapter(fake,journal).appendOrderRows(options),error=>error.code==='ORDER_SHEET_METADATA_CAPACITY');
  await assert.rejects(adapter(fake,createFileOrderWriteJournal({filePath})).appendOrderRows(options),error=>error.code==='ORDER_SHEET_METADATA_CAPACITY');
  assert.equal(fake.batchCalls(),1);
});
