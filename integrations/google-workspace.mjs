import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectExactOrderSheetLinks } from './sku-order-history.mjs';
import { classifyDriveLabelFiles } from './drive-label-idempotency.mjs';
import { orderSheetJournalKey, orderSheetTargetHash } from './order-sheet-write-journal.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TOKEN_FILE = path.join(ROOT, '..', 'data', 'google-token.enc');
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API_TIMEOUT_MS = 15_000;
const AUTH_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/drive.file'];
const SHEET_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const ORDER_LINE_METADATA_KEY = 'shopflow_order_line_v1';
const DEVELOPER_METADATA_LIMIT = 30_000;

export const MANUAL_SHEET_HEADERS = new Set(['Xưởng','Tình trạng','Phí xưởng','Phí FF','Shipping','Scan']);
const SOURCE_ALIASES = {
  date:'date',shopName:'shopName',sku:'sku',tracking:'tracking',orderId:'orderId',productUrl:'productUrl',productUrl2:'productUrl2',
  image:'image',variant:'variant',shape:'shape',type:'type',note:'note',labelUrl:'labelUrl',quantity:'quantity',unitPrice:'unitPrice',revenue:'revenue',product:'product',recipientName:'recipientName',
  recipientPhone:'recipientPhone',recipientAddress:'recipientAddress',recipientAddress2:'recipientAddress2',city:'city',
  state:'state',postalCode:'postalCode',country:'country',email:'email'
};

export class GoogleWorkspaceError extends Error {
  constructor(code, message, status=400) { super(message); this.name='GoogleWorkspaceError'; this.code=code; this.status=status; }
}

/** Create values against header names, never spreadsheet column positions. */
export function mapRowByHeader(headers, mapping, source) {
  const row=Object.fromEntries(headers.map(header=>[header,'']));
  for(const header of headers){
    if(MANUAL_SHEET_HEADERS.has(header)) continue;
    const sourceKey=mapping?.[header];
    if(!sourceKey||!SOURCE_ALIASES[sourceKey]) continue;
    row[header]=source[sourceKey]??'';
  }
  for(const header of headers){if(/^Shape$/i.test(header)||/^Dimension$/i.test(header))row[header]='';}
  return row;
}

function encryptionKey(value) {
  if (!value) return null;
  if (/^[a-f0-9]{64}$/i.test(value)) return Buffer.from(value,'hex');
  try { const key=Buffer.from(value,'base64'); if(key.length===32)return key; } catch {}
  return null;
}
function safeString(value,max=300) { return String(value||'').replace(/[\r\n\t]/g,' ').slice(0,max); }
function sheetRange(tab, range='1:1') { return `'${String(tab).replaceAll("'","''")}'!${range}`; }
function columnLabel(index) {
  let value=Number(index)+1,label='';
  while(value>0){const remainder=(value-1)%26;label=String.fromCharCode(65+remainder)+label;value=Math.floor((value-1)/26);}
  return label;
}
function googleMessage(code, status) {
  if (code==='invalid_grant') return 'Google đã thu hồi hoặc làm hết hạn quyền đã cấp. Hãy kết nối lại tài khoản.';
  if (status===401) return 'Access token hết hạn và không làm mới được. Hãy kết nối lại Google.';
  if (status===403) return 'Tài khoản Google thiếu quyền hoặc chưa được cấp quyền cho tài nguyên này. Kiểm tra quyền Sheets/Drive và chọn đúng tài khoản.';
  if (status===404) return 'Không tìm thấy tài nguyên hoặc tài khoản hiện tại chưa được cấp quyền xem tài nguyên đó.';
  return 'Google từ chối yêu cầu. Kiểm tra API đã bật, spreadsheet/folder ID và quyền của tài khoản.';
}

