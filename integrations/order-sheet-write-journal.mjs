import { createHash, randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';

const JOURNAL_VERSION=1;
const STATUSES=new Set(['pending','uncertain','confirmed','capacity_blocked']);

export class OrderSheetJournalError extends Error{
  constructor(code,message,status=409){super(message);this.name='OrderSheetJournalError';this.code=code;this.status=status;}
}

function emptyState(){return {version:JOURNAL_VERSION,entries:{}};}
function validateEntryKey(key){return /^[a-f0-9]{64}$/.test(String(key||''));}
function validateEntry(value){
  if(!value||Object.keys(value).some(key=>!['status','targetHash','sheetId','updatedAt'].includes(key)))return false;
  return Boolean(STATUSES.has(value.status)&&/^[a-f0-9]{64}$/.test(String(value.targetHash||''))&&Number.isInteger(Number(value.sheetId))&&Number(value.sheetId)>=0&&Number.isFinite(Date.parse(String(value.updatedAt||''))));
}
function summary(state){
  const counts={pending:0,uncertain:0,confirmed:0,capacity_blocked:0};
  for(const entry of Object.values(state.entries))counts[entry.status]++;
  return {ok:true,entryCount:Object.keys(state.entries).length,counts,requiresReconciliation:counts.pending+counts.uncertain+counts.capacity_blocked>0};
}

/**
 * Local durable hash-only journal. The exclusive lock is shared by processes
 * using the same local path. A lock left by a crash is deliberately not stolen.
 */
export function createFileOrderWriteJournal({filePath,clock=()=>new Date().toISOString()}={}){
  if(!filePath)throw new TypeError('Order Sheet journal cần filePath.');
  const resolvedPath=path.resolve(filePath);
  const lockPath=`${resolvedPath}.lock`;

  async function readState(){
    let text;
    try{text=await readFile(resolvedPath,'utf8');}
    catch(error){if(error.code==='ENOENT')return emptyState();throw error;}
    let parsed;
    try{parsed=JSON.parse(text);}catch{throw new OrderSheetJournalError('ORDER_SHEET_JOURNAL_CORRUPT','Journal đơn hàng không đọc được; ghi Sheet bị khóa, không ghi đè file.',503);}
    if(parsed?.version!==JOURNAL_VERSION||!parsed.entries||typeof parsed.entries!=='object'||Array.isArray(parsed.entries))throw new OrderSheetJournalError('ORDER_SHEET_JOURNAL_SCHEMA_INVALID','Schema journal đơn hàng không được hỗ trợ; ghi Sheet bị khóa.',503);
    for(const [key,value] of Object.entries(parsed.entries))if(!validateEntryKey(key)||!validateEntry(value))throw new OrderSheetJournalError('ORDER_SHEET_JOURNAL_ENTRY_INVALID','Journal có entry không hợp lệ; ghi Sheet bị khóa để đối chiếu.',503);
    return parsed;
  }

  async function writeState(state){
    const directory=path.dirname(resolvedPath);
    await mkdir(directory,{recursive:true});
    const temporary=`${resolvedPath}.${randomBytes(12).toString('hex')}.tmp`;
    let handle;
    try{
      handle=await open(temporary,'wx',0o600);
      await handle.writeFile(JSON.stringify(state));
      await handle.sync();
      await handle.close();handle=null;
      await rename(temporary,resolvedPath);
    }catch(error){
      try{await handle?.close();}catch{}
      await rm(temporary,{force:true}).catch(()=>{});
      throw new OrderSheetJournalError('ORDER_SHEET_JOURNAL_SAVE_FAILED','Không lưu chắc chắn được journal cục bộ; không tiếp tục ghi Sheet.',503);
    }
  }

  async function initialize(){
    const state=await readState();
    let lockPresent=false;
    try{await readFile(lockPath,'utf8');lockPresent=true;}catch(error){if(error.code!=='ENOENT')throw new OrderSheetJournalError('ORDER_SHEET_JOURNAL_LOCK_UNREADABLE','Không kiểm tra được lock journal; ghi Sheet bị khóa.',503);}
    return {...summary(state),lockPresent,mode:'local-file',recoveryEntries:Object.entries(state.entries).filter(([,entry])=>entry.status==='pending'||entry.status==='uncertain').map(([key,entry])=>({key,targetHash:entry.targetHash,sheetId:entry.sheetId,status:entry.status,updatedAt:entry.updatedAt}))};
  }

  async function withExclusiveLock(run){
    if(typeof run!=='function')throw new TypeError('withExclusiveLock cần callback.');
    await mkdir(path.dirname(resolvedPath),{recursive:true});
    const owner=randomBytes(20).toString('hex');
    let lockHandle;
    try{
      lockHandle=await open(lockPath,'wx',0o600);
      await lockHandle.writeFile(JSON.stringify({owner,createdAt:clock()}));
      await lockHandle.sync();
    }catch(error){
      try{await lockHandle?.close();}catch{}
      if(error.code==='EEXIST')throw new OrderSheetJournalError('ORDER_SHEET_JOURNAL_LOCKED','Đã có tiến trình khác hoặc lock cũ đang giữ journal. Không tự xóa lock; cần xác minh tiến trình trước khi xử lý.',423);
      throw new OrderSheetJournalError('ORDER_SHEET_JOURNAL_LOCK_FAILED','Không tạo được lock journal cục bộ; không tiếp tục ghi Sheet.',503);
    }
    try{
      let state=await readState();
      const store={
        async get(key){return state.entries[String(key)]?structuredClone(state.entries[String(key)]):null;},
        async list(){return Object.entries(state.entries).map(([key,entry])=>({key,...structuredClone(entry)}));},
        async setMany(items){
          const next={...state.entries};
          for(const item of items||[]){if(!validateEntryKey(item?.key)||!validateEntry(item?.entry))throw new OrderSheetJournalError('ORDER_SHEET_JOURNAL_ENTRY_INVALID','Entry journal mới không hợp lệ.',409);next[item.key]=structuredClone(item.entry);}
          const updated={version:JOURNAL_VERSION,entries:next};await writeState(updated);state=updated;
        },
        async deleteMany(keys){
          const next={...state.entries};for(const key of keys||[])delete next[String(key)];
          const updated={version:JOURNAL_VERSION,entries:next};await writeState(updated);state=updated;
        },
        summary(){return summary(state);}
      };
      return await run(store);
    }finally{
      try{await lockHandle?.close();}catch{}
      try{
        const current=JSON.parse(await readFile(lockPath,'utf8'));
        if(current.owner===owner)await rm(lockPath,{force:true});
      }catch(error){
        if(error.code!=='ENOENT')throw new OrderSheetJournalError('ORDER_SHEET_JOURNAL_LOCK_RELEASE_FAILED','Không thể xác nhận giải phóng lock journal. Ghi tiếp sẽ bị khóa cho tới khi đối chiếu lock.',503);
      }
    }
  }

  return {durable:true,filePath:resolvedPath,lockPath,initialize,withExclusiveLock};
}

export function orderSheetJournalKey({lineKey,targetHash}={}){
  if(!validateEntryKey(lineKey)||!/^[a-f0-9]{64}$/.test(String(targetHash||'')))throw new OrderSheetJournalError('ORDER_SHEET_JOURNAL_KEY_INVALID','Không tạo được khóa journal an toàn.',409);
  return createHash('sha256').update(`${targetHash}\u001f${lineKey}`).digest('hex');
}

export function orderSheetTargetHash(spreadsheetId,tab){
  if(!String(spreadsheetId||'').trim()||!String(tab||'').trim())throw new OrderSheetJournalError('ORDER_SHEET_TARGET_INVALID','Thiếu đích Sheet để xác định journal.',409);
  return createHash('sha256').update(`${String(spreadsheetId).trim()}\u001f${String(tab).trim()}`).digest('hex');
}