export function createGoogleWorkspaceAdapter(env=process.env, {
  fetchImpl = globalThis.fetch,
  accessTokenProvider = null,
  allowOrderWrites = false,
  orderWriteJournal = null
} = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('Google adapter cần fetchImpl.');
  const config={
    clientId:String(env.GOOGLE_CLIENT_ID||'').trim(),
    clientSecret:String(env.GOOGLE_CLIENT_SECRET||''),
    encryptionKey:encryptionKey(String(env.APP_ENCRYPTION_KEY||'').trim()),
    redirectUri:String(env.GOOGLE_REDIRECT_URI||'http://127.0.0.1:4173/api/integrations/google/callback').trim(),
    ordersSpreadsheetId:String(env.GOOGLE_ORDERS_SPREADSHEET_ID||'').trim(),
    ideasSpreadsheetId:String(env.GOOGLE_IDEAS_SPREADSHEET_ID||'').trim(),
    driveFolderId:String(env.GOOGLE_DRIVE_FOLDER_ID||'').trim(),
    orderTab:String(env.GOOGLE_ORDERS_TAB||'#Order_T12').trim(),
    skuTab:String(env.GOOGLE_SKU_TAB||'SKU').trim(),
    ideaCriteriaTab:String(env.GOOGLE_IDEA_CRITERIA_TAB||'Tiêu chí').trim(),
    ideaTab:String(env.GOOGLE_IDEA_TAB||'IDEA NAIL').trim()
  };
  const credentials=Boolean(config.clientId&&config.clientSecret&&config.encryptionKey);
  const oauthStates=new Map();
  const auth={refreshToken:'',email:'',scopes:[],connectedAt:'',accessToken:'',accessExpiresAt:0,needsReconnect:false};
  let initialized=false;
  let lastCheck=null;
  let lastError='';
  let lastErrorCode='';
  let skuWriteQueue=Promise.resolve();
  let orderWriteQueue=Promise.resolve();
  let orderJournalStartupStatus=null;

  function publicConfig(){return {redirectUri:config.redirectUri,ordersSpreadsheetId:config.ordersSpreadsheetId,ideasSpreadsheetId:config.ideasSpreadsheetId,driveFolderId:config.driveFolderId,orderTab:config.orderTab,skuTab:config.skuTab,ideaCriteriaTab:config.ideaCriteriaTab,ideaTab:config.ideaTab,requiredScopes:AUTH_SCOPES.slice()};}
  function status(){
    const configured=Boolean(config.clientId&&config.clientSecret&&config.encryptionKey);
    const missingConfiguration=[!config.clientId&&'GOOGLE_CLIENT_ID',!config.clientSecret&&'GOOGLE_CLIENT_SECRET',!config.encryptionKey&&'APP_ENCRYPTION_KEY',!config.driveFolderId&&'GOOGLE_DRIVE_FOLDER_ID'].filter(Boolean);
    const connected=Boolean(auth.refreshToken&&!auth.needsReconnect);
    let state='demo',mode='demo',message='Chưa cấu hình Google OAuth ở backend.';
    if(!configured){if(config.clientId||config.clientSecret||env.APP_ENCRYPTION_KEY){state='configuration_error';mode='demo';message='Thiếu Client ID, Client Secret hoặc khóa mã hóa 32 byte; Google chưa được bật.';}}
    else if(lastError){state='error';mode=connected?'connected':'configured';message=lastError;}
    else if(connected){state=lastCheck?.sheets?.ok?'live':'connected';mode=lastCheck?.sheets?.ok?'live':'connected';message=lastCheck?.sheets?.ok?'OAuth và đọc Google Sheets đã kiểm tra thành công.':'OAuth đã cấp quyền; hãy kiểm tra khả năng đọc Sheet/Drive.';}
    else {state='not_connected';mode='configured';message='Đã cấu hình credentials; chưa kết nối tài khoản Google.';}
    return {credentials:configured,connected,ready:connected&&Boolean(lastCheck?.sheets?.ok),state,mode,message,missingConfiguration,accountEmail:connected?auth.email:'',connectedAt:connected?auth.connectedAt:'',lastCheck,lastError:lastError||'',lastErrorCode:lastErrorCode||'',grantedScopes:connected?auth.scopes:[],requiredScopes:AUTH_SCOPES.slice(),driveScope:DRIVE_SCOPE,sheetsScope:SHEET_SCOPE,config:publicConfig()};
  }
  function assertConfigured(){if(!config.clientId||!config.clientSecret)throw new GoogleWorkspaceError('GOOGLE_CREDENTIALS_MISSING','Chưa cấu hình GOOGLE_CLIENT_ID và GOOGLE_CLIENT_SECRET trong file .env.',503);if(!config.encryptionKey)throw new GoogleWorkspaceError('APP_ENCRYPTION_KEY_INVALID','APP_ENCRYPTION_KEY phải là 32 byte, nhập dạng Base64 hoặc 64 ký tự hex.');}
  async function saveEncryptedToken(){
    assertConfigured();
    if(!auth.refreshToken)throw new GoogleWorkspaceError('GOOGLE_REFRESH_TOKEN_MISSING','Google không trả refresh token. Ngắt kết nối ứng dụng trong Google Account rồi kết nối lại để cấp quyền offline.');
    const payload=Buffer.from(JSON.stringify({refreshToken:auth.refreshToken,email:auth.email,scopes:auth.scopes,connectedAt:auth.connectedAt}));
    const iv=randomBytes(12);const cipher=createCipheriv('aes-256-gcm',config.encryptionKey,iv);const ciphertext=Buffer.concat([cipher.update(payload),cipher.final()]);
    await mkdir(path.dirname(TOKEN_FILE),{recursive:true});
    const tempFile=`${TOKEN_FILE}.tmp`;await writeFile(tempFile,JSON.stringify({version:1,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:ciphertext.toString('base64')}),{mode:0o600});await rename(tempFile,TOKEN_FILE);
  }
  async function initialize(){
    if(initialized)return status();initialized=true;
    if(!credentials)return status();
    try{
      const raw=JSON.parse(await readFile(TOKEN_FILE,'utf8'));
      const decipher=createDecipheriv('aes-256-gcm',config.encryptionKey,Buffer.from(raw.iv,'base64'));decipher.setAuthTag(Buffer.from(raw.tag,'base64'));
      const payload=JSON.parse(Buffer.concat([decipher.update(Buffer.from(raw.data,'base64')),decipher.final()]).toString('utf8'));
      auth.refreshToken=String(payload.refreshToken||'');auth.email=String(payload.email||'');auth.scopes=Array.isArray(payload.scopes)?payload.scopes:[];auth.connectedAt=String(payload.connectedAt||'');
    }catch(error){if(error.code!=='ENOENT'){lastError='Không thể mở token Google đã mã hóa. Kiểm tra APP_ENCRYPTION_KEY có giữ nguyên như lúc kết nối.';lastErrorCode='TOKEN_STORE_DECRYPT_FAILED';}}
    return status();
  }
  async function initializeOrderWriteJournal(){
    if(!orderWriteJournal||typeof orderWriteJournal.initialize!=='function'){
      orderJournalStartupStatus={ok:false,mode:'disabled',requiresReconciliation:false};
      return orderJournalStartupStatus;
    }
    try{
      const result=await orderWriteJournal.initialize();
      orderJournalStartupStatus={ok:true,mode:result.mode||'local-file',entryCount:result.entryCount||0,counts:result.counts||{},requiresReconciliation:Boolean(result.requiresReconciliation),lockPresent:Boolean(result.lockPresent)};
    }catch(error){orderJournalStartupStatus={ok:false,code:safeString(error?.code||'ORDER_SHEET_JOURNAL_UNAVAILABLE',80),requiresReconciliation:true};}
    return orderJournalStartupStatus;
  }
  function startOAuth({pickerFolderId=''}={}){
    assertConfigured();
    const now=Date.now();for(const [key,item] of oauthStates)if(item.expiresAt<now)oauthStates.delete(key);
    const state=randomBytes(32).toString('base64url');const verifier=randomBytes(48).toString('base64url');
    if(pickerFolderId&&!/^[A-Za-z0-9_-]+$/.test(pickerFolderId))throw new GoogleWorkspaceError('DRIVE_FOLDER_REQUIRED','Chưa chọn thư mục Drive.',422);
    oauthStates.set(state,{verifier,expiresAt:now+10*60*1000,pickerFolderId});
    const challenge=createHash('sha256').update(verifier).digest('base64url');
    const url=new URL(AUTH_URL);url.searchParams.set('client_id',config.clientId);url.searchParams.set('redirect_uri',config.redirectUri);url.searchParams.set('response_type','code');url.searchParams.set('scope',AUTH_SCOPES.join(' '));url.searchParams.set('access_type','offline');url.searchParams.set('include_granted_scopes','true');url.searchParams.set('state',state);url.searchParams.set('code_challenge',challenge);url.searchParams.set('code_challenge_method','S256');
    if(pickerFolderId){
      // Keep Picker separate from the durable Sheets grant. One Pick accepts drive.file only.
      for(const [key,value] of Object.entries({scope:DRIVE_SCOPE,access_type:'online',include_granted_scopes:'false',
        prompt:'consent',trigger_onepick:'true',allow_folder_selection:'true',allow_multiple:'false',
        mimetypes:'application/vnd.google-apps.folder',file_ids:pickerFolderId}))url.searchParams.set(key,value);
      if(auth.email)url.searchParams.set('login_hint',auth.email);
    }else if(!auth.refreshToken||auth.needsReconnect)url.searchParams.set('prompt','consent');
    return {authorizationUrl:url.toString(),expiresIn:600};
  }
  function consumeState(value){
    const provided=String(value||'');const item=oauthStates.get(provided);if(!item||item.expiresAt<Date.now()){if(item)oauthStates.delete(provided);throw new GoogleWorkspaceError('OAUTH_STATE_INVALID','Yêu cầu OAuth đã hết hạn hoặc không hợp lệ. Hãy bắt đầu kết nối lại.',400);}
    oauthStates.delete(provided);return item;
  }
  function recordError(error){lastError=safeString(error?.message||'Google integration gặp lỗi.',400);lastErrorCode=safeString(error?.code||'GOOGLE_INTEGRATION_ERROR',80);return status();}
  async function tokenRequest(params){
    let response;
    try{response=await fetchImpl(TOKEN_URL,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params),signal:AbortSignal.timeout(API_TIMEOUT_MS)});}
    catch{throw new GoogleWorkspaceError('GOOGLE_NETWORK','Không kết nối được máy chủ OAuth Google. Kiểm tra kết nối Internet hoặc firewall rồi thử lại.',502);}
    let body={};try{body=await response.json();}catch{}
    if(!response.ok)throw new GoogleWorkspaceError(String(body.error||'GOOGLE_OAUTH_FAILED'),googleMessage(String(body.error||''),response.status),response.status);
    return body;
  }
  async function readLabelFolder(id,token){
    const folder=await googleJson(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=id,name,mimeType,capabilities(canAddChildren),trashed`,token);
    const ok=folder.id===id&&folder.mimeType==='application/vnd.google-apps.folder'&&folder.trashed===false;
    return {ok,folderId:folder.id,name:folder.name,mimeType:folder.mimeType,canAddChildren:ok&&folder.capabilities?.canAddChildren===true,
      error:ok?'':'ID cấu hình không phải thư mục Drive hợp lệ hoặc thư mục đã bị xóa.'};
  }
  async function handleCallback(url,{currentFolderId=''}={}){
    const parsed=url instanceof URL?url:new URL(String(url));
    const stateItem=consumeState(parsed.searchParams.get('state'));
    const oauthError=parsed.searchParams.get('error');
    if(oauthError){lastError=oauthError==='access_denied'?'Bạn đã từ chối quyền Google. Chưa có dữ liệu nào được đọc hoặc ghi.':`Google OAuth trả lỗi ${safeString(oauthError,80)}.`;lastErrorCode='OAUTH_CONSENT_DECLINED';throw new GoogleWorkspaceError(lastErrorCode,lastError,400);}
    const code=parsed.searchParams.get('code');if(!code)throw new GoogleWorkspaceError('OAUTH_CODE_MISSING','Google không trả authorization code. Hãy thử kết nối lại.',400);
    if(stateItem.pickerFolderId){
      const picked=parsed.searchParams.getAll('picked_file_ids');
      if(picked.length!==1||picked[0]!==stateItem.pickerFolderId||currentFolderId!==stateItem.pickerFolderId)
        throw new GoogleWorkspaceError('DRIVE_FOLDER_MISMATCH','Google chưa trả đúng một thư mục đã lưu. Giữ nguyên cấu hình và kiểm tra lại thư mục.',409);
    }
    let result;try{result=await tokenRequest({code,client_id:config.clientId,client_secret:config.clientSecret,redirect_uri:config.redirectUri,grant_type:'authorization_code',code_verifier:stateItem.verifier});}catch(error){recordError(error);throw error;}
    const scopes=String(result.scope||'').split(/\s+/).filter(Boolean);
    if(stateItem.pickerFolderId){
      if(!result.access_token||!scopes.includes(DRIVE_SCOPE))throw new GoogleWorkspaceError('GOOGLE_SCOPE_MISSING','Google chưa cấp quyền chọn thư mục.',403);
      // Verify both the grant just made and the existing connection used for unattended uploads.
      // Never replace the workspace refresh token with this drive-only grant.
      const picked=await readLabelFolder(currentFolderId,result.access_token);
      if(!picked.canAddChildren)throw new GoogleWorkspaceError('DRIVE_FOLDER_READ_ONLY','Tài khoản chưa có quyền thêm tệp vào thư mục Label.',403);
      const connected=await readLabelFolder(currentFolderId,await getAccessToken());
      if(!connected.canAddChildren)throw new GoogleWorkspaceError('DRIVE_CONNECTION_NOT_GRANTED','Tài khoản của ShopFlow chưa thể thêm tệp. Kiểm tra đúng tài khoản Google.',403);
      if(lastCheck)lastCheck={...lastCheck,drive:connected,ok:Boolean(lastCheck.sheets?.ok)};
      lastError='';lastErrorCode='';
      return {ok:true,folderGranted:true};
    }
    const missing=[SHEET_SCOPE,DRIVE_SCOPE].filter(scope=>!scopes.includes(scope));
    if(missing.length){lastError='Google chưa cấp đủ quyền Sheets/Drive đã yêu cầu. Hãy xem lại Data Access và kết nối lại.';lastErrorCode='GOOGLE_SCOPE_MISSING';throw new GoogleWorkspaceError(lastErrorCode,lastError,403);}
    auth.accessToken=String(result.access_token||'');auth.accessExpiresAt=Date.now()+Math.max(0,Number(result.expires_in||3600)-60)*1000;
    if(result.refresh_token)auth.refreshToken=String(result.refresh_token);
    if(!auth.refreshToken)throw new GoogleWorkspaceError('GOOGLE_REFRESH_TOKEN_MISSING','Google không trả refresh token. Hãy thu hồi quyền ứng dụng trong Google Account rồi kết nối lại.',400);
    auth.scopes=scopes;auth.connectedAt=new Date().toISOString();auth.needsReconnect=false;lastError='';lastErrorCode='';lastCheck=null;
    try{const profile=await googleJson('https://openidconnect.googleapis.com/v1/userinfo',auth.accessToken);auth.email=String(profile.email||'');}catch{auth.email='';}
    await saveEncryptedToken();
    return {ok:true,accountEmail:auth.email};
  }
  async function getAccessToken(){
    if (typeof accessTokenProvider === 'function') {
      const injectedToken = String(await accessTokenProvider() || '').trim();
      if (!injectedToken) throw new GoogleWorkspaceError('GOOGLE_TEST_TOKEN_MISSING','Access token provider không trả token.',401);
      return injectedToken;
    }
    await initialize();assertConfigured();
    if(!auth.refreshToken||auth.needsReconnect)throw new GoogleWorkspaceError('GOOGLE_NOT_CONNECTED',lastError||'Chưa kết nối tài khoản Google. Bấm “Kết nối Google” trước.',401);
    if(auth.accessToken&&auth.accessExpiresAt>Date.now())return auth.accessToken;
    let result;
    try{result=await tokenRequest({client_id:config.clientId,client_secret:config.clientSecret,refresh_token:auth.refreshToken,grant_type:'refresh_token'});}
    catch(error){if(error.code==='invalid_grant'){auth.needsReconnect=true;auth.refreshToken='';lastError=error.message;lastErrorCode=error.code;await rm(TOKEN_FILE,{force:true});}throw error;}
    auth.accessToken=String(result.access_token||'');auth.accessExpiresAt=Date.now()+Math.max(0,Number(result.expires_in||3600)-60)*1000;
    if(result.scope)auth.scopes=String(result.scope).split(/\s+/).filter(Boolean);
    return auth.accessToken;
  }
  async function googleJson(url,accessToken,options={}){
    let response;
    const headers={...(options.headers||{}),authorization:`Bearer ${accessToken}`};if(options.body&&!Object.keys(headers).some(key=>key.toLowerCase()==='content-type'))headers['content-type']='application/json';
    try{response=await fetchImpl(url,{...options,headers,signal:AbortSignal.timeout(API_TIMEOUT_MS)});}
    catch{throw new GoogleWorkspaceError('GOOGLE_NETWORK','Không kết nối được Google API. Kiểm tra Internet/firewall rồi thử lại.',502);}
    const raw=await response.text();let body={};try{body=raw?JSON.parse(raw):{};}catch{}
    if(!response.ok){
      const reason=String(body.error?.errors?.[0]?.reason||body.error?.status||'');
      const apiMessage=String(body.error?.message||'');
      const code=response.status===401?'GOOGLE_TOKEN_INVALID':response.status===403?'GOOGLE_PERMISSION_REQUIRED':response.status===404?'GOOGLE_RESOURCE_NOT_FOUND':'GOOGLE_API_ERROR';
      const error=new GoogleWorkspaceError(code,googleMessage(reason,response.status),response.status);
      error.metadataCapacityExceeded=/(?:developer.?metadata.{0,80}(?:limit|quota|maximum|exceed|too many)|(?:limit|quota|maximum|exceed|too many).{0,80}developer.?metadata)/i.test(`${reason} ${apiMessage}`);
      throw error;
    }
    return body;
  }
  async function readSpreadsheetMetadata(spreadsheetId,tab){
    if(!spreadsheetId||!tab)throw new GoogleWorkspaceError('SHEET_CONFIG_MISSING','Thiếu spreadsheet ID hoặc tên tab trong cấu hình.');
    const token=await getAccessToken();const range=encodeURIComponent(sheetRange(tab));
    const url=`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?includeGridData=true&ranges=${range}&fields=spreadsheetId,properties(title),sheets(properties(sheetId,title,gridProperties(columnCount)),data(startColumn,columnMetadata(hiddenByUser)))`;
    const meta=await googleJson(url,token);const sheet=(meta.sheets||[]).find(item=>item.properties?.title===tab);
    if(!sheet)throw new GoogleWorkspaceError('SHEET_TAB_NOT_FOUND',`Không tìm thấy tab “${safeString(tab,80)}” trong spreadsheet đã cấu hình.`,404);
    const hidden=[];(sheet.data||[]).forEach(data=>{const startColumn=Number(data.startColumn||0);(data.columnMetadata||[]).forEach((column,index)=>{if(column.hiddenByUser)hidden.push(startColumn+index+1);});});
    return {spreadsheetId:meta.spreadsheetId,title:meta.properties?.title||'',tab,sheetId:sheet.properties.sheetId,columnCount:Number(sheet.properties?.gridProperties?.columnCount||0),hiddenColumns:[...new Set(hidden)].sort((a,b)=>a-b)};
  }
  async function readHeaders({spreadsheetId,tab}){
    const metadata=await readSpreadsheetMetadata(spreadsheetId,tab);const token=await getAccessToken();const range=encodeURIComponent(sheetRange(tab));
    const data=await googleJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${range}?valueRenderOption=FORMATTED_VALUE`,token);
    const headers=(data.values?.[0]||[]).map(value=>String(value??''));
    const hiddenHeaders=metadata.hiddenColumns.map(index=>({index,header:headers[index-1]||''}));
    return {...metadata,headers,hiddenHeaders,source:'google-live',readAt:new Date().toISOString()};
  }
  async function readValues({spreadsheetId,tab,range='A:Z'}){
    const token=await getAccessToken();const full=encodeURIComponent(sheetRange(tab,range));
    const result=await googleJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${full}?valueRenderOption=FORMATTED_VALUE`,token);
    return {mode:'google-live',tab,range:result.range||sheetRange(tab,range),values:result.values||[],readAt:new Date().toISOString()};
  }
  async function inspectSkuOrderHistory({spreadsheetId=config.ordersSpreadsheetId,tab=config.orderTab,linkMockup}={}){
    if(!spreadsheetId||!tab)throw new GoogleWorkspaceError('SKU_ORDER_HISTORY_CONFIG_MISSING','Cáº§n cáº¥u hÃ¬nh tab Ä‘Æ¡n hÃ ng Ä‘á»ƒ kiá»ƒm tra Link mockup trÆ°á»›c khi cáº¥p SKU.',409);
    const headerResult=await readHeaders({spreadsheetId,tab});
    const linkColumns=headerResult.headers.map((header,index)=>({header,index})).filter(item=>item.header==='Link mockup'||item.header==='Link SP');
    if(!linkColumns.length)throw new GoogleWorkspaceError('SKU_ORDER_HISTORY_MAPPING_REQUIRED','Tab Ä‘Æ¡n hÃ ng khÃ´ng cÃ³ cá»™t Link mockup hoáº·c Link SP Ä‘á»ƒ Ä‘á»‘i chiáº¿u chÃ­nh xÃ¡c.',409);
    const orderIdColumn=headerResult.headers.indexOf('ID Order');
    const token=await getAccessToken();
    const params=new URLSearchParams({includeGridData:'true',fields:'sheets(data(startRow,startColumn,rowData(values(effectiveValue,hyperlink,userEnteredValue))))'});
    for(const column of linkColumns)params.append('ranges',sheetRange(tab,`${columnLabel(column.index)}2:${columnLabel(column.index)}`));
    if(orderIdColumn>=0)params.append('ranges',sheetRange(tab,`${columnLabel(orderIdColumn)}2:${columnLabel(orderIdColumn)}`));
    const grid=await googleJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?${params}`,token);
    const values=[headerResult.headers.slice()];
    for(const range of grid.sheets?.[0]?.data||[]){
      const startRow=Number(range.startRow??1),startColumn=Number(range.startColumn??0);
      for(let rowOffset=0;rowOffset<(range.rowData||[]).length;rowOffset++){
        const rowIndex=startRow+rowOffset;values[rowIndex]??=[];
        const cells=range.rowData[rowOffset]?.values||[];
        for(let columnOffset=0;columnOffset<cells.length;columnOffset++)values[rowIndex][startColumn+columnOffset]=cells[columnOffset]||{};
      }
    }
    if(orderIdColumn>=0){
      const orderIdLetter=columnLabel(orderIdColumn);const orderIdValues=await readValues({spreadsheetId,tab,range:`${orderIdLetter}2:${orderIdLetter}`});
      for(let index=0;index<orderIdValues.values.length;index++){const rowIndex=index+1;values[rowIndex]??=[];values[rowIndex][orderIdColumn]=orderIdValues.values[index]?.[0]??'';}
    }
    const result=inspectExactOrderSheetLinks({headers:headerResult.headers,values,linkMockup});
    return {...result,tab,readAt:new Date().toISOString(),source:'google-orders-sheet'};
  }
  async function inspectSkuMapping({spreadsheetId=config.ordersSpreadsheetId,tab=config.skuTab,linkMockup,dateKey}={}){
    let cleanLink=String(linkMockup||'').trim();
    if(!cleanLink)throw new GoogleWorkspaceError('SKU_LINK_REQUIRED','Nhập Link mockup chính xác trước khi tra SKU.');
    try{const parsed=new URL(cleanLink);if(parsed.protocol!=='https:'||parsed.username||parsed.password)throw new Error();}catch{throw new GoogleWorkspaceError('SKU_LINK_INVALID','Link mockup phải là URL HTTPS hợp lệ, không chứa thông tin đăng nhập.');}
    if(!spreadsheetId||!tab)throw new GoogleWorkspaceError('SKU_SHEET_CONFIG_MISSING','Cần cấu hình Google Sheet và tab SKU.');
    const headerResult=await readHeaders({spreadsheetId,tab});
    const hidden=new Set(headerResult.hiddenHeaders.map(item=>item.header));
    const skuColumn=headerResult.headers.indexOf('SKU');
    const mockupColumn=headerResult.headers.indexOf('Link mockup');
    if(skuColumn<0||mockupColumn<0)throw new GoogleWorkspaceError('SKU_HEADER_MAPPING_UNCONFIRMED','Tab SKU cần có header SKU và Link mockup để tra mapping an toàn.',409);
    if(hidden.has('SKU')||hidden.has('Link mockup'))throw new GoogleWorkspaceError('SKU_HEADER_HIDDEN','Không ghi vào cột SKU hoặc Link mockup đang bị ẩn.',409);
    const data=await readValues({spreadsheetId,tab,range:'A:Z'});
    const values=data.values||[];
    const rows=values.slice(1);
    const matches=rows.map((row,index)=>({row,index:index+2,sku:String(row[skuColumn]||'').trim(),linkMockup:String(row[mockupColumn]||'').trim()})).filter(item=>item.linkMockup===cleanLink);
    if(matches.length>1)throw new GoogleWorkspaceError('SKU_MAPPING_AMBIGUOUS','Có nhiều dòng SKU trùng Link mockup; cần nhân viên đối chiếu.',409);
    const existing=matches[0]||null;
    const localDate=dateKey||new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()).replaceAll('-','');
    if(!/^\d{8}$/.test(localDate))throw new GoogleWorkspaceError('SKU_DATE_INVALID','Ngày tạo SKU không hợp lệ.');
    const pattern=new RegExp(`^NAIL${localDate}\\.(\\d+)$`);
    const maxSequence=rows.reduce((max,row)=>{const match=String(row[skuColumn]||'').trim().match(pattern);return match?Math.max(max,Number(match[1])||0):max;},0);
    const lastNonEmptyIndex=values.reduce((last,row,index)=>row.some(value=>String(value??'').trim()!=='')?index:last,0);
    const appendRow=Math.max(2,lastNonEmptyIndex+2);
    return {mode:'google-live',tab,linkMockup:cleanLink,existing:existing?{sku:existing.sku,row:existing.index}:null,suggestedSku:existing?.sku||`NAIL${localDate}.${maxSequence+1}`,nextSequence:maxSequence+1,appendRow,readAt:data.readAt,headers:headerResult.headers};
  }
  async function appendSkuMapping({spreadsheetId=config.ordersSpreadsheetId,tab=config.skuTab,linkMockup,expectedSku,beforeWrite}={}){
    const task=skuWriteQueue.catch(()=>{}).then(async()=>{
      const preview=await inspectSkuMapping({spreadsheetId,tab,linkMockup});
      if(preview.existing){
        if(!preview.existing.sku)throw new GoogleWorkspaceError('SKU_MAPPING_INCOMPLETE','Link mockup đã có dòng nhưng chưa có SKU; cần nhân viên xử lý dòng đó.',409);
        return {sku:preview.existing.sku,linkMockup:preview.linkMockup,row:preview.existing.row,duplicate:true,recovered:true};
      }
      if(!expectedSku||preview.suggestedSku!==String(expectedSku))throw new GoogleWorkspaceError('SKU_PREVIEW_STALE',`Danh sách SKU đã thay đổi. Đã tính lại mã dự kiến ${preview.suggestedSku}; hãy xem preview mới.`,409);
      const skuColumn=preview.headers.indexOf('SKU');
      const mockupColumn=preview.headers.indexOf('Link mockup');
      const latest=await inspectSkuMapping({spreadsheetId,tab,linkMockup:preview.linkMockup});
      if(latest.existing){
        if(!latest.existing.sku)throw new GoogleWorkspaceError('SKU_MAPPING_INCOMPLETE','The confirmed Link mockup row has no SKU; review that row before continuing.',409);
        return {sku:latest.existing.sku,linkMockup:latest.linkMockup,row:latest.existing.row,duplicate:true,recovered:true};
      }
      if(latest.suggestedSku!==String(expectedSku))throw new GoogleWorkspaceError('SKU_PREVIEW_STALE',`The next available SKU is ${latest.suggestedSku}; preview it again before continuing.`,409);
      const token=await getAccessToken();
      const row=latest.appendRow;
      if(typeof beforeWrite==='function')await beforeWrite({spreadsheetId,tab,linkMockup:latest.linkMockup,expectedSku:String(expectedSku),row});
      const endpoint=`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`;
      await googleJson(endpoint,token,{method:'POST',body:JSON.stringify({valueInputOption:'RAW',data:[
        {range:sheetRange(tab,`${columnLabel(skuColumn)}${row}`),majorDimension:'ROWS',values:[[String(expectedSku)]]},
        {range:sheetRange(tab,`${columnLabel(mockupColumn)}${row}`),majorDimension:'ROWS',values:[[preview.linkMockup]]}
      ]})});
      // Confirm by the stable Link mockup key, so a lost append response is safely recoverable.
      const confirmed=await inspectSkuMapping({spreadsheetId,tab,linkMockup:preview.linkMockup});
      if(confirmed.existing?.sku!==String(expectedSku))throw new GoogleWorkspaceError('SKU_APPEND_UNCONFIRMED','Sheet không xác nhận được dòng SKU vừa ghi; giữ trạng thái cần kiểm tra và không ghi lại tự động.',503);
      return {sku:String(expectedSku),linkMockup:preview.linkMockup,row:confirmed.existing.row,duplicate:false,recovered:false};
    });
    skuWriteQueue=task.then(()=>undefined,()=>undefined);
    return task;
  }
  async function checkConnection({ordersSpreadsheetId=config.ordersSpreadsheetId,orderTab=config.orderTab,skuTab=config.skuTab,ideasSpreadsheetId=config.ideasSpreadsheetId,ideaCriteriaTab=config.ideaCriteriaTab,ideaTab=config.ideaTab,driveFolderId=config.driveFolderId}={}){
    const report={checkedAt:new Date().toISOString(),ok:false,sheets:{ok:false,resources:[]},drive:{ok:false,folderId:driveFolderId,error:'Chưa kiểm tra.'}};
    try{await getAccessToken();}catch(error){lastError=error.message;lastErrorCode=error.code||'GOOGLE_AUTH_ERROR';report.error=lastError;lastCheck=report;return {ok:false,report,status:status()};}
    const checks=[['Đơn hàng',ordersSpreadsheetId,orderTab],['SKU',ordersSpreadsheetId,skuTab],...(ideasSpreadsheetId?[['Tiêu chí',ideasSpreadsheetId,ideaCriteriaTab],['IDEA NAIL',ideasSpreadsheetId,ideaTab]]:[])];
    for(const [name,spreadsheetId,tab] of checks){try{const result=await readHeaders({spreadsheetId,tab});report.sheets.resources.push({name,spreadsheetId,title:result.title,tab:result.tab,headers:result.headers,hiddenHeaders:result.hiddenHeaders,ok:result.headers.length>0});}catch(error){report.sheets.resources.push({name,spreadsheetId,tab,ok:false,error:error.message,code:error.code||'SHEET_READ_FAILED'});}}
    const failed=report.sheets.resources.filter(item=>!item.ok);report.sheets.ok=failed.length===0;
    try{report.drive=await readLabelFolder(driveFolderId,await getAccessToken());}
    catch(error){report.drive={ok:false,folderId:driveFolderId,error:error.message,code:error.code||'DRIVE_FOLDER_UNAVAILABLE',remedy:'Bấm Cấp quyền thư mục Label và chọn đúng thư mục đã lưu bằng tài khoản Google kết nối với ShopFlow.'};}
    report.ok=report.sheets.ok&&report.drive.ok;
    lastCheck=report;lastError=failed.length?failed[0].error:(report.drive.ok?'':report.drive.error);lastErrorCode=failed.length?failed[0].code:(report.drive.ok?'':report.drive.code||'DRIVE_FOLDER_UNAVAILABLE');
    return {ok:report.ok,report,status:status()};
  }
  async function disconnect({revoke=true}={}){
    const refreshToken=auth.refreshToken;
    if(revoke&&refreshToken){try{await fetchImpl('https://oauth2.googleapis.com/revoke',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:refreshToken}),signal:AbortSignal.timeout(API_TIMEOUT_MS)});}catch{}}
    auth.refreshToken='';auth.email='';auth.scopes=[];auth.connectedAt='';auth.accessToken='';auth.accessExpiresAt=0;auth.needsReconnect=false;lastCheck=null;lastError='';lastErrorCode='';
    await rm(TOKEN_FILE,{force:true});
    return status();
  }
  async function previewLabelUpload({name,folderId=config.driveFolderId,idempotencyKey=''}){
    const cleanName=safeString(name,180);
    if(!cleanName||!folderId)throw new GoogleWorkspaceError('DRIVE_LABEL_CONFIG_MISSING','Label name and Drive folder are required.');
    if(!/\.(pdf|png|jpe?g)$/i.test(cleanName))throw new GoogleWorkspaceError('LABEL_FILE_TYPE_UNSUPPORTED','Drive Labels accept PDF, PNG, or JPEG.');
    const stableKey=safeString(idempotencyKey,120);
    if(stableKey&&!/^[A-Za-z0-9._:-]+$/.test(stableKey))throw new GoogleWorkspaceError('DRIVE_IDEMPOTENCY_KEY_INVALID','Drive idempotency key is invalid.');
    const token=await getAccessToken();
    let keyedFiles=[];
    if(stableKey){
      const propertyQuery="appProperties has { key='shopflowLabelKey' and value='"+stableKey+"' } and trashed=false";
      const keyed=await googleJson('https://www.googleapis.com/drive/v3/files?q='+encodeURIComponent(propertyQuery)+'&fields=files(id,name,webViewLink,mimeType,appProperties,parents)&pageSize=100&includeItemsFromAllDrives=true&supportsAllDrives=true',token);
      keyedFiles=keyed.files||[];
    }
    const nameQuery="'"+String(folderId).replaceAll("'","\\'")+"' in parents and name='"+cleanName.replaceAll("'","\\'")+"' and trashed=false";
    const existing=await googleJson('https://www.googleapis.com/drive/v3/files?q='+encodeURIComponent(nameQuery)+'&fields=files(id,name,webViewLink,mimeType,appProperties,parents)&pageSize=100&includeItemsFromAllDrives=true&supportsAllDrives=true',token);
    const classified=classifyDriveLabelFiles({idempotencyKey:stableKey,folderId:String(folderId),name:cleanName,keyedFiles,sameNameFiles:existing.files||[]});
    if(classified.status==='ambiguous'){
      const error=new GoogleWorkspaceError('DRIVE_IDEMPOTENCY_AMBIGUOUS','Drive has multiple files with this Label key; staff review is required.',409);
      error.details={matches:classified.matches.map(({sameLabel,...file})=>file)};
      throw error;
    }
    if(classified.status==='wrong_folder'||classified.status==='parent_unknown'){
      const {sameLabel,...existingFile}=classified.existingFile;
      return {name:cleanName,folderId,exists:true,existingCount:1,alreadyUploaded:false,canUpload:false,blockedReason:classified.status==='wrong_folder'?'DRIVE_LABEL_WRONG_FOLDER':'DRIVE_LABEL_PARENT_UNKNOWN',existingFile,nameCollisions:classified.nameCollisions,checkedAt:new Date().toISOString()};
    }
    if(classified.status==='recovered'){
      const {sameLabel,...existingFile}=classified.existingFile;
      return {name:cleanName,folderId,exists:true,existingCount:1,alreadyUploaded:true,canUpload:true,existingFile,nameCollisions:classified.nameCollisions,checkedAt:new Date().toISOString()};
    }
    return {name:cleanName,folderId,exists:classified.nameCollisions.length>0,existingCount:classified.nameCollisions.length,alreadyUploaded:false,canUpload:classified.status==='new',nameCollisions:classified.nameCollisions,checkedAt:new Date().toISOString()};
  }
  async function uploadLabel({name,bytes,mimeType='application/pdf',folderId=config.driveFolderId,idempotencyKey=''}){
    if(!name)throw new GoogleWorkspaceError('LABEL_FILE_REQUIRED','Chọn file label PDF trước khi tải lên.');
    if(!/\.(pdf|png|jpe?g)$/i.test(String(name)))throw new GoogleWorkspaceError('LABEL_FILE_TYPE_UNSUPPORTED','Label Drive chỉ nhận PDF, PNG hoặc JPEG.');
    const preview=await previewLabelUpload({name,folderId,idempotencyKey});
    if(preview.alreadyUploaded&&preview.existingFile)return {...preview.existingFile,duplicate:true,recovered:true};
    if(preview.blockedReason==='DRIVE_LABEL_WRONG_FOLDER'){
      const error=new GoogleWorkspaceError('DRIVE_LABEL_WRONG_FOLDER','The Label idempotency key belongs to a file in another Drive folder. Staff must resolve the folder; ShopFlow will not move or copy it.',409);
      error.details={requestedFolderId:folderId,existingFile:preview.existingFile};
      throw error;
    }
    if(preview.blockedReason==='DRIVE_LABEL_PARENT_UNKNOWN')throw new GoogleWorkspaceError('DRIVE_LABEL_PARENT_UNKNOWN','Drive did not return the Label file parent folder. Staff review is required before retry.',409);
    if(!preview.canUpload)throw new GoogleWorkspaceError('DRIVE_FILE_EXISTS','Đã có file cùng tên trong thư mục Drive. Đổi tên hoặc xử lý bản cũ trước khi tải lên.',409);
    if(!bytes)throw new GoogleWorkspaceError('LABEL_FILE_REQUIRED','Label local không còn trong bộ nhớ; chưa tìm thấy file Drive theo khóa phục hồi. Tải lại Label rồi thử lại.',409);
    const token=await getAccessToken();
    const boundary=`shopflow_${randomBytes(16).toString('hex')}`;const metadata=Buffer.from(JSON.stringify({name:String(name),mimeType,parents:[folderId],...(idempotencyKey?{appProperties:{shopflowLabelKey:String(idempotencyKey)}}:{})}));const data=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes);
    const body=Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`),metadata,Buffer.from(`\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),data,Buffer.from(`\r\n--${boundary}--`)]);
    const result=await googleJson('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,webViewLink,mimeType,parents',token,{method:'POST',headers:{'content-type':`multipart/related; boundary=${boundary}`},body});
    if(!result.id||result.name!==String(name)||result.mimeType!==mimeType||!Array.isArray(result.parents)||result.parents.length!==1||result.parents[0]!==folderId)
      throw new GoogleWorkspaceError('DRIVE_UPLOAD_UNVERIFIED','Chưa xác minh được vị trí hoặc tên Label sau khi tải lên. Đối chiếu Drive trước khi thử lại.',409);
    return {id:result.id,name:result.name,url:result.webViewLink||`https://drive.google.com/file/d/${result.id}/view`,mimeType:result.mimeType};
  }

  async function searchOrderMetadata({spreadsheetId,token}){
    const endpoint=`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/developerMetadata:search`;
    const query=visibility=>googleJson(endpoint,token,{method:'POST',body:JSON.stringify({dataFilters:[{developerMetadataLookup:{visibility}}]})});
    const [documentResult,projectResult]=await Promise.all([query('DOCUMENT'),query('PROJECT')]);
    const byId=new Map();
    for(const item of [...(documentResult.matchedDeveloperMetadata||[]),...(projectResult.matchedDeveloperMetadata||[])]){
      const metadata=item.developerMetadata||{};
      const identity=metadata.metadataId==null?JSON.stringify(metadata):String(metadata.metadataId);
      if(!byId.has(identity))byId.set(identity,metadata);
    }
    return [...byId.values()];
  }
  const metadataSheetId=item=>Number(item.location?.sheetId??item.location?.dimensionRange?.sheetId);
  const metadataCharacters=item=>String(item.metadataKey||'').length+String(item.metadataValue||'').length;
  const journalRecord=(status,targetHash,sheetId)=>({status,targetHash,sheetId,updatedAt:new Date().toISOString()});
  const allMarkersPresent=(keys,metadata)=>keys.every(key=>metadata.some(item=>String(item.metadataKey||'')===ORDER_LINE_METADATA_KEY&&String(item.metadataValue||'')===key));
  function metadataUsage(metadata,sheetId){
    return {spreadsheet:metadata.reduce((sum,item)=>sum+metadataCharacters(item),0),sheet:metadata.filter(item=>metadataSheetId(item)===Number(sheetId)).reduce((sum,item)=>sum+metadataCharacters(item),0)};
  }
  async function appendOrderRows({spreadsheetId=config.ordersSpreadsheetId,tab=config.orderTab,preview,confirm=false,mappingConfirmed=false,idempotencyConfirmed=false,skipExistingOrders=false,signal,onWriteStart}={}){
    const task=orderWriteQueue.catch(()=>{}).then(async()=>{
      signal?.throwIfAborted();
      if(!allowOrderWrites)throw new GoogleWorkspaceError('SHEET_WRITE_BLOCKED','Ghi đơn Google Sheet đang bị khóa ở server; adapter chỉ nhận ghi khi được bật tường minh.',423);
      if(confirm!==true||mappingConfirmed!==true||idempotencyConfirmed!==true)throw new GoogleWorkspaceError('SHEET_WRITE_CONFIRMATION_REQUIRED','Cần xác nhận preview, mapping header và khóa chống ghi trùng trước khi ghi.',409);
      if(!spreadsheetId||!tab)throw new GoogleWorkspaceError('SHEET_CONFIG_MISSING','Thiếu spreadsheet ID hoặc tab đơn hàng.');
      if(!preview||preview.mode!=='preview-only'||preview.canWrite!==false||String(preview.tab||'')!==String(tab)||!Array.isArray(preview.headers)||!Array.isArray(preview.rows))throw new GoogleWorkspaceError('ORDER_SHEET_PREVIEW_INVALID','Preview đơn không hợp lệ hoặc không thuộc tab đã chọn.',409);
      const rows=preview.rows;
      if(!rows.length)return {written:0,duplicates:0,skipped:0,mode:'google-sheets-api'};
      const candidateRows=rows.filter(row=>row?.action==='append');
      if(!candidateRows.length)return {written:0,duplicates:rows.length,skipped:0,mode:'google-sheets-api'};
      if(!orderWriteJournal||orderWriteJournal.durable!==true||typeof orderWriteJournal.withExclusiveLock!=='function')throw new GoogleWorkspaceError('ORDER_SHEET_JOURNAL_REQUIRED','Ghi Sheet yêu cầu journal bền vững có khóa độc quyền cục bộ.',423);

      const inputKeys=new Set();
      for(const row of rows){
        if(!row||!['append','duplicate'].includes(row.action))throw new GoogleWorkspaceError('ORDER_SHEET_ROW_ACTION_INVALID','Preview có dòng chưa được duyệt hoặc trạng thái không hợp lệ.',409);
        if(row.action==='duplicate')continue;
        const shopId=String(row.shopId||''),orderId=String(row.orderId||''),lineItemId=String(row.lineItemId||'');
        if(!shopId||!orderId||!lineItemId||!/^[a-f0-9]{64}$/i.test(String(row.key||'')))throw new GoogleWorkspaceError('ORDER_SHEET_LINE_ID_REQUIRED','Chỉ ghi dòng có Shop ID, Order ID, line-item ID ổn định và khóa SHA-256.',409);
        const computed=createHash('sha256').update([shopId,orderId,lineItemId].join('\u001f')).digest('hex');
        if(computed!==String(row.key).toLowerCase())throw new GoogleWorkspaceError('ORDER_SHEET_IDEMPOTENCY_KEY_INVALID','Khóa chống trùng không khớp Shop ID, Order ID và line-item ID.',409);
        if(inputKeys.has(computed))throw new GoogleWorkspaceError('ORDER_SHEET_DUPLICATE_INPUT','Preview lặp cùng một line item; chưa ghi dòng nào.',409);
        inputKeys.add(computed);
      }

      return orderWriteJournal.withExclusiveLock(async journal=>{
        signal?.throwIfAborted();
        const headerResult=await readHeaders({spreadsheetId,tab});
        const rawHeaders=headerResult.headers.map(value=>String(value??''));
        const canonicalHeaders=rawHeaders.map(header=>header.trim()).filter(Boolean);
        const hiddenColumns=new Set(headerResult.hiddenColumns||[]);
        const visibleEntries=rawHeaders.map((header,index)=>({header,index})).filter(item=>item.header.trim()&&!hiddenColumns.has(item.index+1));
        const expectedVisible=visibleEntries.map(item=>item.header);
        if(new Set(canonicalHeaders).size!==canonicalHeaders.length)throw new GoogleWorkspaceError('ORDER_SHEET_HEADER_AMBIGUOUS','Tab đơn có header trùng; không thể ánh xạ an toàn.',409);
        if(JSON.stringify(preview.headers)!==JSON.stringify(expectedVisible))throw new GoogleWorkspaceError('ORDER_SHEET_SCHEMA_CHANGED','Header hoặc cột ẩn đã đổi sau preview; cần đọc lại header và tạo preview mới.',409);
        const columnCount=Math.max(headerResult.columnCount||0,rawHeaders.length);
        if(!columnCount||columnCount>18_278)throw new GoogleWorkspaceError('ORDER_SHEET_COLUMN_SCHEMA_INVALID','Không xác định được chiều rộng tab đích.',409);
        for(const row of candidateRows){
          if(!row.values||typeof row.values!=='object'||Array.isArray(row.values))throw new GoogleWorkspaceError('ORDER_SHEET_ROW_MAPPING_INVALID','Thiếu dữ liệu đã ánh xạ theo header trong preview.',409);
          if(Object.keys(row.values).some(header=>!expectedVisible.includes(header)))throw new GoogleWorkspaceError('ORDER_SHEET_ROW_MAPPING_INVALID','Preview chứa header không thuộc schema đang đọc.',409);
        }

        const token=await getAccessToken();
        const existingOrderIds = new Set();
        if (skipExistingOrders) {
          const index = rawHeaders.indexOf('ID Order');
          if (index < 0) throw new GoogleWorkspaceError('ORDER_ID_MAPPING_UNVERIFIED', 'Không tìm thấy cột ID Order để bỏ qua đơn đã có.', 409);
          const column = columnLabel(index);
          const {values} = await readValues({spreadsheetId,tab,range:`${column}2:${column}`});
          for (const [orderId] of values) existingOrderIds.add(String(orderId ?? '').trim());
        }
        signal?.throwIfAborted();
        const metadata=await searchOrderMetadata({spreadsheetId,token});
        const sheetMetadata=metadata.filter(item=>metadataSheetId(item)===Number(headerResult.sheetId));
        const markerCounts=new Map();
        for(const item of sheetMetadata){if(String(item.metadataKey||'')!==ORDER_LINE_METADATA_KEY)continue;const value=String(item.metadataValue||'');if(value)markerCounts.set(value,(markerCounts.get(value)||0)+1);}
        const targetHash=orderSheetTargetHash(spreadsheetId,tab);
        const appendable=[];let duplicateCount=rows.filter(row=>row.action==='duplicate').length;const recoveredKeys=[];
        const journalKeys=new Map();
        for(const row of candidateRows){
          const lineKey=String(row.key).toLowerCase();
          if((markerCounts.get(lineKey)||0)>1)throw new GoogleWorkspaceError('ORDER_SHEET_MARKER_DUPLICATE','Google Sheet có nhiều marker cho cùng line item; cần đối chiếu thủ công.',409);
          const localKey=orderSheetJournalKey({lineKey,targetHash});
          journalKeys.set(lineKey,localKey);
          const entry=await journal.get(localKey);
          if(entry&&(entry.targetHash!==targetHash||Number(entry.sheetId)!==Number(headerResult.sheetId)))throw new GoogleWorkspaceError('ORDER_SHEET_WRITE_NEEDS_RECONCILIATION','Tab Sheet có thể đã bị tạo lại hoặc thay đổi; cần đối chiếu journal và Sheet trước khi ghi.',409);
          if(markerCounts.has(lineKey)){
            duplicateCount++;
            if(entry?.status!=='confirmed'){await journal.setMany([{key:localKey,entry:journalRecord('confirmed',targetHash,headerResult.sheetId)}]);recoveredKeys.push(lineKey);}
            continue;
          }
          if(entry){
            if(entry.status==='pending'||entry.status==='uncertain')await journal.setMany([{key:localKey,entry:journalRecord('uncertain',targetHash,headerResult.sheetId)}]);
            if(entry.status==='capacity_blocked')throw new GoogleWorkspaceError('ORDER_SHEET_METADATA_CAPACITY','Ghi bị khóa do giới hạn developer metadata; cần nhân viên đối chiếu hoặc giải phóng metadata rồi xử lý có kiểm soát.',409);
            throw new GoogleWorkspaceError('ORDER_SHEET_WRITE_NEEDS_RECONCILIATION','Journal ghi nhận lần chạy trước nhưng không tìm thấy marker. Không thử ghi lại tự động; cần đối chiếu Sheet.',409);
          }
          if (existingOrderIds.has(String(row.orderId))) {
            duplicateCount++;
            continue;
          }
          appendable.push(row);
        }
        if(!appendable.length)return {written:0,duplicates:duplicateCount,skipped:0,recoveredKeys,mode:'google-sheets-api'};

        const metadataSnapshot=metadataUsage(metadata,headerResult.sheetId);
        const projectedCharacters=appendable.length*(ORDER_LINE_METADATA_KEY.length+64);
        if(metadataSnapshot.spreadsheet+projectedCharacters>=DEVELOPER_METADATA_LIMIT||metadataSnapshot.sheet+projectedCharacters>=DEVELOPER_METADATA_LIMIT){
          await journal.setMany(appendable.map(row=>({key:journalKeys.get(String(row.key).toLowerCase()),entry:journalRecord('capacity_blocked',targetHash,headerResult.sheetId)})));
          throw new GoogleWorkspaceError('ORDER_SHEET_METADATA_CAPACITY','Sheet gần hoặc vượt giới hạn developer metadata; không ghi dòng. Cần kiểm tra metadata hiện có và dung lượng còn lại.',409);
        }

        const keys=appendable.map(row=>String(row.key).toLowerCase());
        signal?.throwIfAborted();
        await journal.setMany(keys.map(key=>({key:journalKeys.get(key),entry:journalRecord('pending',targetHash,headerResult.sheetId)})));
        if(signal?.aborted){
          await journal.deleteMany(keys.map(key=>journalKeys.get(key)));
          signal.throwIfAborted();
        }
        const rowData=appendable.map(row=>{
          const cells=Array.from({length:columnCount},()=>({userEnteredValue:{stringValue:''}}));
          for(const {header,index} of visibleEntries){let value=String(row.values[header]??'');if(MANUAL_SHEET_HEADERS.has(header.trim())||/^(shape|dimension)$/i.test(header.trim()))value='';cells[index]={userEnteredValue:{stringValue:value}};}
          return {values:cells};
        });
        const requests=[{appendCells:{sheetId:headerResult.sheetId,rows:rowData,fields:'userEnteredValue'}}];
        for(const key of keys)requests.push({createDeveloperMetadata:{developerMetadata:{metadataKey:ORDER_LINE_METADATA_KEY,metadataValue:key,location:{sheetId:headerResult.sheetId},visibility:'DOCUMENT'}}});
        const batchEndpoint=`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`;
        // Once sent, let the batch and its journal verification finish in order.
        onWriteStart?.();
        try{await googleJson(batchEndpoint,token,{method:'POST',body:JSON.stringify({requests})});}
        catch(error){
          if(error.metadataCapacityExceeded){
            await journal.setMany(keys.map(key=>({key:journalKeys.get(key),entry:journalRecord('capacity_blocked',targetHash,headerResult.sheetId)})));
            throw new GoogleWorkspaceError('ORDER_SHEET_METADATA_CAPACITY','Google từ chối batch vì giới hạn developer metadata. Batch atomic bị từ chối; cần kiểm tra dung lượng metadata trước khi tiếp tục.',409);
          }
          if(error.code==='GOOGLE_NETWORK'||Number(error.status)>=500){
            let after=[];try{after=await searchOrderMetadata({spreadsheetId,token});}catch{}
            if(allMarkersPresent(keys,after)){
              await journal.setMany(keys.map(key=>({key:journalKeys.get(key),entry:journalRecord('confirmed',targetHash,headerResult.sheetId)})));
              return {written:appendable.length,duplicates:duplicateCount,recovered:true,recoveredKeys:keys,mode:'google-sheets-api'};
            }
            await journal.setMany(keys.map(key=>({key:journalKeys.get(key),entry:journalRecord('uncertain',targetHash,headerResult.sheetId)})));
            throw new GoogleWorkspaceError('ORDER_SHEET_WRITE_OUTCOME_UNKNOWN','Google không trả kết quả chắc chắn. Các line item đã bị khóa; cần đối chiếu Sheet/marker trước khi ghi tiếp.',503);
          }
          await journal.deleteMany(keys.map(key=>journalKeys.get(key)));
          throw error;
        }
        let confirmed=[];
        try{confirmed=await searchOrderMetadata({spreadsheetId,token});}
        catch{
          await journal.setMany(keys.map(key=>({key:journalKeys.get(key),entry:journalRecord('uncertain',targetHash,headerResult.sheetId)})));
          throw new GoogleWorkspaceError('ORDER_SHEET_WRITE_OUTCOME_UNKNOWN','Google đã nhận batch nhưng không thể đọc lại marker. Không thử lại tự động; cần đối chiếu.',503);
        }
        if(!allMarkersPresent(keys,confirmed)){
          await journal.setMany(keys.map(key=>({key:journalKeys.get(key),entry:journalRecord('uncertain',targetHash,headerResult.sheetId)})));
          throw new GoogleWorkspaceError('ORDER_SHEET_WRITE_UNCONFIRMED','Batch trả thành công nhưng thiếu marker line-item khi đọc lại. Không thử ghi lại tự động.',503);
        }
        await journal.setMany(keys.map(key=>({key:journalKeys.get(key),entry:journalRecord('confirmed',targetHash,headerResult.sheetId)})));
        return {written:appendable.length,duplicates:duplicateCount,recovered:false,recoveredKeys,mode:'google-sheets-api'};
      });
    });
    orderWriteQueue=task.then(()=>undefined,()=>undefined);
    return task;
  }

  async function appendRows(){throw new GoogleWorkspaceError('SHEET_WRITE_BLOCKED','Ghi Sheet đơn đang bị khóa an toàn: thiếu khóa line-item xác nhận trong tab đích. Không có dữ liệu nào được ghi.',409);}

  return {status,config:publicConfig,startOAuth,handleCallback,initialize,initializeOrderWriteJournal,checkConnection,readHeaders,readValues,inspectSkuMapping,inspectSkuOrderHistory,appendSkuMapping,appendRows,appendOrderRows,uploadLabel,previewLabelUpload,disconnect,mapRowByHeader,recordError};
}
