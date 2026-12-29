import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { readFile, writeFile, mkdir, access, rename, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTikTokShopAdapter } from './integrations/tiktok-shop.mjs';
import { createGoogleWorkspaceAdapter, mapRowByHeader } from './integrations/google-workspace.mjs';
import { createEtsyAdapter } from './integrations/etsy.mjs';
import { createCopywriterAdapter } from './integrations/openai-copywriter.mjs';
import { createAdsPowerProfileAdapter, ADSPOWER_DEFAULT_BASE, normalizeAdsPowerApiBase } from './integrations/adspower-profile.mjs';
import { createAdsPowerBrowserSessionAdapter } from './integrations/adspower-browser-session.mjs';
import { createPuppeteerCdpConnector } from './integrations/puppeteer-cdp-connector.mjs';
import { inspectExistingProfileHostnames } from './integrations/adspower-hostname-inspector.mjs';
import { createSequentialTaskQueue } from './integrations/sequential-task-queue.mjs';
import { createSellerCenterUiAdapter } from './integrations/seller-center-ui.mjs';
import { createSellerCenterLocalReadTest } from './integrations/seller-center-local-read-test.mjs';
import { isSellerCenterStaffStop } from './integrations/seller-center-notification-policy.mjs';
import { sellerCenterCapabilityMap } from './integrations/seller-center-capabilities.mjs';
import { createPlatformUiAdapter } from './integrations/platform-ui.mjs';
import { createJobCoordinator } from './integrations/job-coordinator.mjs';
import { parseOrderImportFile } from './integrations/import-export.mjs';
import { createSellerCenterDemo } from './integrations/seller-center-demo.mjs';
import { createMockOrderSheetAdapter } from './integrations/mock-order-sheet.mjs';
import { createOrderSyncDryRun } from './integrations/order-sync-workflow.mjs';
import { buildOrderSheetPreview } from './integrations/order-sheet-preview.mjs';
import { createDemoBrowserControlAdapter, createSellerCenterBrowserControlAdapter } from './integrations/browser-control.mjs';
import { createDemoWorkflowRunner } from './integrations/demo-workflow-runner.mjs';
import { mergeSellerCenterOrders, mergeSellerCenterConversations, applySellerCenterDemoReply } from './integrations/seller-center-sync.mjs';
import { createLabelUploadCoordinator, labelDriveIdempotencyKey } from './integrations/label-upload-recovery.mjs';
import { downloadSellerLabel } from './integrations/seller-center-label.mjs';
import { createDailyOpsRunner } from './integrations/daily-ops-runner.mjs';
import { attachOrderLabelFile } from './integrations/order-label-policy.mjs';
import { findExactOrderLinkMatches } from './integrations/sku-order-history.mjs';
import { createFileOrderWriteJournal } from './integrations/order-sheet-write-journal.mjs';
import { cleanDemoState, createSetupState } from './integrations/clean-demo-state.mjs';
import { createAppUpdater } from './integrations/app-updater.mjs';
import { adsPowerSetupInput, loadStoredAppConfig, publicSetupConfig, saveSetupConfig } from './integrations/local-app-config.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const appUpdater = createAppUpdater({ root: ROOT, owner: 'nson496', repo: 'shopflow-ops', branch: 'main' });
function loadLocalEnv() {
  try {
    for (const line of readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!match || process.env[match[1]] !== undefined) continue;
      let value = match[2];
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
      process.env[match[1]] = value;
    }
  } catch {}
}
loadLocalEnv();
await loadStoredAppConfig(ROOT, process.env);
const configBootId = randomBytes(16).toString('hex');
let setupSaving = false;
let setupRestartPending = false;
let updateApplying = false;
const DATA_DIR = path.join(ROOT, 'data');
const MEDIA_DIR = path.join(DATA_DIR, 'product-images');
const LABEL_DIR = path.join(DATA_DIR, 'manual-labels');
const PUBLIC_DIR = path.join(ROOT, 'public');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const SECRETS_FILE = path.join(DATA_DIR, 'secrets.json');
const EXPORT_DIR = path.join(ROOT, 'exports');
const GOOGLE_ORDERS_ID = process.env.GOOGLE_ORDERS_SPREADSHEET_ID || '';
const GOOGLE_IDEAS_ID = process.env.GOOGLE_IDEAS_SPREADSHEET_ID || '';
const GOOGLE_DRIVE_FOLDER_ID = process.env.GOOGLE_DRIVE_FOLDER_ID || '';
const GOOGLE_ORDER_WRITES_ENABLED = String(process.env.GOOGLE_ORDER_WRITES_ENABLED || '').trim().toLowerCase() === 'true';
const PORT = Number(process.env.PORT || 4173);
if(process.env.SHOPFLOW_DESKTOP_INSTANCE)process.env.GOOGLE_REDIRECT_URI=`http://127.0.0.1:${PORT}/api/integrations/google/callback`;
const HOST = process.env.HOST || '127.0.0.1';
const normalizedHost = HOST.trim().toLowerCase();
if (!['127.0.0.1', 'localhost', '::1'].includes(normalizedHost)) {
  throw new Error('ShopFlow Ops only supports loopback binding. Set HOST to 127.0.0.1, localhost, or ::1.');
}
const APP_MODE = String(process.env.APP_MODE || 'live').trim().toLowerCase();
if (!['live', 'demo'].includes(APP_MODE)) throw new Error('APP_MODE must be either live or demo.');
const DEMO_MODE = APP_MODE === 'demo';
const tiktokAdapter=createTikTokShopAdapter(process.env);
const googleOrderWriteJournal=createFileOrderWriteJournal({filePath:path.join(DATA_DIR,'order-sheet-write-journal.json')});
const googleAdapter=createGoogleWorkspaceAdapter(process.env,{orderWriteJournal:googleOrderWriteJournal,allowOrderWrites:GOOGLE_ORDER_WRITES_ENABLED});
const etsyAdapter=createEtsyAdapter(process.env);
const copywriterAdapter=createCopywriterAdapter(process.env);
const adspowerAdapter=createAdsPowerProfileAdapter({getConfig:()=>state?.adsPower||{mode:'manual',apiBase:process.env.ADSPOWER_LOCAL_API_BASE||ADSPOWER_DEFAULT_BASE}});
const platformUiAdapter=createPlatformUiAdapter();
const configuredSellerCenterHosts=String(process.env.SELLER_CENTER_ALLOWED_HOSTS||'').split(',').map(host=>host.trim().toLowerCase()).filter(Boolean);
const validSellerCenterHost=host=>host.length<=253&&host.split('.').length>=2&&host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
const sellerCenterHosts=[...new Set(configuredSellerCenterHosts.filter(validSellerCenterHost))];
const invalidSellerCenterHostCount=configuredSellerCenterHosts.filter(host=>!validSellerCenterHost(host)).length;
const puppeteerConnector=createPuppeteerCdpConnector({allowedHosts:sellerCenterHosts});
const browserSessions=createAdsPowerBrowserSessionAdapter({profileAdapter:adspowerAdapter,connect:puppeteerConnector.connect});
const sellerCenterPreviewQueue=createSequentialTaskQueue();
const localReadTestConfig={
  enabled:String(process.env.SELLER_CENTER_LOCAL_READ_TEST_ENABLED||'').trim().toLowerCase()==='true',
  profileId:String(process.env.SELLER_CENTER_LOCAL_READ_TEST_PROFILE_ID||'').trim(),
  shopId:String(process.env.SELLER_CENTER_LOCAL_READ_TEST_SHOP_ID||'').trim(),
  host:String(process.env.SELLER_CENTER_LOCAL_READ_TEST_HOST||'').trim().toLowerCase()
};
const localReadTestReady=localReadTestConfig.enabled&&validSellerCenterHost(localReadTestConfig.host);
const automationPreviews=new Map();
const automationConfirmationLocks=new Set();
const SELLER_CENTER_ORDER_PREVIEW_SCOPE='orders_read_preview_safe_info_dismissal';
function sellerCenterPreviewTargetAllowed(profileId,shop){
  const profile=state?.adsPower?.profiles?.find(item=>item.id===profileId);
  return Boolean(shop&&shop.state!=='removed'&&profile&&profile.shopId===shop.id&&profile.platform==='TikTok Shop'&&profile.region&&String(profile.region).toUpperCase()===String(shop.market).toUpperCase());
}
function sellerCenterPreviewReadiness(){
  const enabledFlag=String(process.env.SELLER_CENTER_PREVIEW_ENABLED||'').trim().toLowerCase()==='true';
  // All mapped shops use the installed workflow. Legacy approval metadata is
  // retained on disk for upgrades, but is no longer a per-machine setup gate.
  const requiredScope=SELLER_CENTER_ORDER_PREVIEW_SCOPE;
  const approvedScopes=[requiredScope];
  const hasAllowlist=sellerCenterHosts.length>0;
  const ready=enabledFlag&&hasAllowlist&&invalidSellerCenterHostCount===0;
  const reasons=[];
  if(!enabledFlag)reasons.push('SELLER_CENTER_PREVIEW_ENABLED chưa được bật.');
  if(!hasAllowlist)reasons.push('SELLER_CENTER_ALLOWED_HOSTS đang trống.');
  if(invalidSellerCenterHostCount)reasons.push('SELLER_CENTER_ALLOWED_HOSTS có giá trị không phải hostname hợp lệ; sửa allowlist rồi khởi động lại.');
  return {enabledFlag,policy:'always-on',targetPolicy:'mapped-profiles',approvedScopes,requiredScope,hasAllowlist,invalidHostCount:invalidSellerCenterHostCount,ready,allowedHosts:sellerCenterHosts,reasons};
}
const sellerCenterUiAdapter=createSellerCenterUiAdapter({authorizationVerified:sellerCenterPreviewReadiness().ready,allowedHosts:sellerCenterHosts});
const liveBrowserControlAdapter=createSellerCenterBrowserControlAdapter({browserSessions,sellerCenterUiAdapter,enabled:false,capabilities:{readOrders:false,readMessages:false,sendReply:false,publishListing:false,downloadLabel:false}});
const sellerCenterDemo=createSellerCenterDemo({storageFile:path.join(DATA_DIR,'seller-center-demo.json')});
const orderSheetMockAdapter=createMockOrderSheetAdapter({mapRowByHeader});
const demoBrowserControlAdapter=createDemoBrowserControlAdapter(sellerCenterDemo);
const EXPORT_HEADERS = ['Ngày','SKU','Tracking','ID Order','Link SP 1','Link SP 2','Ảnh','Size','Shape','Note','Label','Tên người nhận','SĐT người nhận','Địa chỉ nhận','Địa chỉ phụ','Thành phố','Bang','Mã bưu điện','Mã quốc gia','Email Khách hàng'];
const SHEET_HEADERS = ['Ngày','Nguồn Acc ','Tracking','ID Order','Xưởng','Tình trạng','Link SP','Type','Ảnh','Tên','Size','Dimension','Note','SL','SKU','Label','Doanh thu','Phí xưởng','Phí FF','Shipping','Scan','Lợi nhuận','Tên người nhận','SĐT người nhận','Địa chỉ nhận','Địa chỉ phụ','Thành phố','Mã vùng','Mã bưu điện','Mã quốc gia','TL thực (g)\n(Net weight)','TL tính cước (g)\n(Charge weight)','Kích thước\nD (cm)','Kích thước\nR (cm)','Kích thước\nC (cm)'];
const DEFAULT_ORDER_MAPPING = {'Ngày':'date','Nguồn Acc ':'shopName','Tracking':'tracking','ID Order':'orderId','Link SP':'productUrl','Type':'type','Ảnh':'image','Tên':'product','Size':'variant','Note':'note','SL':'quantity','SKU':'sku','Label':'labelUrl','Doanh thu':'revenue','Tên người nhận':'recipientName','SĐT người nhận':'recipientPhone','Địa chỉ nhận':'recipientAddress','Địa chỉ phụ':'recipientAddress2','Thành phố':'city','Mã vùng':'state','Mã bưu điện':'postalCode','Mã quốc gia':'country'};

const id = (prefix) => `${prefix}-${randomBytes(4).toString('hex')}`;
const now = () => new Date().toISOString();
const orderSyncDryRun=createOrderSyncDryRun({orderSource:sellerCenterDemo,sheetAdapter:orderSheetMockAdapter,now});

function makeSeed() {
  const shops = [
    { id:'shop-us', name:'Sample Shop', handle:'@sample-shop.us', market:'US', currency:'USD', state:'demo', stateLabel:'Demo · chưa kết nối', scopes:[], lastSync:'Chưa đồng bộ', issue:'Chờ quyền OAuth từ Partner Center', color:'violet' },
    { id:'shop-uk', name:'Nail Atelier', handle:'@nailatelier.uk', market:'UK', currency:'GBP', state:'attention', stateLabel:'Cần kết nối lại', scopes:['seller.order.read'], lastSync:'Hôm qua, 16:42', issue:'Thiếu quyền customer_service', color:'amber' },
    { id:'shop-th', name:'LunaCraft TH', handle:'@lunacraft.th', market:'TH', currency:'THB', state:'demo', stateLabel:'Demo · chưa kết nối', scopes:[], lastSync:'Chưa đồng bộ', issue:'Chưa cấu hình shop', color:'teal' }
  ];
  const orders = [
    { id:'ord-18372', orderId:'900000000000000752', shopId:'shop-us', shopName:'Sample Shop', placedAt:'2026-12-05T08:22:00+07:00', status:'new', statusLabel:'Đơn mới', owner:'Linh Nguyễn', packageId:null, tracking:'', items:[{lineId:'line-18372-1',sku:'NA-OVAL-04',product:'Bộ móng Oval hồng sữa',variant:'M · 24 móng',quantity:1,unitPrice:'18.90 USD',productUrl:'',image:'NA'}], recipient:{name:'',phone:'',address:'',city:'',state:'',postalCode:'',country:'',email:'',masked:true}, note:'Khách yêu cầu đóng gói quà.' },
    { id:'ord-18371', orderId:'900000000000000701', shopId:'shop-uk', shopName:'Nail Atelier', placedAt:'2026-12-05T07:54:00+07:00', status:'processing', statusLabel:'Đang xử lý', owner:'Minh Trần', packageId:'pkg-4003', tracking:'GB-TRACK-2048', items:[{lineId:'line-18371-1',sku:'NA-CHROME-02',product:'Bộ móng Chrome ánh bạc',variant:'S · 24 móng',quantity:1,unitPrice:'16.50 GBP',productUrl:'',image:'CH'}], recipient:{name:'',phone:'',address:'',city:'',state:'',postalCode:'',country:'',email:'',masked:true}, note:'' },
    { id:'ord-18370', orderId:'900000000000000698', shopId:'shop-uk', shopName:'Nail Atelier', placedAt:'2026-12-05T07:48:00+07:00', status:'needs_info', statusLabel:'Thiếu thông tin', owner:'Chưa phân công', packageId:'pkg-4003', tracking:'GB-TRACK-2048', items:[{lineId:'line-18370-1',sku:'NA-ALMOND-07',product:'Bộ móng Almond hoa nhỏ',variant:'L · 24 móng',quantity:2,unitPrice:'19.00 GBP',productUrl:'',image:'AL'},{lineId:'line-18370-2',sku:'SKU-MOI-CHO',product:'Charm hoa resin mini',variant:'Bạc',quantity:1,unitPrice:'3.50 GBP',productUrl:'',image:'CH'}], recipient:{name:'',phone:'',address:'',city:'',state:'',postalCode:'',country:'',email:'',masked:true}, note:'SKU-MOI-CHO chưa có trong danh mục. Thông tin người mua bị TikTok che.' },
    { id:'ord-18369', orderId:'900000000000000630', shopId:'shop-us', shopName:'Sample Shop', placedAt:'2026-12-04T20:36:00+07:00', status:'processing', statusLabel:'Đang xử lý', owner:'Linh Nguyễn', packageId:null, tracking:'', items:[{lineId:'line-18369-1',sku:'NA-FRENCH-01',product:'French tip tối giản',variant:'M · 24 móng',quantity:1,unitPrice:'15.00 USD',productUrl:'',image:'FR'}], recipient:{name:'',phone:'',address:'',city:'',state:'',postalCode:'',country:'',email:'',masked:true}, note:'' },
    { id:'ord-18368', orderId:'900000000000000411', shopId:'shop-th', shopName:'LunaCraft TH', placedAt:'2026-12-04T19:14:00+07:00', status:'new', statusLabel:'Đơn mới', owner:'An Phạm', packageId:null, tracking:'', items:[{lineId:'line-18368-1',sku:'NA-PEARL-03',product:'Bộ móng ngọc trai',variant:'S · 24 móng',quantity:1,unitPrice:'590 THB',productUrl:'',image:'PE'}], recipient:{name:'',phone:'',address:'',city:'',state:'',postalCode:'',country:'',email:'',masked:true}, note:'' },
    { id:'ord-18367', orderId:'900000000000000392', shopId:'shop-us', shopName:'Sample Shop', placedAt:'2026-12-04T16:02:00+07:00', status:'shipped', statusLabel:'Đã gửi hàng', owner:'Linh Nguyễn', packageId:'pkg-4001', tracking:'US-TRACK-1710', items:[{lineId:'line-18367-1',sku:'NA-COFFIN-11',product:'Coffin màu rượu vang',variant:'L · 24 móng',quantity:1,unitPrice:'21.00 USD',productUrl:'',image:'CO'}], recipient:{name:'',phone:'',address:'',city:'',state:'',postalCode:'',country:'',email:'',masked:true}, note:'' },
    { id:'ord-18366', orderId:'900000000000000200', shopId:'shop-us', shopName:'Sample Shop', placedAt:'2026-12-04T10:42:00+07:00', status:'new', statusLabel:'Đơn mới', owner:'Minh Trần', packageId:null, tracking:'', items:[{lineId:'line-18366-1',sku:'NA-GLAZE-06',product:'Gel glaze trong veo',variant:'M · 24 móng',quantity:1,unitPrice:'17.50 USD',productUrl:'',image:'GL'}], recipient:{name:'',phone:'',address:'',city:'',state:'',postalCode:'',country:'',email:'',masked:true}, note:'' }
  ];
  const messages = [
    { id:'msg-1', shopId:'shop-us', shopName:'Sample Shop', buyer:'Khách hàng #408', initials:'KH', lastMessage:'Hi, does this set include the glue tabs?', time:'10:34', createdAt:'2026-12-05T10:34:00+07:00', unread:true, needsReply:true, owner:'Linh Nguyễn', orderId:'900000000000000752', messages:[{from:'buyer',text:'Hi, does this set include the glue tabs?',time:'10:34'}] },
    { id:'msg-2', shopId:'shop-uk', shopName:'Nail Atelier', buyer:'Khách hàng #217', initials:'KH', lastMessage:'My tracking has not updated yet.', time:'09:51', createdAt:'2026-12-05T09:51:00+07:00', unread:true, needsReply:true, owner:'Minh Trần', orderId:'900000000000000701', messages:[{from:'buyer',text:'My tracking has not updated yet.',time:'09:51'}] },
    { id:'msg-3', shopId:'shop-th', shopName:'LunaCraft TH', buyer:'Khách hàng #063', initials:'KH', lastMessage:'ขอเปลี่ยนเป็นไซส์ S ได้ไหมคะ', time:'09:08', createdAt:'2026-12-05T09:08:00+07:00', unread:false, needsReply:false, owner:'An Phạm', orderId:'900000000000000200', messages:[{from:'buyer',text:'ขอเปลี่ยนเป็นไซส์ S ได้ไหมคะ',time:'09:08'},{from:'staff',text:'ขอตรวจสอบกับทีมงานก่อนนะคะ',time:'09:15',author:'An Phạm'}] },
    { id:'msg-4', shopId:'shop-us', shopName:'Sample Shop', buyer:'Khách hàng #552', initials:'KH', lastMessage:'Can you ship before Friday?', time:'Hôm qua', createdAt:'2026-12-04T16:22:00+07:00', unread:false, needsReply:true, owner:'Chưa phân công', orderId:'900000000000000630', messages:[{from:'buyer',text:'Can you ship before Friday?',time:'Hôm qua'}] }
  ];
  const products = [
    { id:'prd-1', name:'Móng gel ombre thạch', source:'Nguồn do nhân viên nhập', sourceUrl:'https://example.com/idea/ombre', market:'US', cost:'3.40 USD', targetPrice:'18.90 USD', fit:'Đúng nhóm nail press-on; biên mục tiêu 68%', rights:'Cần xác nhận quyền dùng ảnh/mô tả', status:'review', owner:'Linh Nguyễn', createdAt:'2026-12-05T09:42:00+07:00', shopIds:['shop-us'], image:'OM', updated:'09:42', skus:[{sku:'OM-XS',variant:'XS',price:'18.90'},{sku:'OM-S',variant:'S',price:'18.90'}] },
    { id:'prd-2', name:'Charm hoa nổi 3D', source:'Nguồn do nhân viên nhập', sourceUrl:'https://example.com/idea/floral', market:'UK', cost:'2.10 GBP', targetPrice:'12.50 GBP', fit:'Giá vào nằm trong khoảng đã chọn', rights:'Chưa kiểm tra giấy phép nội dung', status:'review', owner:'Minh Trần', createdAt:'2026-12-05T08:56:00+07:00', shopIds:['shop-uk'], image:'FL', updated:'08:56', skus:[{sku:'FL-01',variant:'Hoa trắng',price:'12.50'}] },
    { id:'prd-3', name:'Bộ móng French đầu vuông', source:'Nhập thủ công · minh chứng nội bộ', sourceUrl:'https://example.com/catalog/french-square', market:'US', cost:'4.00 USD', targetPrice:'17.00 USD', fit:'Đã duyệt tiêu chí giá và vận chuyển', rights:'Ảnh do shop sở hữu', status:'approved', owner:'An Phạm', createdAt:'2026-12-04T18:00:00+07:00', shopIds:['shop-us','shop-th'], image:'FR', updated:'Hôm qua', skus:[{sku:'FR-S',variant:'S',price:'17.00'},{sku:'FR-M',variant:'M',price:'17.00'}] },
    { id:'prd-4', name:'Bộ móng chrome bạc', source:'Nguồn do nhân viên nhập', sourceUrl:'https://example.com/idea/chrome', market:'TH', cost:'95 THB', targetPrice:'420 THB', fit:'Thiếu báo giá vận chuyển', rights:'Chưa có xác nhận quyền nội dung', status:'rejected', owner:'An Phạm', createdAt:'2026-12-04T18:00:00+07:00', shopIds:['shop-th'], image:'CH', updated:'Hôm qua', skus:[] }
  ];
  return {
    schemaVersion:1,
    shops, orders, messages, products,
    settings:{
      sheetUrl:GOOGLE_ORDERS_ID?`https://docs.google.com/spreadsheets/d/${GOOGLE_ORDERS_ID}/edit`:'',
      sheetTab:process.env.GOOGLE_ORDERS_TAB||'#Order_T12',
      driveFolderUrl:GOOGLE_DRIVE_FOLDER_ID?`https://drive.google.com/drive/folders/${GOOGLE_DRIVE_FOLDER_ID}`:'',
      skuTab:process.env.GOOGLE_SKU_TAB||'SKU',
      ideaTab:process.env.GOOGLE_IDEA_TAB||'IDEA NAIL',
      ideaCriteriaTab:process.env.GOOGLE_IDEA_CRITERIA_TAB||'Tiêu chí',
      sheetMode:'demo',
      headers:SHEET_HEADERS,
      headersReference:null,
      mapping:{
        'Ngày':'date','SKU':'sku','Tracking':'tracking','ID Order':'orderId','Link SP':'productUrl','Ảnh':'image','Size':'variant','Note':'note','Label':'labelUrl','Tên người nhận':'recipientName','SĐT người nhận':'recipientPhone','Địa chỉ nhận':'recipientAddress','Địa chỉ phụ':'recipientAddress2','Thành phố':'city','Mã vùng':'state','Mã bưu điện':'postalCode','Mã quốc gia':'country'
      },
      skuLimit:100,
      labelPolicy:'confirm'
    },
    exports:[],
    webhookEvents:[],
    adsPower:{mode:'manual',apiBase:process.env.ADSPOWER_LOCAL_API_BASE||ADSPOWER_DEFAULT_BASE,profiles:[],jobs:[],platformLiveEnabled:false},
    orderImports:[],
    labelFiles:[],
    audit:[{id:id('audit'),at:now(),actor:'Admin demo',action:'Khởi tạo workspace',detail:'Chế độ dữ liệu demo · chưa kết nối TikTok Shop API'}],
    searchRequests:[]
  };
}

let state;
let writeChain = Promise.resolve();
const oauthStates = new Map();
const importPreviews = new Map();
const manualBuyerData = new Map();
const manualLabelData = new Map();
const adspowerProfileCache = new Map();
const driveUploadPreviews = new Map();
function purgeExpiredEphemeralData(){
  const current=Date.now();
  for(const [key,value] of importPreviews)if(current-value.createdAt>30*60_000)importPreviews.delete(key);
  for(const [key,value] of manualBuyerData)if(value.expiresAt<=current)manualBuyerData.delete(key);
  for(const [key,value] of manualLabelData)if(value.expiresAt<=current)manualLabelData.delete(key);
}
const ephemeralPurgeTimer=setInterval(purgeExpiredEphemeralData,60_000);ephemeralPurgeTimer.unref();
const IMPORT_FIELDS = ['orderId','lineItemId','tracking','product','sku','variant','quantity','unitPrice','placedAt','productUrl','note','recipientName','recipientPhone','recipientAddress','recipientAddress2','city','state','postalCode','country','email'];
const IMPORT_FIELD_LABELS = {orderId:'ID Order',lineItemId:'Line-item ID',tracking:'Tracking',product:'Tên sản phẩm',sku:'SKU nguồn',variant:'Size/biến thể',quantity:'Số lượng',unitPrice:'Đơn giá',placedAt:'Ngày đặt',productUrl:'Link sản phẩm',note:'Ghi chú',recipientName:'Tên người nhận',recipientPhone:'SĐT người nhận',recipientAddress:'Địa chỉ nhận',recipientAddress2:'Địa chỉ phụ',city:'Thành phố',state:'Bang/Mã vùng',postalCode:'Mã bưu điện',country:'Mã quốc gia',email:'Email người nhận'};
const SUPPORTED_PROFILE_PLATFORMS = new Set(['TikTok Shop','Etsy','Pinterest','Khác']);

function importValue(row, mapping, field) {
  const header = mapping?.[field];
  if (!header) return '';
  const index = mapping.headers.indexOf(header);
  return index < 0 ? '' : String(row[index] ?? '').trim();
}
function parseStrictImportDate(value, allowLocalTimestamp = false) {
  const text = String(value ?? '').trim();
  if (!text) return { value: '' };
  const dateMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timeMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})?$/i);
  const match = dateMatch || timeMatch;
  if (!match) return { error: true };
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return { error: true };
  if (timeMatch) {
    const hour = Number(match[4]), minute = Number(match[5]), second = Number(match[6]);
    if (hour > 23 || minute > 59 || second > 59) return { error: true };
    const zone = match[8] || '';
    if (!zone && !allowLocalTimestamp) return { error: true };
    if (zone && zone.toUpperCase() !== 'Z') {
      const offsetHour = Number(zone.slice(1, 3)), offsetMinute = Number(zone.slice(4, 6));
      if (offsetHour > 14 || offsetMinute > 59 || (offsetHour === 14 && offsetMinute !== 0)) return { error: true };
    }
  }
  return { value: text };
}
function normalizeImportMapping(headers, mapping) {
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error('Chọn mapping theo header thực tế trước khi xem trước import.');
  const cleaned = {};
  for (const field of IMPORT_FIELDS) {
    const header = String(mapping[field] || '').trim();
    if (header && !headers.includes(header)) throw new Error(`Header mapping cho ${IMPORT_FIELD_LABELS[field]} không có trong file.`);
    if (header) cleaned[field] = header;
  }
  if (!cleaned.orderId) throw new Error('Map cột ID Order trước khi import.');
  cleaned.headers = headers;
  if (!cleaned.lineItemId) {
    const hasProductKey = Boolean(cleaned.sku || cleaned.product);
    const hasVariantKey = Boolean(cleaned.variant || cleaned.quantity);
    if (!hasProductKey || !hasVariantKey || mapping.confirmFallbackKey !== true) {
      throw new Error('File không có Line-item ID. Chọn SKU/tên sản phẩm và biến thể/số lượng, rồi xác nhận dùng khóa thay thế trước khi ghi.');
    }
  }
  return cleaned;
}
function normalizedSourceKey(shopId, values, mapping) {
  const fields = mapping.lineItemId
    ? [shopId, values.orderId, values.lineItemId]
    : [shopId, values.orderId, values.sku || values.product, values.variant, values.quantity];
  return createHash('sha256').update(fields.map(value => String(value || '').normalize('NFKC').trim().toLowerCase()).join('\u001f')).digest('hex');
}
function safeImportPreview(prepared) {
  return prepared.slice(0, 12).map(item => ({
    orderId: item.orderId,
    lineItemId: item.lineItemId,
    tracking: item.tracking,
    product: item.product,
    sku: item.sku,
    quantity: item.quantity,
    duplicate: item.duplicate
  }));
}
function sanitizeFilePart(value, max = 80) {
  return String(value || '').normalize('NFKC').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max);
}
function csvCell(value) {
  let text=String(value??'');
  const inspected=text.replace(/^[\s\u0000-\u001f\u007f\uFEFF]+/u,'');
  const numeric=/^[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:[eE][+-]?\d+)?$/.test(inspected);
  if(!numeric&&/^[=+\-@]/.test(inspected))text=`'${text}`;
  return `"${text.replaceAll('"','""')}"`;
}

async function initialize() {
  await mkdir(DATA_DIR,{recursive:true}); await mkdir(EXPORT_DIR,{recursive:true}); await mkdir(MEDIA_DIR,{recursive:true}); await mkdir(LABEL_DIR,{recursive:true});
  try { state=JSON.parse(await readFile(STATE_FILE,'utf8')); }
  catch(error) {
    if (error?.code !== 'ENOENT') throw new Error('Could not read data/state.json. The existing file was preserved; fix or restore it before starting ShopFlow.');
    const seed=makeSeed();
    state=DEMO_MODE?seed:createSetupState(seed);
    await persist();
  }
  state.schemaVersion=4;state.shops??=[];state.orders??=[];state.messages??=[];state.products??=[];state.productExports??=[];state.searchRequests??=[];state.settings??={};state.settings.skuTab??=process.env.GOOGLE_SKU_TAB||'SKU';state.settings.ideaTab??=process.env.GOOGLE_IDEA_TAB||'IDEA NAIL';state.settings.ideaCriteriaTab??=process.env.GOOGLE_IDEA_CRITERIA_TAB||'Tiêu chí';
  if(state.settings.googleResourceOverrides!=='ui'){
    const priorUrl=state.settings.sheetUrl||'';
    if(!priorUrl&&GOOGLE_ORDERS_ID)state.settings.sheetUrl=`https://docs.google.com/spreadsheets/d/${GOOGLE_ORDERS_ID}/edit`;
    if(!state.settings.sheetTab||state.settings.sheetTab==='#Order_T12')state.settings.sheetTab=process.env.GOOGLE_ORDERS_TAB||'#Order_T12';
    if(!state.settings.skuTab||state.settings.skuTab==='SKU')state.settings.skuTab=process.env.GOOGLE_SKU_TAB||'SKU';
    if(!state.settings.ideaTab||state.settings.ideaTab==='IDEA NAIL')state.settings.ideaTab=process.env.GOOGLE_IDEA_TAB||'IDEA NAIL';
    state.settings.ideaCriteriaTab=process.env.GOOGLE_IDEA_CRITERIA_TAB||state.settings.ideaCriteriaTab||'Tiêu chí';
    const priorDrive=state.settings.driveFolderUrl||'';if(!priorDrive&&GOOGLE_DRIVE_FOLDER_ID)state.settings.driveFolderUrl=`https://drive.google.com/drive/folders/${GOOGLE_DRIVE_FOLDER_ID}`;
    if(priorUrl&&priorUrl!==state.settings.sheetUrl){state.settings.headers=[];state.settings.mapping={};state.settings.headersReference=null;state.settings.headerInfo=null;}
  }
  state.webhookEvents??=[];state.exports??=[];state.audit??=[];state.searchRequests??=[];state.orderImports??=[];state.labelFiles??=[];
  state.demoRuns??=[];state.sheetSyncKeys??=[];state.demoActionRequests??=[];state.skuActions??=[];
  if(!DEMO_MODE){state=cleanDemoState(state).state;await rm(path.join(DATA_DIR,'seller-center-demo.json'),{force:true});}
  state.dailyOps??={schedule:{enabled:false,time:'09:00',timezone:'Asia/Ho_Chi_Minh',lastStartedDate:''},latestRun:null,runs:[],notifications:[]};
  state.dailyOps.selectedProfileIds=Array.isArray(state.dailyOps.selectedProfileIds)?[...new Set(state.dailyOps.selectedProfileIds.filter(item=>typeof item==='string'))]:[];
  state.dailyOps.schedule??={enabled:false,time:'09:00',timezone:'Asia/Ho_Chi_Minh',lastStartedDate:''};
  state.dailyOps.schedule.timezone='Asia/Ho_Chi_Minh';
  if(state.dailyOps.latestRun&&state.dailyOps.reviewAcknowledgedRunId===state.dailyOps.latestRun.id&&!state.dailyOps.latestRun.reviewAcknowledgedAt)state.dailyOps.latestRun.reviewAcknowledgedAt=now();
  state.dailyOps.schedule.time=/^([01]\d|2[0-3]):[0-5]\d$/.test(String(state.dailyOps.schedule.time||''))?String(state.dailyOps.schedule.time):'09:00';
  state.dailyOps.runs=Array.isArray(state.dailyOps.runs)?state.dailyOps.runs:[];
  state.dailyOps.notifications=Array.isArray(state.dailyOps.notifications)?state.dailyOps.notifications:[];
  if(state.dailyOps.latestRun?.status==='running'){
    const run=state.dailyOps.latestRun;run.status='needs_review';run.stage='Dừng sau khi app khởi động lại';run.finishedAt=now();
    const notice={id:`${run.id}:restart-uncertain`,code:'DAILY_OPS_RESTART_UNCERTAIN',orderId:'',message:'App khởi động lại giữa lượt. Kết quả cuối chưa xác định; kiểm tra Sheet/Drive trước khi chạy lượt mới.',at:now(),runId:run.id};
    state.dailyOps.notifications.unshift(notice);state.dailyOps.runs.unshift(structuredClone(run));
  }
  if(DEMO_MODE){
  for(const run of state.demoRuns)if(['queued','running','paused','waiting_staff','stopping','closing'].includes(run.status)){run.status='error';run.error='App đã khởi động lại trước khi workflow được xác nhận hoàn tất. Kiểm tra trạng thái profile hoặc simulator trước khi chạy lại.';run.message='Cần kiểm tra sau khi app khởi động lại.';run.finishedAt=now();}
  await sellerCenterDemo.initialize();
  const demoSnapshot=await sellerCenterDemo.snapshot();
  for(const action of state.demoActionRequests){
    if(action.type!=='reply'||!['queued','running','uncertain','needs_review'].includes(action.status))continue;
    const conversation=demoSnapshot.conversations.find(item=>item.id===action.conversationId);
    const sent=conversation?.messages?.find(message=>message.requestId===action.requestId);
    if(sent){try{applySellerCenterDemoReply(state.messages,conversation);action.status='confirmed';action.completedAt=now();action.recoveredAtStartup=true;}catch{action.status='needs_review';}}
    else {action.status='needs_review';action.recoveredAtStartup=true;}
  }
  for(const action of state.demoActionRequests){
    if(action.type==='package-confirm'){
      const suggestion=demoSnapshot.packageSuggestions.find(item=>item.id===action.key?.slice('package:'.length));
      if(suggestion?.status==='confirmed'){action.status='confirmed';action.completedAt||=suggestion.confirmedAt||now();}
      else if(['queued','running'].includes(action.status)){action.status='needs_review';action.recoveredAtStartup=true;}
    }
    if(action.type==='label-create'){
      const parts=String(action.key||'').split(':');const shopId=action.shopId||parts[1]||'';const orderKey=action.packageId||action.orderId||parts.slice(2).join(':');
      const label=(demoSnapshot.labels||[]).find(item=>item.shopId===shopId&&(item.packageId===orderKey||item.orderIds.includes(orderKey)));
      if(label){action.status='confirmed';action.labelId=label.id;action.completedAt||=label.createdAt;}
      else if(['queued','running'].includes(action.status)){action.status='needs_review';action.recoveredAtStartup=true;}
    }
    if(action.type==='listing-publish'){
      const product=state.products.find(item=>item.id===action.productId);product&&(product.listingByShop??={});
      const completed=[];
      for(const shopId of action.shopIds||[]){
        const listing=(demoSnapshot.listings||[]).find(item=>item.productId===action.productId&&item.shopId===shopId);
        if(!listing)continue;completed.push(shopId);
        if(product)product.listingByShop[shopId]={...(product.listingByShop[shopId]||{}),status:listing.status,listingId:listing.listingId,url:listing.url,publishedAt:listing.confirmedAt,title:listing.title,price:listing.price,skuLimit:listing.skuLimit};
      }
      action.completedShopIds=[...new Set([...(action.completedShopIds||[]),...completed])];
      if((action.shopIds||[]).length&&action.shopIds.every(shopId=>action.completedShopIds.includes(shopId))){action.status='confirmed';action.completedAt||=now();if(product)product.listingStatus='published_demo';}
      else if(['queued','running'].includes(action.status)){action.status='needs_review';action.recoveredAtStartup=true;}
    }
  }
  for(const demoLabel of demoSnapshot.labels||[]){
    const stored=await sellerCenterDemo.getLabel(demoLabel.id);
    if(stored){manualLabelData.set(stored.id,{bytes:stored.bytes,mimeType:stored.mimeType,expiresAt:Date.now()+24*60*60_000});
      let label=state.labelFiles.find(item=>item.id===stored.id);
      if(!label){label={id:stored.id,orderKey:'',orderKeys:stored.orderIds.map(orderId=>state.orders.find(order=>order.shopId===stored.shopId&&order.orderId===orderId)?.id).filter(Boolean),shopId:stored.shopId,orderId:stored.packageId||stored.orderIds[0],orderIds:stored.orderIds,packageId:stored.packageId,tracking:stored.tracking,filename:stored.filename,at:stored.createdAt,source:'seller-center-demo',driveStatus:stored.driveStatus,driveUrl:stored.driveFile?.url||'',driveFileId:stored.driveFile?.id||'',driveUploadKey:labelDriveIdempotencyKey(stored.id)};state.labelFiles.unshift(label);}
      if(stored.driveFile?.id&&!label.driveFileId){label.driveFileId=stored.driveFile.id;label.driveUrl=stored.driveFile.url||`https://drive.google.com/file/d/${stored.driveFile.id}/view`;label.driveStatus='uploaded';label.driveUploadKey||=labelDriveIdempotencyKey(label.id);label.driveUpload={...(label.driveUpload||{}),state:'uploaded',fileId:label.driveFileId,url:label.driveUrl,idempotencyKey:label.driveUploadKey};}
      for(const order of state.orders.filter(item=>item.shopId===stored.shopId&&stored.orderIds.includes(item.orderId))){order.labelId=stored.id;order.labelDownloadUrl=`/api/labels/${stored.id}`;if(stored.driveFile?.url)order.labelUrl=stored.driveFile.url;else order.labelUrl=`/api/labels/${stored.id}`;}
    }
  }
  }
  for(const order of state.orders)if(order.manualImport){order.recipient={masked:true};order.note='';order.labelUrl='';for(const item of order.items||[])item.labelUrl='';}
  for(const record of state.orderImports)delete record.filename;
  state.adsPower??={mode:'manual',apiBase:process.env.ADSPOWER_LOCAL_API_BASE||ADSPOWER_DEFAULT_BASE,profiles:[],jobs:[],platformLiveEnabled:false};
  state.adsPower.mode=!DEMO_MODE||state.adsPower.mode==='adspower_api'?'adspower_api':'manual';
  state.adsPower.apiBase=String(state.adsPower.apiBase||process.env.ADSPOWER_LOCAL_API_BASE||ADSPOWER_DEFAULT_BASE);
  state.adsPower.profiles??=[];state.adsPower.jobs??=[];state.adsPower.platformLiveEnabled=false;
  // After a restart, ownership is unknown. Never close a browser based on stale ownership state.
  for(const job of state.adsPower.jobs)job.profileOpenedByJob=false;
  for(const product of state.products){product.etsyTitle??='';product.internalName??=product.name||'';product.titleTikTok??='';product.titleTikTokByMarket??={};product.tags??=[];product.verifiedFacts??=[];product.imageUrl??='';product.images??=null;product.rightsConfirmed??=false;product.sourceSignals??=[];product.signalState??='unknown';product.imageUrls??=[];product.inCarts??=null;product.createdAtSource??='';product.sold24h??=null;product.totalSold??=null;product.view24h??=null;product.revenue??=null;product.revenueCurrency??='';product.searchCriteria??=null;product.criteriaEvaluation??=null;product.sourceType??=(String(product.sourceUrl||'').includes('etsy.com')?'etsy':'manual');product.owner??='Chưa phân công';product.createdAt??=now();}
  for(const order of state.orders)order.priority??=(order.status==='needs_info'?'urgent':order.status==='new'?'high':'normal');
  await persist();
}
function persist() {
  const snapshot=JSON.stringify(state,null,2);
  writeChain=writeChain.catch(()=>{}).then(async()=>{
    const temporary=`${STATE_FILE}.${randomBytes(8).toString('hex')}.tmp`;
    try{await writeFile(temporary,snapshot,{encoding:'utf8',mode:0o600});await rename(temporary,STATE_FILE);}
    catch(error){await rm(temporary,{force:true}).catch(()=>{});throw error;}
  });
  return writeChain;
}
const labelUploadCoordinator=createLabelUploadCoordinator({
  uploadLabel:args=>googleAdapter.uploadLabel(args),
  persist,
  clock:now,
  applyInternal:async({label,uploaded})=>{
    const orderIds=new Set((label.orderKeys||[label.orderKey]).filter(Boolean));
    for(const order of state.orders.filter(item=>orderIds.has(item.id))){order.labelUrl=uploaded.url;order.labelDriveUrl=uploaded.url;order.labelDriveFileId=uploaded.id;delete order.dailyLabelPending;}
    if(label.source==='seller-center-demo')await sellerCenterDemo.markLabelUploaded(label.id,uploaded);
    audit('Upload Label lên Google Drive',`${label.filename} · ${uploaded.id}`);
  }
});
const jobCoordinator=createJobCoordinator({getState:()=>state,persist,profileAdapter:adspowerAdapter});
const configuredDemoDelay=process.env.DEMO_STEP_DELAY_MS===undefined||process.env.DEMO_STEP_DELAY_MS===''?180:Number(process.env.DEMO_STEP_DELAY_MS);
const demoWorkflowRunner=createDemoWorkflowRunner({browser:demoBrowserControlAdapter,getRuns:()=>state?.demoRuns||[],persist,stepDelayMs:Number.isFinite(configuredDemoDelay)?Math.max(0,Math.min(2000,configuredDemoDelay)):180});
function trimAuditLog(){const pending=state.audit.filter(entry=>entry.workflow==='seller_center_read_preview'&&entry.status==='waiting_staff'&&!entry.resolvedAt);const pendingIds=new Set(pending.map(entry=>entry.id));const recent=state.audit.filter(entry=>!pendingIds.has(entry.id));state.audit=[...pending,...recent.slice(0,Math.max(0,80-pending.length))];}
function audit(action,detail) { state.audit.unshift({id:id('audit'),at:now(),actor:'Admin demo',action,detail}); trimAuditLog(); }
function auditSellerCenterNoticeEvents({jobId,profileId,shopId,events=[]}){
  events.forEach((event,index)=>state.audit.unshift({id:id('audit'),at:now(),actor:'ShopFlow',action:'Seller Center · thông báo thông tin',detail:`${jobId} · ${profileId} · ${shopId} · ${event.category} · ${event.action}`,workflow:'seller_center_read_preview',profileId,shopId,jobId,status:'completed',category:event.category,notificationAction:event.action,idempotencyKey:`${jobId}:${index+1}`}));
  trimAuditLog();
}
function auditSellerCenterWaitingStaff({jobId,profileId,shopId,code}){
  state.audit.unshift({id:id('audit'),at:now(),actor:'ShopFlow',action:'Seller Center · chờ nhân viên',detail:`${jobId} · ${profileId} · ${shopId} · ${code}`,workflow:'seller_center_read_preview',profileId,shopId,jobId,status:'waiting_staff',code,category:'staff_review_required',notificationAction:'waiting_staff',idempotencyKey:jobId});
  trimAuditLog();
}
function sellerCenterPendingReview(profileId){return state.audit.find(entry=>entry.workflow==='seller_center_read_preview'&&entry.status==='waiting_staff'&&!entry.resolvedAt&&entry.profileId===profileId)||null;}
function resolveSellerCenterPendingReviews(profileId,shopId,jobId){for(const entry of state.audit){if(entry.workflow==='seller_center_read_preview'&&entry.status==='waiting_staff'&&!entry.resolvedAt&&entry.profileId===profileId&&entry.shopId===shopId){entry.resolvedAt=now();entry.status='completed';entry.resolutionJobId=jobId;}}trimAuditLog();}
function send(res,status,body,headers={}) { const data=Buffer.from(JSON.stringify(body)); res.writeHead(status,{'content-type':'application/json; charset=utf-8','content-length':data.length,'cache-control':'no-store',...headers});res.end(data); }
function sendText(res,status,text,headers={}) { const data=Buffer.from(text);res.writeHead(status,{'content-type':'text/plain; charset=utf-8','content-length':data.length,...headers});res.end(data); }
async function bodyJson(req,max=2_000_000) { const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>max)throw new Error('Nội dung gửi lên quá lớn.');chunks.push(chunk);}const text=Buffer.concat(chunks).toString('utf8');return text?JSON.parse(text):{}; }
function configuredLabelFolder(){
  return String(state?.settings?.driveFolderUrl||'').match(/\/folders\/([A-Za-z0-9_-]+)/)?.[1]||googleAdapter.config().driveFolderId;
}
function validRpaMapping(profile,shop){
  return Boolean(profile&&shop&&profile.shopId===shop.id&&profile.platform==='TikTok Shop'&&String(profile.region||'').trim().toUpperCase()===String(shop.market||'').trim().toUpperCase());
}
function dailyOpsReadiness(){
  const reasons=[];
  const selected=state?.dailyOps?.selectedProfileIds?.length?state.dailyOps.selectedProfileIds:[localReadTestConfig.profileId].filter(Boolean);
  const targets=selected.map(profileId=>{
    const profile=state?.adsPower?.profiles?.find(item=>item.id===profileId);
    const shop=state?.shops?.find(item=>item.id===profile?.shopId&&item.state!=='removed');
    return {profileId,shopId:shop?.id||'',profileName:profile?.name||profileId,shopName:shop?.name||'',market:shop?.market||'',valid:validRpaMapping(profile,shop),needsLogin:profile?.manualStatus==='needs_login'};
  });
  const first=targets[0]||{},profileId=first.profileId||'',shopId=first.shopId||'';
  if(DEMO_MODE)reasons.push('App đang ở chế độ demo.');
  if(!localReadTestReady)reasons.push('Tên miền Seller Center chưa hợp lệ.');
  if(!targets.length)reasons.push('Chọn ít nhất một Profile trong Automation Center.');
  if(targets.some(item=>!item.valid))reasons.push('Có Profile chưa liên kết đúng Shop và thị trường.');
  if(state?.adsPower?.mode!=='adspower_api')reasons.push('AdsPower Local API chưa bật trong ShopFlow.');
  if(targets.some(item=>item.needsLogin))reasons.push('Có Profile đang cần đăng nhập.');
  if(!GOOGLE_ORDER_WRITES_ENABLED)reasons.push('Gate ghi Google Sheet đang khóa.');
  const google=googleAdapter.status();if(!google.connected)reasons.push('Google OAuth chưa kết nối.');
  else if(!google.lastCheck?.sheets?.ok)reasons.push('Google Sheet chưa qua kiểm tra kết nối chỉ đọc.');
  if(google.connected&&!google.lastCheck?.drive?.ok)reasons.push('Google Drive chưa qua kiểm tra quyền thư mục chỉ đọc.');
  const folderId=String(state?.settings?.driveFolderUrl||'').match(/\/folders\/([A-Za-z0-9_-]+)/)?.[1]||googleAdapter.config().driveFolderId;
  if(!folderId)reasons.push('Chưa chọn thư mục Google Drive.');
  if(google.lastCheck?.drive?.ok&&(google.lastCheck.drive.folderId!==folderId||!google.lastCheck.drive.canAddChildren))
    reasons.push('Cần xác minh quyền thêm tệp vào đúng thư mục Label đã chọn.');
  const orderTab=state.settings.sheetTab||googleAdapter.config().orderTab;
  const orderSheet=spreadsheetIdFromUrl(state.settings.sheetUrl,GOOGLE_ORDERS_ID);
  if(google.lastCheck?.sheets?.ok&&!google.lastCheck.sheets.resources.some(r=>r.name==='Đơn hàng'&&r.ok&&r.tab===orderTab&&r.spreadsheetId===orderSheet))
    reasons.push('Kiểm tra lại đúng bảng và tab đơn hàng đã chọn.');
  return {ready:reasons.length===0,reasons,profileId,shopId,profileName:first.profileName||'',shopName:first.shopName||'',market:first.market||'',targets,selectedProfileIds:selected,labelBehavior:'Tự tải PDF đã in trên TikTok và đối chiếu mã USPS trước khi lưu Drive.'};
}
function integrations() { const google=googleAdapter.status();const connector=puppeteerConnector.status();const sellerUi=sellerCenterUiAdapter.status();const preview=sellerCenterPreviewReadiness();const attached=browserSessions.activeProfileIds().length>0;return {mode:DEMO_MODE?'demo':'setup',tiktok:tiktokAdapter.status(),google,etsy:etsyAdapter.status(),adspower:adspowerAdapter.status(),platformUi:platformUiAdapter.status(),sellerCenterUi:sellerUi,sellerCenterCapabilities:sellerCenterCapabilityMap({approvedScopes:preview.approvedScopes,gateReady:preview.ready}),sellerCenterPreview:{...preview,readOnly:true,ordersSyncEnabled:false,connectedProfileCount:browserSessions.activeProfileIds().length,queue:sellerCenterPreviewQueue.status()},sellerCenterLocalReadTest:{enabled:localReadTestConfig.enabled,configured:localReadTestReady,readOnly:true,profileId:localReadTestConfig.profileId,shopId:localReadTestConfig.shopId,host:localReadTestConfig.host,googleOrderWritesEnabled:GOOGLE_ORDER_WRITES_ENABLED,googleConnected:google.connected,autoOrderSyncReady:localReadTestReady&&GOOGLE_ORDER_WRITES_ENABLED&&google.connected},dailyOps:{readiness:dailyOpsReadiness()},browserSession:{mode:'server-integrated',serverIntegrated:true,connected:attached,enabled:preview.ready,activeProfileCount:browserSessions.activeProfileIds().length,connector:connector.runtime,runtimeAvailable:connector.runtimeAvailable,connectorReady:connector.ready,allowedSellerCenterHosts:connector.allowedSellerCenterHosts,message:attached?'CDP session hiện đang được gắn; trạng thái này chỉ đúng trong lúc session còn mở.':connector.message},browserControl:{demo:DEMO_MODE?demoBrowserControlAdapter.status():{enabled:false,mode:'disabled',message:'Simulator bị tắt trong chế độ cài đặt.'},live:liveBrowserControlAdapter.status()},copywriter:copywriterAdapter.status(),sheets:{connected:google.connected&&Boolean(google.lastCheck?.sheets?.ok),mode:google.mode,lastCheck:google.lastCheck?.sheets||null},drive:{connected:google.connected&&Boolean(google.lastCheck?.drive?.ok),mode:google.mode,lastCheck:google.lastCheck?.drive||null}}; }
function spreadsheetIdFromUrl(value,fallback){const match=String(value||'').match(/\/spreadsheets\/d\/([A-Za-z0-9_-]+)/);return match?.[1]||fallback;}
function completeHeaderMapping(headers,mapping={}){const result={...mapping};for(const header of headers||[])if(result[header]===undefined&&DEFAULT_ORDER_MAPPING[header])result[header]=DEFAULT_ORDER_MAPPING[header];return result;}
function liveManualLabelData(labelId){const value=manualLabelData.get(labelId);if(value&&value.expiresAt>Date.now())return value;if(value)manualLabelData.delete(labelId);return null;}
function safeState() {
  const clientState={...state};delete clientState.skuCatalog;delete clientState.skuActions;
  const sheetConnected=googleAdapter.status().connected;
  clientState.orders=state.orders.map(order=>{
    const hasLiveLabel=!order.manualImport||Boolean(order.labelDriveUrl)||state.labelFiles.some(label=>(label.orderKey===order.id||(label.orderKeys||[]).includes(order.id))&&liveManualLabelData(label.id));
    return {...order,recipient:order.manualImport?{masked:true}:order.recipient,note:order.manualImport?'':order.note,labelUrl:hasLiveLabel?order.labelUrl:'',items:order.items.map(({sku,skuFromSheet,...item})=>({...item,...(sheetConnected&&skuFromSheet?{skuFromSheet}: {})}))};
  });
  clientState.orderImports=state.orderImports.map(({filename,...record})=>record);
  clientState.labelFiles=state.labelFiles.filter(label=>liveManualLabelData(label.id)||label.driveFileId||label.driveUploadKey).map(label=>({id:label.id,orderKey:label.orderKey,orderKeys:label.orderKeys,shopId:label.shopId,orderId:label.orderId,orderIds:label.orderIds,packageId:label.packageId,tracking:label.tracking,filename:label.filename,at:label.at,source:label.source,driveStatus:label.driveStatus,driveUrl:label.driveUrl,driveFolderId:label.driveFolderId||'',driveFileId:label.driveFileId||'',driveUploadState:label.driveUpload?.state||'',driveUploadError:label.driveUpload?.lastError||'',canDownload:Boolean(liveManualLabelData(label.id))}));
  clientState.demoRuns=state.demoRuns.slice(0,30);
  clientState.products=state.products.map(({skus,skuFromSheet,...product})=>({...product,...(sheetConnected&&skuFromSheet?{skuFromSheet}: {})}));
  const webhookEvents=state.webhookEvents.map(({payload,...event})=>event);
  return {...clientState,webhookEvents,integrations:integrations(),exportHeaders:EXPORT_HEADERS,demoMode:DEMO_MODE,serverTime:now()};
}

function xml(s) { return String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;'); }
function colName(n) { let s='';while(n){let r=(n-1)%26;s=String.fromCharCode(65+r)+s;n=Math.floor((n-1)/26);}return s; }
const crcTable=(()=>{const t=[];for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);t[n]=c>>>0;}return t;})();
function crc32(buf){let c=0xffffffff;for(const b of buf)c=crcTable[(c^b)&0xff]^(c>>>8);return (c^0xffffffff)>>>0;}
function zip(entries){const locals=[],centrals=[];let offset=0;const stampTime=0,stampDate=((2026-1980)<<9)|(12<<5)|5;for(const [name,raw] of entries){const fileName=Buffer.from(name),data=Buffer.isBuffer(raw)?raw:Buffer.from(raw,'utf8'),compressed=deflateRawSync(data),crc=crc32(data);const local=Buffer.alloc(30+fileName.length);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0,6);local.writeUInt16LE(8,8);local.writeUInt16LE(stampTime,10);local.writeUInt16LE(stampDate,12);local.writeUInt32LE(crc,14);local.writeUInt32LE(compressed.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(fileName.length,26);local.writeUInt16LE(0,28);fileName.copy(local,30);locals.push(local,compressed);const central=Buffer.alloc(46+fileName.length);central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(0,8);central.writeUInt16LE(8,10);central.writeUInt16LE(stampTime,12);central.writeUInt16LE(stampDate,14);central.writeUInt32LE(crc,16);central.writeUInt32LE(compressed.length,20);central.writeUInt32LE(data.length,24);central.writeUInt16LE(fileName.length,28);central.writeUInt16LE(0,30);central.writeUInt16LE(0,32);central.writeUInt16LE(0,34);central.writeUInt16LE(0,36);central.writeUInt32LE(0,38);central.writeUInt32LE(offset,42);fileName.copy(central,46);centrals.push(central);offset+=local.length+compressed.length;}const centralBytes=Buffer.concat(centrals);const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(0,4);end.writeUInt16LE(0,6);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(centralBytes.length,12);end.writeUInt32LE(offset,16);end.writeUInt16LE(0,20);return Buffer.concat([...locals,centralBytes,end]);}
function sheetXml(rows,{groupStyles=false,widths=[],headerStyle=0}={}) { let xmlRows='';for(let ri=0;ri<rows.length;ri++){const row=rows[ri];const cells=row.map((v,ci)=>{const ref=`${colName(ci+1)}${ri+1}`;let style=' s="1"';if(ri===0&&headerStyle)style=` s="${Number(headerStyle)}"`;if(groupStyles&&ci===3&&v&&Number.isInteger(Number(v.style)))style=` s="${Number(v.style)}"`;return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xml(v?.value??v)}</t></is></c>`;}).join('');xmlRows+=`<row r="${ri+1}">${cells}</row>`;}const cols=widths.length?`<cols>${widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join('')}</cols>`:'';return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews>${cols}<sheetFormatPr defaultRowHeight="15.75"/><sheetData>${xmlRows}</sheetData></worksheet>`; }
function templateDate(value){const match=String(value||'').match(/^(\d{4})-(\d{2})-(\d{2})/);return match?`${match[3]}/${match[2]}/${match[1]}`:'';}
function exportWorkbook(orders){const rows=[EXPORT_HEADERS];const palette=[2,3,4,5];const packageColors=new Map();for(const order of orders){const byPackage=order.packageId?order.packageId:null;if(byPackage&&!packageColors.has(byPackage))packageColors.set(byPackage,palette[(packageColors.size)%palette.length]);for(const item of order.items){const rec=order.recipient||{};const values=[
  templateDate(order.placedAt), (googleAdapter.status().connected&&item.skuFromSheet?item.skuFromSheet:''), order.tracking||'', String(order.orderId), item.productUrl||'', '', item.image||'', item.variant||'', '', order.note||'', order.labelUrl||'', rec.masked?'':(rec.name||''), rec.masked?'':(rec.phone||''), rec.masked?'':(rec.address||''), rec.masked?'':(rec.address2||''), rec.masked?'':(rec.city||''), rec.masked?'':(rec.state||''), rec.masked?'':(rec.postalCode||''), rec.masked?'':(rec.country||''), rec.masked?'':(rec.email||'')
  ];rows.push(values.map((value,i)=>i===3&&byPackage?{value,style:packageColors.get(byPackage)}:value));}}
  const legend=[['Chú thích','Ý nghĩa'],...Array.from(packageColors.entries()).map(([pkg,style],i)=>[{value:`Kiện ghép ${i+1}`,style},`Cùng package/shipment ${pkg}; các dòng dùng chung tracking.`]),['Thông tin người mua','Ô trống khi API che hoặc không trả dữ liệu.'],['Shape','Để trống theo yêu cầu.']];
  const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="12"/><color theme="1"/><name val="Calibri"/><family val="2"/><scheme val="minor"/></font></fonts><fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD7F3E8"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFE6C7"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDCEBFF"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEDE2FF"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="0" fillId="2" borderId="0" applyNumberFormat="1" applyFill="1"/><xf numFmtId="49" fontId="0" fillId="3" borderId="0" applyNumberFormat="1" applyFill="1"/><xf numFmtId="49" fontId="0" fillId="4" borderId="0" applyNumberFormat="1" applyFill="1"/><xf numFmtId="49" fontId="0" fillId="5" borderId="0" applyNumberFormat="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const contentTypes=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  return zip([
    ['[Content_Types].xml',contentTypes],['_rels/.rels',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/><sheet name="Chú thích" sheetId="2" r:id="rId2"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml',styles],['xl/worksheets/sheet1.xml',sheetXml(rows,{groupStyles:true,widths:[11.25,15,24.5,23.5,...Array(16).fill(9)]})],
    ['xl/worksheets/sheet2.xml',sheetXml(legend,{groupStyles:true,widths:[25,80]})]
  ]);
}

const IDEA_EXPORT_HEADERS=['SKU','Link sp','Title Etsy','Acc','Tên','Title Tiktok','Done','Tag','In carts','Created','Sold 24H','Total Sold','View 24H','Revenue'];
function exportMappedSheetWorkbook(preview){
  const headers=preview.headers;const included=preview.rows.filter(row=>row.action==='append');if(!included.length)throw new Error('Không có dòng đủ khóa line-item để xuất Sheet XLSX. Các dòng trùng hoặc cần rà soát đã được loại khỏi file.');
  const rows=[headers,...included.map(row=>headers.map(header=>String(row.values[header]??'')))];
  const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const contentTypes=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  const tabName=xml(String(preview.tab||'#Order_T12').slice(0,31));
  return zip([['[Content_Types].xml',contentTypes],['_rels/.rels',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],['xl/workbook.xml',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${tabName}" sheetId="1" r:id="rId1"/></sheets></workbook>`],['xl/_rels/workbook.xml.rels',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],['xl/styles.xml',styles],['xl/worksheets/sheet1.xml',sheetXml(rows,{widths:headers.map(()=>18)})]]);
}

function exportIdeaWorkbook(products){
  const rows=[IDEA_EXPORT_HEADERS,...products.map(product=>[
    (googleAdapter.status().connected&&product.skuFromSheet?product.skuFromSheet:''),product.sourceUrl||'',product.etsyTitle||product.name||'',(product.shopIds||[]).map(shopId=>state.shops.find(shop=>shop.id===shopId)?.name||'').filter(Boolean).join(', '),product.internalName||'',product.titleTikTokByMarket?.[product.market]||product.titleTikTok||'',product.done||'',Array.isArray(product.tags)?product.tags.join(', '):'',product.inCarts??'',product.createdAtSource||'',product.sold24h??'',product.totalSold??'',product.view24h??'',product.revenue==null?'':`${product.revenue}${product.revenueCurrency?` ${product.revenueCurrency}`:''}`
  ])];
  const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD7F3E8"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="2" borderId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const contentTypes=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  return zip([
    ['[Content_Types].xml',contentTypes],['_rels/.rels',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="IDEA NAIL" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels',`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml',styles],['xl/worksheets/sheet1.xml',sheetXml(rows,{headerStyle:2,widths:[18,38,48,24,20,56,12,34,12,17,13,14,13,20]})]
  ]);
}
function normalizeKey(value){return String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase().replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');}
function sourceIdentity(listingId,urlValue){if(String(listingId||''))return `listing:${String(listingId)}`;try{const url=new URL(String(urlValue||''));return `url:${url.hostname.toLowerCase()}${url.pathname.replace(/\/+$/,'')}`;}catch{return `url:${String(urlValue||'').trim().toLowerCase()}`;}}
function pickOrders(filters={}){return state.orders.filter(o=>!filters.orderIds||filters.orderIds.includes(o.id)).filter(o=>!filters.shopId||filters.shopId==='all'||o.shopId===filters.shopId).filter(o=>!filters.owner||filters.owner==='all'||o.owner===filters.owner).filter(o=>!filters.status||filters.status==='all'||o.status===filters.status).filter(o=>!filters.priority||filters.priority==='all'||o.priority===filters.priority).filter(o=>!filters.from||o.placedAt.slice(0,10)>=filters.from).filter(o=>!filters.to||o.placedAt.slice(0,10)<=filters.to);}
function compositeDemoOrderKey(shopId,orderId){return `${shopId}\u001f${orderId}`;}
function mergeDemoOrders(shopId,remoteOrders){
  const shop=state.shops.find(item=>item.id===shopId);if(!shop)throw new Error('Shop không còn trong workspace.');
  let added=0,updated=0,ambiguous=0,conflicts=0;
  for(const source of remoteOrders){
    const key=compositeDemoOrderKey(shopId,source.orderId);
    let order=state.orders.find(item=>item.sourceSystem==='seller-center-demo'&&compositeDemoOrderKey(item.shopId,item.orderId)===key);
    const collision=state.orders.find(item=>compositeDemoOrderKey(item.shopId,item.orderId)===key&&item.sourceSystem!=='seller-center-demo');
    if(!order&&collision){conflicts++;continue;}
    const statusMap={awaiting_shipment:'new',in_transit:'shipped',delivered:'shipped',cancelled:'needs_info'};
    if(!order){
      order={id:id('ord'),orderId:String(source.orderId),shopId,shopName:shop.name,placedAt:String(source.placedAt||now()),status:statusMap[source.status]||'new',statusLabel:String(source.statusLabel||'Đơn mới'),owner:'Chưa phân công',packageId:source.packageId||null,tracking:String(source.tracking||''),trackingSource:'seller-center-demo',items:[],recipient:{masked:true,country:source.recipient?.country||''},note:'',priority:'normal',sourceSystem:'seller-center-demo',sourceMode:'local-simulator',platformOrderStatus:String(source.status||''),packageSuggestionId:source.packageSuggestionId||'',needsLineItemReview:false,lastSyncedAt:now()};
      state.orders.unshift(order);added++;
    }else{
      updated++;order.platformOrderStatus=String(source.status||order.platformOrderStatus||'');order.statusLabel=String(source.statusLabel||order.statusLabel||'');order.placedAt=order.placedAt||String(source.placedAt||'');order.packageSuggestionId=source.packageSuggestionId||order.packageSuggestionId||'';order.recipient={masked:true,country:source.recipient?.country||order.recipient?.country||''};order.lastSyncedAt=now();
      if(source.tracking&&(!order.tracking||order.trackingSource==='seller-center-demo')){order.tracking=String(source.tracking);order.trackingSource='seller-center-demo';}
      if(source.packageId&&!order.packageId)order.packageId=source.packageId;
    }
    const lineSeen=new Set(order.items.map(item=>item.lineId).filter(Boolean));
    for(let index=0;index<(source.items||[]).length;index++){
      const sourceItem=source.items[index]||{};
      const lineId=String(sourceItem.lineId||`needs-review-${createHash('sha256').update(`${shopId}\u001f${source.orderId}\u001f${index}`).digest('hex').slice(0,12)}`);
      const missingLineId=!sourceItem.lineId;
      if(missingLineId){ambiguous++;order.needsLineItemReview=true;}
      const next={lineId,sku:String(sourceItem.sku||''),product:String(sourceItem.product||''),variant:String(sourceItem.variant||''),quantity:Math.max(0,Number(sourceItem.quantity)||0),unitPrice:String(sourceItem.unitPrice||''),productUrl:String(sourceItem.productUrl||''),image:String(sourceItem.image||''),lineItemReview:missingLineId};
      const existing=order.items.find(item=>item.lineId===lineId);
      if(existing)Object.assign(existing,next);else if(!lineSeen.has(lineId)){order.items.push(next);lineSeen.add(lineId);}
    }
    order.items=order.items.map(item=>({...item}));
  }
  shop.lastSync='Vừa đồng bộ simulator';shop.state='demo';shop.stateLabel='Local simulator';shop.issue='Nguồn Seller Center giả lập';
  return {added,updated,ambiguous,conflicts};
}
function mergeDemoConversations(shopId,remoteMessages){
  const shop=state.shops.find(item=>item.id===shopId);if(!shop)throw new Error('Shop không còn trong workspace.');
  let added=0,updated=0;
  for(const source of remoteMessages){
    let target=state.messages.find(item=>item.sourceSystem==='seller-center-demo'&&item.id===source.id);
    const sourceMessages=(source.messages||[]).map(message=>({...message,delivery:message.delivery||'received_demo'}));
    const last=sourceMessages.at(-1)||{};
    const time=new Date(source.updatedAt||Date.now()).toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit'});
    if(!target){target={id:String(source.id),shopId,shopName:shop.name,buyer:String(source.buyer||'Khách demo'),initials:'KD',lastMessage:String(last.text||''),time,createdAt:String(source.updatedAt||now()),unread:source.unread===true,needsReply:last.from==='buyer',owner:'Chưa phân công',orderId:String(source.orderId||''),messages:sourceMessages,sourceSystem:'seller-center-demo',sourceMode:'local-simulator'};state.messages.unshift(target);added++;}
    else{updated++;target.messages=sourceMessages;target.lastMessage=String(last.text||'');target.time=time;target.unread=source.unread===true;target.needsReply=last.from==='buyer';target.updatedAt=String(source.updatedAt||now());}
  }
  shop.lastSync='Inbox simulator vừa đồng bộ';
  return {added,updated};
}
function applyDemoReply(conversation){
  const shopFlow=state.messages.find(item=>item.sourceSystem==='seller-center-demo'&&item.id===conversation.id);if(!shopFlow)throw new Error('Hãy đồng bộ hội thoại simulator trước khi trả lời.');
  shopFlow.messages=conversation.messages.map(message=>({...message}));const last=shopFlow.messages.at(-1)||{};shopFlow.lastMessage=String(last.text||'');shopFlow.needsReply=last.from==='buyer';shopFlow.unread=false;shopFlow.time=String(last.time||'');shopFlow.updatedAt=conversation.updatedAt;
}
function orderSheetPreviewOptions(){
  const configured=Array.isArray(state.settings.headers)&&state.settings.headers.length?state.settings.headers:SHEET_HEADERS;
  // Headers returned by readHeaders() are already stripped of hidden columns. Only
  // apply stored hidden-column indexes to locally configured, unfiltered headers.
  const hiddenHeaders=state.settings.headerInfo?.source==='google-live'?[]:(state.settings.headerInfo?.hiddenHeaders||[]);
  return {headers:configured,hiddenHeaders,mapping:completeHeaderMapping(configured,state.settings.mapping||{}),defaultMapping:DEFAULT_ORDER_MAPPING,mapRowByHeader,formatDate:templateDate,tab:state.settings.sheetTab||'#Order_T12',readAt:now()};
}
function buildSheetPreviewForOrders(orders,shopId='all',sheetSyncKeys=state.sheetSyncKeys){
  return buildOrderSheetPreview({...orderSheetPreviewOptions(),orders,shopId,sheetSyncKeys});
}
function buildSheetPreview(shopId='all'){
  return buildSheetPreviewForOrders(pickOrders({shopId}),shopId,state.sheetSyncKeys);
}
function withEphemeralBuyerData(orders){return orders.map(order=>{const data=order.manualImport?manualBuyerData.get(order.id):null;if(data&&data.expiresAt>Date.now())return {...order,recipient:data.recipient,note:data.note};if(data)manualBuyerData.delete(order.id);return order;});}
async function runSellerCenterLocalOrderSync({daily=false,profileId,shopId,status='',maxOrders=5000,maxPages=500,onProgress=async()=>{},signal,onSheetWriteStart,freshOrders=false}={}){
  const profile=state.adsPower.profiles.find(item=>item.id===profileId),shop=state.shops.find(item=>item.id===shopId&&item.state!=='removed');
  if(!profile||!shop||profile.shopId!==shopId||profile.platform!=='TikTok Shop'||String(profile.region||'').trim().toUpperCase()!==String(shop.market||'').trim().toUpperCase())throw Object.assign(new Error('Profile, Shop và thị trường chưa khớp mapping.'),{code:'PROFILE_SHOP_MAPPING_INVALID'});
  const readTaskId=id('seller-order-sync');
  return sellerCenterPreviewQueue.run({id:readTaskId,profileId,shopId,signal,run:async setQueueStage=>{
    let readProgress;
    let lastStage;
    const stage=async (value,scanProgress)=>{
      signal?.throwIfAborted();
      lastStage=value;
      if(scanProgress)readProgress=scanProgress;
      setQueueStage(value);
      await onProgress(value,scanProgress);
      signal?.throwIfAborted();
    };
    let preview;
    try{
      await stage('Kiểm tra AdsPower và Profile đã mở');
      const connector=createPuppeteerCdpConnector({allowedHosts:[localReadTestConfig.host],allowedPathnamePrefixes:['/order']});
      const uiAdapter=createSellerCenterUiAdapter({localReadTest:true,allowedHosts:[localReadTestConfig.host]});
      const test=createSellerCenterLocalReadTest({profileAdapter:adspowerAdapter,connector,uiAdapter});
      let pendingLabelIds;
      if (daily) {
        const existing = await adspowerAdapter.inspectExistingBrowserSession(profileId);
        if (!existing.endpointPresent) {
          const profileSession = await adspowerAdapter.openBrowserSession(profileId);
          if (profileSession.opened) await new Promise(resolve=>setTimeout(resolve,3000));
        }
        pendingLabelIds = new Set(state.orders.filter(order =>
          order.shopId===shopId && order.sourceSystem==='seller-center-rpa' &&
          order.dailyLabelPending && !order.labelDriveFileId
        ).map(order=>order.orderId));
      }
      preview=await test.runAllOrders({pendingLabelIds,profileId,shopId,shopName:shop.name,status,maxOrders,maxPages,onProgress:stage,signal,freshOrders});
    }catch(error){
      signal?.throwIfAborted();
      const known=new Set(['ADSPOWER_NO_RESPONSE','ADSPOWER_REQUEST_REJECTED','ADSPOWER_UNEXPECTED_RESPONSE','ADSPOWER_PROFILE_NOT_OPEN','ADSPOWER_CDP_ENDPOINT_MISSING','SELLER_CENTER_ORDERS_PAGE_TIMEOUT','ADSPOWER_BROWSER_CONNECT_FAILED','ADSPOWER_CDP_ENDPOINT_REJECTED','SELLER_CENTER_TAB_AMBIGUOUS','SELLER_CENTER_PAGE_REQUIRED','SELLER_CENTER_STAFF_ACTION_REQUIRED','SELLER_CENTER_NOTICE_WAITING_STAFF','SHOP_VERIFICATION_REQUIRED','SELLER_CENTER_LAYOUT_CHANGED','SELLER_CENTER_ORDER_ID_AMBIGUOUS','SELLER_CENTER_DUPLICATE_ORDER','SELLER_CENTER_PAGINATION_UNVERIFIED','SELLER_CENTER_PAGINATION_UNCERTAIN','SELLER_CENTER_PAGE_LIMIT_REACHED','SELLER_CENTER_ORDER_LIMIT_INVALID','SELLER_CENTER_PAGE_LIMIT_INVALID','SELLER_CENTER_ORDER_LIMIT_REACHED','SELLER_CENTER_ORDER_DETAIL_LINK_NOT_FOUND','SELLER_CENTER_ORDER_DETAIL_LINK_AMBIGUOUS','SELLER_CENTER_ORDER_DETAIL_LINK_UNVERIFIED','SELLER_CENTER_ORDER_DETAIL_OPEN_FAILED','SELLER_CENTER_ORDER_DETAIL_ID_UNVERIFIED','SELLER_CENTER_ORDER_DETAIL_LAYOUT_CHANGED','SELLER_CENTER_ORDER_LIST_RETURN_UNAVAILABLE','SELLER_CENTER_ORDER_LIST_RETURN_FAILED','SELLER_CENTER_ORDER_LIST_CHANGED','SELLER_CENTER_QUANTITY_UNMAPPED','SELLER_CENTER_DUPLICATE_LINE_ITEM','SELLER_CENTER_LINE_ITEMS_MISSING','CDP_DISCONNECT_FAILED']);
      const code=known.has(error?.code)?error.code:'SELLER_CENTER_BULK_ORDER_SYNC_FAILED';
      return {ok:false,status:'error',jobId:readTaskId,error:{code,message:known.has(error?.code)?String(error.message||'').slice(0,300):'Không đọc đủ danh sách/chi tiết đơn; không cập nhật ShopFlow.',orderId:error.orderId||'',stage:lastStage},readProgress,readOnly:true,persisted:false};
    }
    await stage('Cập nhật đơn mới vào ShopFlow');
    const knownOrderIds=new Set(state.orders.filter(item=>item.shopId===shopId).map(item=>String(item.orderId||'')));
    const sheetOrders=preview.orders.map(order=>({orderId:order.orderId,shopId,shopName:shop.name,placedAt:order.placedAt,tracking:order.tracking||'',labelAvailable:order.labelAvailable===true,items:(order.items||[]).map(item=>({...item,sku:item.lineId?.startsWith('sku:')?item.sku:'',skuFromSheet:''}))}));
    const sheetPreview=buildSheetPreviewForOrders(sheetOrders,shopId,state.sheetSyncKeys);
    const ordersToAdd=sheetOrders.map((order,index)=>({...preview.orders[index],items:order.items}))
      .filter(order=>!knownOrderIds.has(String(order.orderId)));
    const appSync=mergeSellerCenterOrders({orders:state.orders,shops:state.shops,shopId,remoteOrders:ordersToAdd,createId:id,now,sourceSystem:'seller-center-rpa',sourceMode:'adspower-ui-read'});
    const newOrders=preview.orders.filter(item=>!knownOrderIds.has(String(item.orderId||''))&&!state.orders.some(order=>order.shopId===shopId&&order.orderId===String(item.orderId||'')&&order.sourceSystem!=='seller-center-rpa')).map(item=>state.orders.find(order=>order.shopId===shopId&&order.orderId===String(item.orderId||'')&&order.sourceSystem==='seller-center-rpa')).filter(Boolean).map(order=>({id:order.id,orderId:order.orderId,labelAvailable:order.sellerLabelAvailable===true}));
    const labelOrders = [];
    if (daily) {
      for (const source of [...preview.orders, ...preview.pendingLabels]) {
        const order = state.orders.find(item=>item.sourceSystem==='seller-center-rpa' && item.shopId===shopId && item.orderId===source.orderId);
        if (!order || order.labelDriveFileId) continue;
        order.dailyLabelPending = true;
        labelOrders.push({id:order.id, orderId:order.orderId, tracking:source.tracking});
      }
    }
    audit('Đồng bộ đơn Seller Center vào ShopFlow',`${appSync.added} đơn mới · ${appSync.updated} cập nhật · ${appSync.ambiguous} cần rà soát · Shop ${shop.name} · Profile ${profile.name||profile.id}`);
    await persist();
    let sheetSync;
    if(!GOOGLE_ORDER_WRITES_ENABLED)sheetSync={status:'disabled',written:0,message:'Đơn đã cập nhật trong ShopFlow; ghi Google Sheet đang khóa.'};
    else if(!googleAdapter.status().connected)sheetSync={status:'not_connected',written:0,message:'Đơn đã cập nhật trong ShopFlow; Google OAuth chưa kết nối.'};
    else if(sheetPreview.rows.some(row=>row.action==='needs-review')||sheetPreview.rows.length===0&&preview.orders.length>0)
      sheetSync={status:'needs_review',code:'ORDER_LINE_ITEMS_UNVERIFIED',written:0,message:'Chưa xác minh được mã dòng hàng. Đã dừng trước khi ghi Sheet hoặc đưa Label lên Drive.'};
    else if(sheetPreview.rows.some(row=>row.action==='append'&&String(row.values?.['ID Order']||'')!==row.orderId))
      sheetSync={status:'needs_review',code:'ORDER_ID_MAPPING_UNVERIFIED',written:0,message:'Chưa ánh xạ chính xác cột ID Order. Đã dừng trước khi ghi Sheet.'};
    else if(appSync.conflicts>0)sheetSync={status:'needs_review',written:0,message:'Có ID Order trùng với nguồn khác trong ShopFlow; không ghi Google Sheet cho tới khi đối chiếu.'};
    else{
      try{
        await stage('Ghi các dòng mới vào Google Sheet');
        const written=await googleAdapter.appendOrderRows({spreadsheetId:spreadsheetIdFromUrl(state.settings.sheetUrl,GOOGLE_ORDERS_ID),tab:state.settings.sheetTab||googleAdapter.config().orderTab||'#Order_T12',preview:sheetPreview,confirm:true,mappingConfirmed:true,idempotencyConfirmed:true,skipExistingOrders:true,signal,onWriteStart:onSheetWriteStart});
        state.sheetSyncKeys=[...new Set([...(state.sheetSyncKeys||[]),...sheetPreview.rows.filter(row=>row.action==='append'||row.action==='duplicate').map(row=>row.key)])];
        audit('Ghi đơn Google Sheet',`${written.written} dòng · ${written.duplicates} trùng · ${shop.name} · ${profile.name||profile.id}`);
        await persist();sheetSync={status:'written',...written};
      }catch(error){
        if(signal?.aborted && error===signal.reason)throw error;
        sheetSync={status:'error',code:String(error?.code||'SHEET_WRITE_FAILED'),written:0,message:String(error?.message||'Không ghi được Google Sheet; đơn vẫn đã cập nhật trong ShopFlow.').slice(0,300)};
        audit('Ghi Google Sheet cần xử lý',`${sheetSync.code} · ${shop.name} · ${profile.name||profile.id}`);await persist();
      }
    }
    return {ok:true,status:sheetSync.status==='written'?'completed':'partial',profile:{id:profileId,name:String(profile.name||profileId)},shop:{id:shopId,name:shop.name,market:shop.market},preview,sheetPreview,appSync,sheetSync,newOrders,labelOrders,writeEnabled:sheetSync.status==='written',platformReadOnly:true,workspaceWritten:true};
  }});
}
const dailyOpsRunner=createDailyOpsRunner({
  syncOrders:({profileId,shopId,onStage})=>runSellerCenterLocalOrderSync({daily:true,profileId,shopId,status:'awaiting_shipment',maxOrders:5000,maxPages:500,onProgress:onStage}),
  resolveLabel:async({order,shopId,profileId,onStage})=>{
    const matches=state.labelFiles.filter(label=>label.shopId===shopId&&(String(label.orderId||'')===String(order.orderId)||Array.isArray(label.orderIds)&&label.orderIds.map(String).includes(String(order.orderId))||(Array.isArray(label.orderKeys)&&label.orderKeys.includes(order.id))||label.orderKey===order.id));
    if(matches.length>1)return {status:'ambiguous',message:`Order ${order.orderId}: có nhiều file Label khớp; cần chọn đúng file.`};
    let label=matches[0];
    if (!label || (label.autoDownloaded && !liveManualLabelData(label.id) && label.driveStatus==='pending' && !label.driveUpload)) {
      if (!/^92\d{20}$/.test(order.tracking || '')) {
        return {status:'missing', message:`Đơn ${order.orderId} đang chờ mã USPS. ShopFlow sẽ kiểm tra lại ở lượt sau.`};
      }
      await onStage(`Đang tải và đối chiếu PDF của đơn ${order.orderId}`);
      const ready = dailyOpsReadiness();
      const target = ready.targets.find(item=>item.profileId===profileId&&item.shopId===shopId);
      if (!ready.ready || !target) throw new Error('Cấu hình đã thay đổi.');
      let bytes;
      try {
        bytes = await sellerCenterPreviewQueue.run({id:id('label'),profileId,shopId,run:async()=>{
          const existing = await adspowerAdapter.inspectExistingBrowserSession(profileId);
          const connector = createPuppeteerCdpConnector({allowedHosts:[localReadTestConfig.host],allowedPathnames:['/order']});
          const session = await connector.connectDaily(existing);
          try {
            const ui = createSellerCenterUiAdapter({localReadTest:true,allowedHosts:[localReadTestConfig.host]});
            return await downloadSellerLabel({page:session.page,ui,shopName:target.shopName,orderId:order.orderId,tracking:order.tracking});
          } finally { await session.disconnect(); }
        }});
      } catch (error) {
        if (error.code==='LABEL_NOT_PRINTED') return {status:'missing',message:`Đơn ${order.orderId} chưa có bản in trên TikTok. ShopFlow sẽ kiểm tra lại ở lượt sau.`};
        throw error;
      }
      const staged = attachOrderLabelFile({
        orders:state.orders, labels:state.labelFiles, manualLabelData, shopId, orderId:order.orderId,
        orderKey:order.id, filename:order.orderId+'.pdf', bytes, tracking:order.tracking, confirmTracking:true, labelId:id('label')
      });
      label = staged.label;
      label.autoDownloaded = true;
      await persist();
    }
    if(label.driveStatus==='uploaded'&&label.driveFileId&&label.driveUrl)return {status:'uploaded',label};
    if(['uncertain','recovery_pending','needs_review'].includes(label.driveUpload?.state)||['uncertain','recovery_pending','needs_review'].includes(label.driveStatus))return {status:'uncertain',message:`Order ${order.orderId}: Label đang có trạng thái Drive cần đối chiếu; không tự thử lại.`};
    let saved=liveManualLabelData(label.id);
    if(!saved&&label.source==='seller-center-demo'){
      const demoLabel=await sellerCenterDemo.getLabel(label.id);
      if(demoLabel?.bytes){saved={bytes:demoLabel.bytes,mimeType:demoLabel.mimeType};manualLabelData.set(label.id,{...saved,expiresAt:Date.now()+24*60*60_000});}
    }
    if(!saved?.bytes)return {status:'missing',message:`Order ${order.orderId}: file Label cục bộ đã hết hạn; tải/gắn lại file trước.`};
    return {status:'available',label,bytes:saved.bytes,mimeType:saved.mimeType};
  },
  uploadLabel:async({label,bytes,mimeType})=>{
    const folderId=String(state.settings.driveFolderUrl||'').match(/\/folders\/([A-Za-z0-9_-]+)/)?.[1]||googleAdapter.config().driveFolderId;
    if(!folderId || !dailyOpsReadiness().ready)return {ok:false,code:'DRIVE_FOLDER_REQUIRED'};
    const uploaded=await labelUploadCoordinator.upload({label,bytes,mimeType,folderId});
    return {ok:true,id:uploaded.id,url:uploaded.url,duplicate:uploaded.duplicate===true};
  },
  saveRun:async run=>{
    state.dailyOps??={schedule:{enabled:false,time:'09:00',timezone:'Asia/Ho_Chi_Minh',lastStartedDate:''},latestRun:null,runs:[],notifications:[]};
    state.dailyOps.latestRun=run;
    state.dailyOps.runs=[run,...(state.dailyOps.runs||[]).filter(item=>item.id!==run.id)].slice(0,20);
    const prior=new Set((state.dailyOps.notifications||[]).map(item=>item.key));
    for(const [index,item] of (run.notifications||[]).entries()){
      const key=`${run.id}:${index}`;if(prior.has(key))continue;
      state.dailyOps.notifications.unshift({key,runId:run.id,at:run.finishedAt||run.startedAt,shopId:run.shopId,profileId:run.profileId,...item});prior.add(key);
    }
    state.dailyOps.notifications=state.dailyOps.notifications.slice(0,60);
    await persist();
  }
});
let dailySchedulerTickActive=false;
function vietnamDateAndTime(value=new Date()){
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(value);
  const part=type=>parts.find(item=>item.type===type)?.value||'';
  return {date:`${part('year')}-${part('month')}-${part('day')}`,time:`${part('hour')}:${part('minute')}`};
}
async function runDailyOpsOnce(trigger='manual'){
  const readiness=dailyOpsReadiness();
  if(!readiness.ready)return {ok:false,code:'DAILY_OPS_PREREQUISITES_NOT_READY',error:readiness.reasons.join(' '),readiness};
  const latest=state.dailyOps?.latestRun;
  if(latest?.status==='needs_review'&&!latest.reviewAcknowledgedAt)return {ok:false,code:'DAILY_RUN_NEEDS_REVIEW',error:'Lượt trước còn kết quả chưa chắc chắn. Đối chiếu Sheet, Drive và ShopFlow rồi xác nhận trong ứng dụng trước khi chạy tiếp.',run:latest};
  const clock=vietnamDateAndTime();
  state.dailyOps.schedule.lastStartedDate=clock.date;await persist();
  return dailyOpsRunner.run({targets:readiness.targets,trigger});
}
async function runDailyOpsSchedulerTick(){
  if(setupSaving||setupRestartPending||updateApplying||dailySchedulerTickActive||!state?.dailyOps?.schedule?.enabled)return;
  const schedule=state.dailyOps.schedule,clock=vietnamDateAndTime();
  if(clock.time<schedule.time||schedule.lastStartedDate===clock.date)return;
  if(state.dailyOps.latestRun?.status==='needs_review'&&!state.dailyOps.latestRun.reviewAcknowledgedAt)return;
  dailySchedulerTickActive=true;
  try{await runDailyOpsOnce('schedule');}finally{dailySchedulerTickActive=false;}
}
async function route(req,res){const url=new URL(req.url,`http://${req.headers.host||'localhost'}`);const pathname=url.pathname;
  if(pathname === '/api/app/setup') {
    if (!['127.0.0.1','localhost','[::1]'].includes(url.hostname)) return send(res,403,{error:'Chỉ cấu hình từ app trên máy này.'});
    if(req.method === 'GET') return send(res,200,{...publicSetupConfig(process.env,state,url.origin),bootId:configBootId},{'cache-control':'no-store'});
    if(req.method === 'POST') {
      if(req.headers.origin !== url.origin || req.headers['sec-fetch-site'] === 'cross-site' || !String(req.headers['content-type']||'').startsWith('application/json')) return send(res,403,{error:'Lưu cấu hình từ cửa sổ ShopFlow trên máy này.'});
      if(setupSaving || setupRestartPending || updateApplying) return send(res,409,{error:'Đang áp dụng cấu hình hoặc bản cập nhật. Chờ app kết nối lại.'});
      if(dailySchedulerTickActive || state.dailyOps?.latestRun?.status === 'running' || sellerCenterPreviewQueue.status().active || state.adsPower?.jobs?.some(job=>['opening','running','syncing','closing'].includes(job.status))) return send(res,409,{error:'Chờ lượt chạy hiện tại kết thúc trước khi đổi cấu hình.'});
      setupSaving = true;
      try {
        const body = await bodyJson(req,24_000);
        if (body && Object.hasOwn(body, 'adspower')) {
          if (Object.keys(body).length !== 1) return send(res,422,{error:'Lưu AdsPower riêng với cấu hình Google và RPA.'});
          const settings = adsPowerSetupInput(body.adspower);
          const next = await saveSetupConfig({root:ROOT,env:process.env,state,origin:url.origin,body});
          state.adsPower.apiBase = settings.apiBase;
          state.adsPower.mode = 'adspower_api';
          if (settings.apiKey) process.env.ADSPOWER_LOCAL_API_KEY = next.ADSPOWER_LOCAL_API_KEY;
          audit('Lưu cấu hình AdsPower','Đã cập nhật Local API.');
          await persist();
          return send(res,200,{saved:true,restartRequired:false,bootId:configBootId,adspower:publicSetupConfig(process.env,state,url.origin).adspower});
        }
        const next = await saveSetupConfig({root:ROOT,env:process.env,state,origin:url.origin,body});
        if(body.sheets) {
          const sheetUrl = next.GOOGLE_ORDERS_SPREADSHEET_ID ? `https://docs.google.com/spreadsheets/d/${next.GOOGLE_ORDERS_SPREADSHEET_ID}/edit` : '';
          if(state.settings.sheetUrl !== sheetUrl || state.settings.sheetTab !== next.GOOGLE_ORDERS_TAB) { state.settings.headers=[];state.settings.mapping={};state.settings.headerInfo=null;state.settings.headersReference=null; }
          Object.assign(state.settings,{sheetUrl,sheetTab:next.GOOGLE_ORDERS_TAB,skuTab:next.GOOGLE_SKU_TAB,ideaTab:next.GOOGLE_IDEA_TAB,ideaCriteriaTab:next.GOOGLE_IDEA_CRITERIA_TAB,driveFolderUrl:next.GOOGLE_DRIVE_FOLDER_ID?`https://drive.google.com/drive/folders/${next.GOOGLE_DRIVE_FOLDER_ID}`:'',googleResourceOverrides:'ui'});
        }
        audit('Lưu cấu hình app','Đã cập nhật cài đặt trên máy; không ghi key vào nhật ký.');
        await persist();
        setupRestartPending = true;
        send(res,200,{saved:true,restartRequired:true,bootId:configBootId},{'cache-control':'no-store'});
        setTimeout(()=>{
          clearInterval(dailyOpsSchedulerTimer); clearInterval(ephemeralPurgeTimer);
          server.close(()=>{
            if(process.env.SHOPFLOW_DESKTOP_RESTART_SUPPORTED==='true') process.exit(42);
            else {
              const child=spawn(process.execPath,['server.mjs'],{cwd:ROOT,env:process.env,detached:true,stdio:'ignore',windowsHide:true});
              child.once('spawn',()=>process.exit(0)); child.once('error',()=>process.exit(1)); child.unref();
            }
          });
          server.closeAllConnections?.();
        },600);
      } catch(error) { return send(res,error.status||422,{error:error.status?error.message:'Không lưu được cấu hình. Kiểm tra nội dung và quyền ghi trên máy.'}); }
      finally { setupSaving = false; }
      return;
    }
    return send(res,405,{error:'Phương thức không được hỗ trợ.'});
  }
  if(req.method==='POST'&&(setupSaving||setupRestartPending||updateApplying))return send(res,409,{error:'App đang áp dụng cấu hình hoặc cập nhật. Chờ kết nối lại trước khi chạy.'});
  if(req.method==='POST'&&(GOOGLE_ORDER_WRITES_ENABLED||pathname==='/api/integrations/google/pick-label-folder')){
    const origin=req.headers.origin;
    if((origin&&origin!==url.origin)||req.headers['sec-fetch-site']==='cross-site'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname))
      return send(res,403,{code:'LOCAL_REQUEST_REQUIRED',error:'Yêu cầu phải được gửi từ ShopFlow trên máy này.'});
  }
  const demoOnlyPath=pathname.startsWith('/api/demo/')||pathname.startsWith('/api/automation/demo/')||pathname==='/api/automation/orders/dry-run'||pathname.startsWith('/seller-center-demo');
  if(!DEMO_MODE&&demoOnlyPath)return send(res,404,{code:'DEMO_MODE_DISABLED',error:'Chế độ simulator đang tắt. Chọn APP_MODE=demo chỉ khi cần kiểm thử dữ liệu giả lập.'});
  if(req.method==='GET'&&pathname==='/api/health')return send(res,200,{ok:true,mode:DEMO_MODE?'demo':'setup',bootId:configBootId,desktopInstance:process.env.SHOPFLOW_DESKTOP_INSTANCE||'',time:now()});
  if(req.method==='GET'&&pathname==='/api/app/update')return send(res,200,await appUpdater.check(),{'cache-control':'no-store'});
  if(req.method==='POST'&&pathname==='/api/app/update/apply'){
    const origin=req.headers.origin;
    if(!origin||origin!==url.origin||req.headers['sec-fetch-site']==='cross-site'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname))
      return send(res,403,{code:'LOCAL_REQUEST_REQUIRED',error:'Yêu cầu cập nhật phải được gửi từ ShopFlow trên máy này.'});
    if(dailySchedulerTickActive||state.dailyOps?.latestRun?.status==='running'||sellerCenterPreviewQueue.status().active
        ||state.adsPower.jobs.some(job=>['opening','syncing','closing'].includes(job.status))) {
      return send(res,409,{error:'Chờ công việc đang chạy kết thúc trước khi cập nhật.'});
    }
    updateApplying=true;
    try{
      const result=await appUpdater.apply();
      if(!result.updated)return send(res,200,result,{'cache-control':'no-store'});
      setupRestartPending=true;
      res.writeHead(202,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
      res.end(JSON.stringify({updated:true,restartRequired:true,currentVersion:result.currentVersion,message:result.message}));
      setTimeout(()=>{
        clearInterval(dailyOpsSchedulerTimer);clearInterval(ephemeralPurgeTimer);
        server.close(()=>{
          if(process.env.SHOPFLOW_DESKTOP_RESTART_SUPPORTED==='true')process.exit(42);
          const child=spawn(process.execPath,['server.mjs'],{cwd:ROOT,env:process.env,detached:true,stdio:'ignore',windowsHide:true});
          child.once('spawn',()=>process.exit(0));child.once('error',()=>process.exit(1));child.unref();
        });
        server.closeAllConnections?.();
      },750);
      return;
    }catch(error){return send(res,422,{updated:false,error:error.message||'Không thể áp dụng bản cập nhật.'},{'cache-control':'no-store'});}
    finally {updateApplying=false;}
  }
  if(req.method==='GET'&&pathname==='/api/state')return send(res,200,safeState());
  if(req.method==='GET'&&pathname==='/seller-center-demo'){const html=await readFile(path.join(PUBLIC_DIR,'seller-center-demo.html'));res.writeHead(200,{'content-type':'text/html; charset=utf-8','content-length':html.length,'cache-control':'no-store'});return res.end(html);}
  if(req.method==='GET'&&pathname==='/api/demo/seller-center')return send(res,200,await sellerCenterDemo.snapshot());
  if(req.method==='POST'&&pathname==='/api/automation/orders/dry-run'){
    const body=await bodyJson(req);
    if(!body||typeof body!=='object'||Array.isArray(body))return send(res,422,{code:'DRY_RUN_REQUEST_INVALID',error:'Yêu cầu dry-run cần là một đối tượng JSON.'});
    const shopId=String(body.shopId||'').trim().slice(0,180),profileId=String(body.profileId||'').trim().slice(0,180),status=String(body.status||'').trim();
    const pageSize=body.pageSize===undefined?20:Number(body.pageSize);
    if(!shopId||!profileId)return send(res,422,{code:'DRY_RUN_TARGET_REQUIRED',error:'Chọn Shop và Profile đã map trước khi chạy dry-run.'});
    const shop=state.shops.find(item=>item.id===shopId&&item.state!=='removed');
    const profile=state.adsPower.profiles.find(item=>item.id===profileId);
    if(!shop||!profile||profile.shopId!==shopId||profile.platform!=='TikTok Shop'||String(profile.region||'').trim().toUpperCase()!==String(shop.market||'').trim().toUpperCase())return send(res,422,{code:'PROFILE_SHOP_MAPPING_INVALID',error:'Shop và Profile không khớp mapping đã lưu.'});
    if(!Number.isInteger(pageSize)||pageSize<1||pageSize>50)return send(res,422,{code:'DRY_RUN_PAGE_SIZE_INVALID',error:'Kích thước trang phải là số nguyên từ 1 đến 50.'});
    if(!new Set(['','awaiting_shipment','in_transit','delivered','cancelled']).has(status))return send(res,422,{code:'DRY_RUN_STATUS_INVALID',error:'Bộ lọc trạng thái không hợp lệ.'});
    try{
      const result=await orderSyncDryRun.run({shopId,status,pageSize,existingOrders:state.orders,shops:state.shops,sheetSyncKeys:state.sheetSyncKeys,sheetOptions:orderSheetPreviewOptions()});
      return send(res,200,{ok:true,live:false,readOnly:true,persisted:false,profileId,targetMode:'mapping-only',...result});
    }catch(error){
      const statusCode=['DRY_RUN_PAGE_SIZE_INVALID','SHOP_REQUIRED'].includes(error.code)?422:409;
      return send(res,statusCode,{ok:false,live:false,readOnly:true,persisted:false,code:error.code||'ORDER_DRY_RUN_FAILED',error:error.message||'Dry-run đơn hàng chưa hoàn tất.'});
    }
  }
  const demoRunMatch=pathname.match(/^\/api\/demo\/runs\/([^/]+)$/);
  if(req.method==='GET'&&demoRunMatch){const run=demoWorkflowRunner.get(decodeURIComponent(demoRunMatch[1]));return run?send(res,200,{run}):send(res,404,{error:'Không tìm thấy lượt simulator.'});}
  const demoRunControlMatch=pathname.match(/^\/api\/demo\/runs\/([^/]+)\/control$/);
  if(req.method==='POST'&&demoRunControlMatch){const body=await bodyJson(req);try{const run=await demoWorkflowRunner.control(decodeURIComponent(demoRunControlMatch[1]),String(body.action||''));return send(res,200,{ok:true,run});}catch(error){return send(res,409,{error:error.message});}}
  if(req.method==='POST'&&pathname==='/api/automation/demo/run'){
    const body=await bodyJson(req);const workflow=String(body.workflow||'');const shopId=String(body.shopId||'').trim();const profileId=String(body.profileId||'').trim();const targetCount=Number(body.targetCount);
    if(!['orders','inbox'].includes(workflow))return send(res,422,{error:'Automation Center chỉ chạy đọc đơn và Inbox trên simulator; Label/listing cần mở workspace để nhân viên duyệt riêng.'});
    if(!Number.isInteger(targetCount)||targetCount<1||targetCount>100)return send(res,422,{error:'Số lượng mục phải là số nguyên từ 1 đến 100.'});
    const shop=state.shops.find(item=>item.id===shopId&&item.state!=='removed');const profile=state.adsPower.profiles.find(item=>item.id===profileId);
    if(!shop||!profile||profile.shopId!==shopId||profile.platform!=='TikTok Shop'||String(profile.region||'').trim().toUpperCase()!==String(shop.market||'').trim().toUpperCase())return send(res,422,{code:'PROFILE_SHOP_MAPPING_INVALID',error:'Chọn Profile AdsPower đã map chính xác với shop và market. Simulator vẫn không điều khiển Profile thật.'});
    const status=String(body.status||'');const allowedStatuses=new Set(['','awaiting_shipment','in_transit','delivered','cancelled']);
    const inboxFilter=String(body.inboxFilter||'all');
    if(workflow==='orders'&&!allowedStatuses.has(status))return send(res,422,{error:'Bộ lọc trạng thái đơn không hợp lệ.'});
    if(workflow==='inbox'&&!['all','unread','needs_reply'].includes(inboxFilter))return send(res,422,{error:'Bộ lọc Inbox không hợp lệ.'});
    const jobId=id('automation-demo');
    const isOrders=workflow==='orders';
    const run=await demoWorkflowRunner.start({type:isOrders?'automation_order_sync_demo':'automation_inbox_sync_demo',mode:'local-simulator',shopIds:[shopId],steps:isOrders?['Đọc đơn trong Seller Center local','Đối chiếu shop, Order ID và line item','Tạo preview chờ nhân viên xác nhận']:['Đọc hội thoại Seller Center local','Lọc theo trạng thái Inbox','Tạo preview chờ nhân viên xác nhận'],execute:async({shopId:currentShopId,profileId:demoProfileId})=>{
      if(isOrders){
        const remote=await demoBrowserControlAdapter.readOrders({profileId:demoProfileId,shopId:currentShopId,status,pageSize:targetCount});
        const selected=remote.slice(0,targetCount);
        const previewRows=selected.map(order=>({orderId:String(order.orderId||''),status:String(order.statusLabel||order.status||''),tracking:String(order.tracking||''),packageId:String(order.packageId||''),packageOrderIds:Array.isArray(order.packageOrderIds)?order.packageOrderIds.map(String):[],lineItems:(Array.isArray(order.items)?order.items:[]).map(item=>({lineItemId:String(item.lineId||item.lineItemId||''),product:String(item.product||item.name||''),variant:String(item.variant||''),sku:String(item.sku||''),quantity:Number(item.quantity||0),needsReview:!(item.lineId||item.lineItemId)}))}));
        const identity=selected.map(order=>`${order.orderId}:${(order.items||[]).map(item=>`${item.lineId||item.lineItemId||''}/${item.product||item.name||''}/${item.variant||''}/${item.quantity||''}`).join(',')}:${order.statusLabel||order.status||''}:${order.tracking||''}`).join('|');
        const idempotencyKey=`automation:orders:${currentShopId}:${createHash('sha256').update(identity).digest('hex').slice(0,24)}`;const previewId=id('automation-preview');
        automationPreviews.set(previewId,{previewId,idempotencyKey,jobId,workflow:'orders',shopId:currentShopId,profileId,records:selected,previewRows,status:'pending',expiresAt:Date.now()+30*60_000});
        audit('Automation Center · preview đơn simulator',`${jobId} · ${currentShopId} · ${selected.length}/${targetCount} mục · ${idempotencyKey}`);await persist();return {previewId,idempotencyKey,workflow:'orders',shopId:currentShopId,read:selected.length,targetCount,previewRows,requiresEmployeeConfirmation:true};
      }
      let remote=await demoBrowserControlAdapter.readConversations({profileId:demoProfileId,shopId:currentShopId});
      if(inboxFilter==='unread')remote=remote.filter(conversation=>conversation.unread===true);
      if(inboxFilter==='needs_reply')remote=remote.filter(conversation=>conversation.messages?.at(-1)?.from==='buyer');
      const selected=remote.slice(0,targetCount);
      const previewRows=selected.map(conversation=>({conversationId:String(conversation.id||''),orderId:String(conversation.orderId||''),updatedAt:String(conversation.updatedAt||''),unread:conversation.unread===true,needsReply:conversation.messages?.at(-1)?.from==='buyer',messageCount:Array.isArray(conversation.messages)?conversation.messages.length:0}));
      const identity=selected.map(conversation=>`${conversation.id}:${conversation.updatedAt||''}:${conversation.messages?.at(-1)?.time||''}`).join('|');
      const idempotencyKey=`automation:inbox:${currentShopId}:${createHash('sha256').update(identity).digest('hex').slice(0,24)}`;const previewId=id('automation-preview');
      automationPreviews.set(previewId,{previewId,idempotencyKey,jobId,workflow:'inbox',shopId:currentShopId,profileId,records:selected,previewRows,status:'pending',expiresAt:Date.now()+30*60_000});
      audit('Automation Center · preview Inbox simulator',`${jobId} · ${currentShopId} · ${selected.length}/${targetCount} mục · ${inboxFilter} · ${idempotencyKey}`);await persist();return {previewId,idempotencyKey,workflow:'inbox',shopId:currentShopId,read:selected.length,targetCount,previewRows,requiresEmployeeConfirmation:true};
    }});
    run.automationJobId=jobId;run.requestedProfileId=profileId;run.targetCount=targetCount;run.filters=isOrders?{status}:{inbox:inboxFilter};await persist();
    return send(res,202,{ok:true,jobId,run,mode:'local-simulator',live:false});
  }
  if(req.method==='POST'&&pathname==='/api/automation/demo/confirm'){
    const body=await bodyJson(req);const previewId=String(body.previewId||'');const idempotencyKey=String(body.idempotencyKey||'');const shopId=String(body.shopId||'');const profileId=String(body.profileId||'');
    if(body.confirm!==true)return send(res,422,{error:'Cần xác nhận rõ ràng sau khi đối chiếu preview.'});
    if(!idempotencyKey||!previewId)return send(res,422,{error:'Thiếu mã preview hoặc mã chống ghi trùng.'});
    const shop=state.shops.find(item=>item.id===shopId&&item.state!=='removed');const profile=state.adsPower.profiles.find(item=>item.id===profileId);
    if(!shop||!profile||profile.shopId!==shopId||profile.platform!=='TikTok Shop'||String(profile.region||'').trim().toUpperCase()!==String(shop.market||'').trim().toUpperCase())return send(res,422,{code:'PROFILE_SHOP_MAPPING_INVALID',error:'Shop/Profile không còn khớp với mapping tại thời điểm xác nhận.'});
    state.automationConfirmations??=[];
    const existing=state.automationConfirmations.find(item=>item.idempotencyKey===idempotencyKey);
    if(existing?.status==='confirmed')return send(res,200,{ok:true,duplicate:true,confirmation:existing});
    if(existing?.status==='needs_reconciliation')return send(res,409,{code:'AUTOMATION_CONFIRM_NEEDS_RECONCILIATION',status:'needs_reconciliation',error:'Lần xác nhận trước cần đối chiếu thủ công; ShopFlow sẽ không thử lại.'});
    if(automationConfirmationLocks.has(idempotencyKey))return send(res,409,{code:'AUTOMATION_CONFIRM_IN_PROGRESS',status:'in_progress',error:'Xác nhận đang được xử lý; chờ kết quả hiện tại trước khi thao tác tiếp.'});
    if(existing?.status==='pending'){
      existing.status='needs_reconciliation';existing.errorCode='AUTOMATION_CONFIRM_INTERRUPTED';existing.updatedAt=now();await persist();
      return send(res,409,{code:'AUTOMATION_CONFIRM_NEEDS_RECONCILIATION',status:'needs_reconciliation',error:'Lần lưu trước bị gián đoạn; cần đối chiếu dữ liệu local và không tự thử lại.'});
    }
    const preview=automationPreviews.get(previewId);
    if(!preview||preview.expiresAt<Date.now())return send(res,410,{code:'AUTOMATION_PREVIEW_EXPIRED',error:'Preview đã hết hạn hoặc app đã khởi động lại. Chạy lại đọc simulator rồi đối chiếu preview mới.'});
    if(preview.status!=='pending'||preview.idempotencyKey!==idempotencyKey||preview.shopId!==shopId||preview.profileId!==profileId)return send(res,409,{code:'AUTOMATION_PREVIEW_MISMATCH',error:'Preview không khớp với shop, Profile hoặc trạng thái chờ xác nhận.'});
    if(!preview.records.length)return send(res,422,{error:'Preview không có mục nào để lưu.'});
    automationConfirmationLocks.add(idempotencyKey);
    try{
    let confirmation=existing;
    if(!confirmation){confirmation={id:id('automation-confirm'),idempotencyKey,previewId,workflow:preview.workflow,shopId,profileId,status:'pending',createdAt:now()};state.automationConfirmations.unshift(confirmation);state.automationConfirmations=state.automationConfirmations.slice(0,200);}
    else confirmation.previewId=previewId;
    await persist();
    let result;
    try{
      if(preview.workflow==='orders'){
        result=mergeSellerCenterOrders({orders:state.orders,shops:state.shops,shopId,remoteOrders:preview.records,createId:id,now});
        const snapshot=await sellerCenterDemo.snapshot();state.demoPackageSuggestions=snapshot.packageSuggestions.map(suggestion=>({...suggestion,confirmed:suggestion.status==='confirmed'}));
      }else if(preview.workflow==='inbox')result=mergeSellerCenterConversations({messages:state.messages,shops:state.shops,shopId,remoteMessages:preview.records,now});
      else throw new Error('Unsupported local automation workflow.');
    }catch{
      confirmation.status='needs_reconciliation';confirmation.errorCode='AUTOMATION_CONFIRM_FAILED';confirmation.updatedAt=now();await persist();
      return send(res,409,{code:'AUTOMATION_CONFIRM_NEEDS_RECONCILIATION',status:'needs_reconciliation',error:'Không xác minh được kết quả lưu local. Cần đối chiếu dữ liệu; không tự thử lại.'});
    }
    confirmation.status='confirmed';confirmation.result=result;confirmation.completedAt=now();preview.status='confirmed';
    audit('Automation Center · xác nhận lưu simulator',`${preview.jobId} · ${idempotencyKey} · ${shopId} · ${preview.workflow}`);await persist();
    return send(res,200,{ok:true,duplicate:false,confirmation});
    }finally{automationConfirmationLocks.delete(idempotencyKey);}
  }
  if(req.method==='POST'&&pathname==='/api/demo/orders/sync')return send(res,409,{code:'AUTOMATION_PREVIEW_REQUIRED',error:'Luồng đồng bộ cũ đã khóa để tránh lưu trước preview. Hãy dùng Automation Center, đối chiếu preview rồi xác nhận lưu local.'});
  if(req.method==='POST'&&pathname==='/api/adspower/browser/hostnames'){
    const body=await bodyJson(req),profileId=String(body.profileId||'').trim(),shopId=String(body.shopId||'').trim();
    const profile=state.adsPower.profiles.find(item=>item.id===profileId),shop=state.shops.find(item=>item.id===shopId&&item.state!=='removed');
    if(!profile||!shop||profile.shopId!==shopId||profile.platform!=='TikTok Shop'||String(profile.region||'').trim().toUpperCase()!==String(shop.market||'').trim().toUpperCase())return send(res,422,{code:'PROFILE_SHOP_MAPPING_INVALID',error:'Profile, shop và market đã chọn chưa có mapping khớp.'});
    const result=await sellerCenterPreviewQueue.run({id:id('host-read'),profileId,shopId,run:async setStage=>{
      const report={profileId,shopId,market:shop.market,adsPowerApi:'not_checked',profileOpen:'not_checked',cdpEndpoint:'not_checked',browserConnection:'not_checked',hostnames:[],sellerCenterTab:'not_verified',shopRecognition:'not_verified',readOnly:true};
      if(state.adsPower.mode!=='adspower_api'){report.adsPowerApi='manual_mode';return report;}
      let existing;
      try{setStage('Kiểm tra AdsPower Local API và Profile đã mở');existing=await adspowerAdapter.inspectExistingBrowserSession(profileId);report.adsPowerApi='reachable';}
      catch{report.adsPowerApi='unreachable';return report;}
      report.profileOpen=existing.profileOpen?'open':'closed';
      if(!existing.profileOpen)return report;
      report.cdpEndpoint=existing.endpointPresent?'present':'missing';
      if(!existing.endpointPresent)return report;
      try{setStage('Đọc hostname các tab qua CDP của Profile');const observed=await inspectExistingProfileHostnames({browserWSEndpoint:existing.browserWSEndpoint});report.browserConnection=observed.cdpConnected?'connected':'failed';report.tabCount=observed.tabCount;report.hostnames=observed.hostnames;}
      catch(error){report.browserConnection='failed';report.errorCode=String(error?.code||'ADSPOWER_BROWSER_CONNECT_FAILED');}
      return report;
    }});
    return send(res,200,{...result,queue:sellerCenterPreviewQueue.status()});
  }
  if(req.method==='POST'&&pathname==='/api/seller-center/local-read-test'){
    if(!localReadTestReady)return send(res,423,{code:'SELLER_CENTER_LOCAL_TEST_DISABLED',error:'Bài test RPA chỉ đọc chưa được bật cho đúng Profile, Shop và hostname trên máy này.'});
    const body=await bodyJson(req),profileId=String(body.profileId||'').trim(),shopId=String(body.shopId||'').trim();
    const profile=state.adsPower.profiles.find(item=>item.id===profileId),shop=state.shops.find(item=>item.id===shopId&&item.state!=='removed');
    if(!validRpaMapping(profile,shop))return send(res,422,{code:'PROFILE_SHOP_MAPPING_INVALID',error:'Bài test chỉ cho phép Profile và Shop đã map chính xác trong cấu hình phiên này.'});
    if(body.confirmShopMapping!==true||body.confirmReadOnlyTest!==true)return send(res,422,{code:'LOCAL_READ_TEST_CONFIRMATION_REQUIRED',error:'Cần xác nhận đúng Shop/Profile và phạm vi test chỉ đọc trước khi kết nối.'});
    if(state.adsPower.mode!=='adspower_api'||profile.manualStatus==='needs_login')return send(res,409,{code:'ADSPOWER_PROFILE_NOT_READY',error:'Bật AdsPower Local API và đăng nhập đúng Profile trước khi thử.'});
    const jobId=id('local-read-test');
    const result=await sellerCenterPreviewQueue.run({id:jobId,profileId,shopId,run:async setStage=>{
      try{
        setStage('Gắn CDP vào tab Orders đang mở và đọc preview chỉ đọc');
        const connector=createPuppeteerCdpConnector({allowedHosts:[localReadTestConfig.host],allowedPathnames:['/order']});
        const uiAdapter=createSellerCenterUiAdapter({localReadTest:true,allowedHosts:[localReadTestConfig.host]});
        const test=createSellerCenterLocalReadTest({profileAdapter:adspowerAdapter,connector,uiAdapter});
        const preview=await test.run({profileId,shopId,shopName:shop.name,maxRows:12});
        return {ok:true,status:'completed',jobId,preview:{...preview,shop:{...preview.shop,market:shop.market},notifications:preview.notices},steps:[{stage:'Đọc tab Orders hiện tại; không lưu hoặc thao tác ghi',status:'completed'}],readOnly:true,profilePreserved:true};
      }catch(error){
        const known=new Set(['ADSPOWER_NO_RESPONSE','ADSPOWER_REQUEST_REJECTED','ADSPOWER_UNEXPECTED_RESPONSE','ADSPOWER_PROFILE_NOT_OPEN','ADSPOWER_CDP_ENDPOINT_MISSING','SELLER_CENTER_TAB_AMBIGUOUS','SELLER_CENTER_PAGE_REQUIRED','SELLER_CENTER_STAFF_ACTION_REQUIRED','SELLER_CENTER_NOTICE_WAITING_STAFF','SHOP_VERIFICATION_REQUIRED','SELLER_CENTER_LAYOUT_CHANGED','SELLER_CENTER_ORDER_ID_AMBIGUOUS','CDP_DISCONNECT_FAILED']);
        const code=known.has(error?.code)?error.code:'SELLER_CENTER_LOCAL_TEST_FAILED';
        return {ok:false,status:'error',jobId,error:{code,message:known.has(error?.code)?String(error.message||'').slice(0,300):'Bài test không đọc được trang; kiểm tra Profile, tab Orders và cấu trúc giao diện.'},readOnly:true,profilePreserved:true};
      }
    }});
    return send(res,result.ok?200:409,{...result,queue:sellerCenterPreviewQueue.status()});
  }
  if(req.method==='POST'&&pathname==='/api/seller-center/local-order-detail-test'){
    if(!localReadTestReady)return send(res,423,{code:'SELLER_CENTER_LOCAL_TEST_DISABLED',error:'Bài test chi tiết đơn chỉ đọc chưa được bật cho đúng Profile, Shop và hostname.'});
    const body=await bodyJson(req),profileId=String(body.profileId||'').trim(),shopId=String(body.shopId||'').trim(),orderId=String(body.orderId||'').trim();
    const profile=state.adsPower.profiles.find(item=>item.id===profileId),shop=state.shops.find(item=>item.id===shopId&&item.state!=='removed');
    if(!validRpaMapping(profile,shop))return send(res,422,{code:'PROFILE_SHOP_MAPPING_INVALID',error:'Bài test chỉ cho phép Profile và Shop đã map chính xác trong cấu hình phiên này.'});
    if(!orderId||orderId.length>80)return send(res,422,{code:'SELLER_CENTER_ORDER_ID_REQUIRED',error:'Nhập ID đơn đang mở trong Seller Center.'});
    if(body.confirmShopMapping!==true||body.confirmReadOnlyTest!==true)return send(res,422,{code:'LOCAL_READ_TEST_CONFIRMATION_REQUIRED',error:'Xác nhận đúng Shop/Profile và phạm vi test chỉ đọc trước khi kết nối.'});
    if(state.adsPower.mode!=='adspower_api'||profile.manualStatus==='needs_login')return send(res,409,{code:'ADSPOWER_PROFILE_NOT_READY',error:'Bật AdsPower Local API và đăng nhập đúng Profile trước khi thử.'});
    const jobId=id('local-order-detail-test');
    const result=await sellerCenterPreviewQueue.run({id:jobId,profileId,shopId,run:async()=>{
      try{
        const connector=createPuppeteerCdpConnector({allowedHosts:[localReadTestConfig.host],allowedPathnamePrefixes:['/order']});
        const uiAdapter=createSellerCenterUiAdapter({localReadTest:true,allowedHosts:[localReadTestConfig.host]});
        const test=createSellerCenterLocalReadTest({profileAdapter:adspowerAdapter,connector,uiAdapter});
        const preview=await test.runOrderDetail({profileId,shopId,shopName:shop.name,orderId,maxRows:50,freshOrders:body.freshOrders===true});
        const sheetPreview=buildSheetPreviewForOrders([{
          orderId:preview.orderId,shopId,shopName:shop.name,placedAt:preview.placedAt,
          tracking:preview.tracking||'',labelAvailable:preview.labelAvailable===true,
          items:(preview.items||[]).map(item=>({...item,sku:'',skuFromSheet:''}))
        }],shopId,state.sheetSyncKeys);
        return {ok:true,status:'completed',jobId,preview,sheetPreview,sheetTargetMode:'configured-local-headers-preview-only',sheetWriteEnabled:false,readOnly:true,persisted:false,profilePreserved:true};
      }catch(error){
        const known=new Set(['ADSPOWER_NO_RESPONSE','ADSPOWER_REQUEST_REJECTED','ADSPOWER_UNEXPECTED_RESPONSE','ADSPOWER_PROFILE_NOT_OPEN','ADSPOWER_CDP_ENDPOINT_MISSING','SELLER_CENTER_TAB_AMBIGUOUS','SELLER_CENTER_PAGE_REQUIRED','SELLER_CENTER_STAFF_ACTION_REQUIRED','SELLER_CENTER_NOTICE_WAITING_STAFF','SHOP_VERIFICATION_REQUIRED','SELLER_CENTER_ORDER_ID_REQUIRED','SELLER_CENTER_ORDER_NOT_VISIBLE','SELLER_CENTER_ORDER_ID_AMBIGUOUS','SELLER_CENTER_PAGINATION_UNVERIFIED','SELLER_CENTER_PAGINATION_UNCERTAIN','SELLER_CENTER_PAGINATION_LIMIT','SELLER_CENTER_ORDER_DETAIL_LINK_NOT_FOUND','SELLER_CENTER_ORDER_DETAIL_LINK_AMBIGUOUS','SELLER_CENTER_ORDER_DETAIL_LINK_UNVERIFIED','SELLER_CENTER_ORDER_DETAIL_OPEN_FAILED','SELLER_CENTER_ORDER_DETAIL_ID_UNVERIFIED','SELLER_CENTER_ORDER_DETAIL_LAYOUT_CHANGED','SELLER_CENTER_QUANTITY_UNMAPPED','SELLER_CENTER_DUPLICATE_LINE_ITEM','SELLER_CENTER_LINE_ITEMS_MISSING','CDP_DISCONNECT_FAILED']);
        const code=known.has(error?.code)?error.code:'SELLER_CENTER_ORDER_DETAIL_TEST_FAILED';
        return {ok:false,status:'error',jobId,error:{code,orderId,message:known.has(error?.code)?String(error.message||'').slice(0,300):'Không đọc được trang chi tiết; kiểm tra Seller Center đang mở đúng đơn và giao diện.'},readOnly:true,persisted:false,profilePreserved:true};
      }
    }});
    return send(res,result.ok?200:409,{...result,queue:sellerCenterPreviewQueue.status()});
  }
  if(req.method==='POST'&&pathname==='/api/seller-center/local-orders-sheet-preview'){
    if(!localReadTestReady)return send(res,423,{code:'SELLER_CENTER_LOCAL_TEST_DISABLED',error:'Bài test đọc toàn bộ đơn chỉ đọc chưa được bật cho đúng Profile, Shop và hostname.'});
    const body=await bodyJson(req),profileId=String(body.profileId||'').trim(),shopId=String(body.shopId||'').trim(),status=String(body.status||'').trim();
    const maxOrders=Number(body.maxOrders||5000),maxPages=Number(body.maxPages||500);
    const profile=state.adsPower.profiles.find(item=>item.id===profileId),shop=state.shops.find(item=>item.id===shopId&&item.state!=='removed');
    if(!validRpaMapping(profile,shop))return send(res,422,{code:'PROFILE_SHOP_MAPPING_INVALID',error:'Bài test chỉ cho phép Profile và Shop đã map chính xác trong cấu hình phiên này.'});
    if(status.length>80||!Number.isInteger(maxOrders)||maxOrders<1||maxOrders>5000||!Number.isInteger(maxPages)||maxPages<1||maxPages>500)return send(res,422,{code:'SELLER_CENTER_BULK_PREVIEW_OPTIONS_INVALID',error:'Kiểm tra trạng thái, số đơn (1–5.000) và số trang (1–500).'});
    if(body.confirmShopMapping!==true||body.confirmReadOnlyTest!==true)return send(res,422,{code:'LOCAL_READ_TEST_CONFIRMATION_REQUIRED',error:'Xác nhận đúng Shop/Profile và phạm vi đọc toàn bộ đơn chỉ đọc trước khi kết nối.'});
    if(state.adsPower.mode!=='adspower_api'||profile.manualStatus==='needs_login')return send(res,409,{code:'ADSPOWER_PROFILE_NOT_READY',error:'Bật AdsPower Local API và đăng nhập đúng Profile trước khi thử.'});
    const jobId=id('local-orders-sheet-preview');
    const result=await sellerCenterPreviewQueue.run({id:jobId,profileId,shopId,run:async setStage=>{
      let lastStage='Kiểm tra AdsPower và Profile đã mở';
      let readProgress;
      try{
        setStage(lastStage);
        const connector=createPuppeteerCdpConnector({allowedHosts:[localReadTestConfig.host],allowedPathnamePrefixes:['/order']});
        const uiAdapter=createSellerCenterUiAdapter({localReadTest:true,allowedHosts:[localReadTestConfig.host]});
        const test=createSellerCenterLocalReadTest({profileAdapter:adspowerAdapter,connector,uiAdapter});
        const preview=await test.runAllOrders({profileId,shopId,shopName:shop.name,status,maxOrders,maxPages,
          freshOrders:body.freshOrders===true,skipUnavailableDetails:true,onProgress:(stage,counts)=>{
            lastStage=stage;
            if(counts)readProgress=counts;
            setStage(stage);
          }});
        const sheetOrders=preview.orders.map(order=>({
          orderId:order.orderId,shopId,shopName:shop.name,placedAt:order.placedAt,tracking:order.tracking||'',labelAvailable:order.labelAvailable===true,
          items:(order.items||[]).map(item=>({...item,sku:'',skuFromSheet:''}))
        }));
        const sheetPreview=buildSheetPreviewForOrders(sheetOrders,shopId,state.sheetSyncKeys);
        return {ok:true,status:preview.detailIssues.length||!preview.paginationComplete?'partial':'completed',jobId,preview,sheetPreview,sheetWriteEnabled:false,readOnly:true,persisted:false,profilePreserved:true};
      }catch(error){
        const known=new Set(['ADSPOWER_NO_RESPONSE','ADSPOWER_REQUEST_REJECTED','ADSPOWER_UNEXPECTED_RESPONSE','ADSPOWER_PROFILE_NOT_OPEN','ADSPOWER_CDP_ENDPOINT_MISSING','SELLER_CENTER_TAB_AMBIGUOUS','SELLER_CENTER_PAGE_REQUIRED','SELLER_CENTER_STAFF_ACTION_REQUIRED','SELLER_CENTER_NOTICE_WAITING_STAFF','SHOP_VERIFICATION_REQUIRED','SELLER_CENTER_LAYOUT_CHANGED','SELLER_CENTER_ORDER_ID_AMBIGUOUS','SELLER_CENTER_DUPLICATE_ORDER','SELLER_CENTER_PAGINATION_UNVERIFIED','SELLER_CENTER_PAGINATION_UNCERTAIN','SELLER_CENTER_PAGE_LIMIT_REACHED','SELLER_CENTER_ORDER_LIMIT_INVALID','SELLER_CENTER_PAGE_LIMIT_INVALID','SELLER_CENTER_ORDER_LIMIT_REACHED','SELLER_CENTER_ORDER_DETAIL_LINK_NOT_FOUND','SELLER_CENTER_ORDER_DETAIL_LINK_AMBIGUOUS','SELLER_CENTER_ORDER_DETAIL_LINK_UNVERIFIED','SELLER_CENTER_ORDER_DETAIL_OPEN_FAILED','SELLER_CENTER_ORDER_DETAIL_ID_UNVERIFIED','SELLER_CENTER_ORDER_DETAIL_LAYOUT_CHANGED','SELLER_CENTER_ORDER_LIST_RETURN_UNAVAILABLE','SELLER_CENTER_ORDER_LIST_RETURN_FAILED','SELLER_CENTER_ORDER_LIST_CHANGED','SELLER_CENTER_QUANTITY_UNMAPPED','SELLER_CENTER_DUPLICATE_LINE_ITEM','SELLER_CENTER_LINE_ITEMS_MISSING','CDP_DISCONNECT_FAILED']);
        const code=known.has(error?.code)?error.code:'SELLER_CENTER_BULK_ORDER_PREVIEW_FAILED';
        return {ok:false,status:'error',jobId,error:{code,message:known.has(error?.code)?String(error.message||'').slice(0,300):'Không đọc hết danh sách hoặc chi tiết đơn; kiểm tra Profile, mapping và cấu trúc trang.',orderId:error.orderId||'',stage:lastStage},readProgress,readOnly:true,persisted:false,profilePreserved:true};
      }
    }});
    return send(res,result.ok?200:409,{...result,queue:sellerCenterPreviewQueue.status()});
  }
  if(req.method==='POST'&&pathname==='/api/seller-center/local-orders-sync'){
    if(!localReadTestReady)return send(res,423,{code:'SELLER_CENTER_LOCAL_TEST_DISABLED',error:'Đồng bộ đơn qua Profile đang khóa; hãy bật bài test chỉ đọc cho đúng Profile, Shop và hostname trước.'});
    const body=await bodyJson(req),profileId=String(body.profileId||'').trim(),shopId=String(body.shopId||'').trim(),status=String(body.status||'').trim();
    const maxOrders=Number(body.maxOrders||5000),maxPages=Number(body.maxPages||500);
    const profile=state.adsPower.profiles.find(item=>item.id===profileId),shop=state.shops.find(item=>item.id===shopId&&item.state!=='removed');
    if(!validRpaMapping(profile,shop))return send(res,422,{code:'PROFILE_SHOP_MAPPING_INVALID',error:'Bài đồng bộ chỉ cho phép Profile và Shop đã map chính xác trong cấu hình.'});
    if(status.length>80||!Number.isInteger(maxOrders)||maxOrders<1||maxOrders>5000||!Number.isInteger(maxPages)||maxPages<1||maxPages>500)return send(res,422,{code:'SELLER_CENTER_BULK_PREVIEW_OPTIONS_INVALID',error:'Kiểm tra trạng thái, số đơn (1–5.000) và số trang (1–500).'});
    if(body.confirmShopMapping!==true||body.confirmReadOnlyTest!==true)return send(res,422,{code:'LOCAL_READ_TEST_CONFIRMATION_REQUIRED',error:'Xác nhận đúng Shop/Profile trước khi đọc đơn.'});
    if(state.adsPower.mode!=='adspower_api'||profile.manualStatus==='needs_login')return send(res,409,{code:'ADSPOWER_PROFILE_NOT_READY',error:'Bật AdsPower Local API và đăng nhập đúng Profile trước khi chạy.'});
    const linkedJobId=String(body.jobId||'').trim();
    if(linkedJobId&&!GOOGLE_ORDER_WRITES_ENABLED)return send(res,423,{code:'ORDER_JOB_SHEET_WRITE_DISABLED',error:'Job chưa chạy: gate ghi Google Sheet đang khóa. Không đọc Seller Center hoặc cập nhật đơn cho job này.'});
    if(linkedJobId&&!googleAdapter.status().connected)return send(res,409,{code:'ORDER_JOB_GOOGLE_NOT_CONNECTED',error:'Job chưa chạy: Google OAuth chưa được kết nối.'});
    const syncStatus=linkedJobId?'awaiting_shipment':status;
    const executeSync=({signal,onSheetWriteStart}={})=>runSellerCenterLocalOrderSync({profileId,shopId,status:syncStatus,maxOrders,maxPages,signal,onSheetWriteStart,freshOrders:Boolean(linkedJobId)||body.freshOrders===true});
    let result;
    if(linkedJobId){
      try{
        const tracked=await jobCoordinator.runOrderSync(linkedJobId,{profileId,shopId,run:executeSync});
        result={...tracked.result,job:{id:tracked.job.id,status:tracked.job.status,finishedAt:tracked.job.finishedAt,orderSync:tracked.job.orderSync||null,orderSyncAttempt:tracked.job.orderSyncAttempt||null,closeError:tracked.job.closeError||''},jobCompleted:tracked.completed,jobMessage:tracked.message||''};
      }catch(error){return send(res,409,{code:'ORDER_SYNC_JOB_NOT_RUN',error:String(error?.message||'Job không thể chạy đồng bộ đơn.').slice(0,300)});}
    }else result=await executeSync();
    return send(res,result.ok?200:409,{...result,queue:sellerCenterPreviewQueue.status()});
  }
  if(req.method==='GET'&&pathname==='/api/automation/daily/status')return send(res,200,{dailyOps:state.dailyOps,readiness:dailyOpsReadiness(),serverRunning:true,timezone:'Asia/Ho_Chi_Minh'});
  if(req.method==='POST'&&pathname==='/api/automation/daily/targets'){
    if(dailyOpsRunner.isRunning()||state.dailyOps.latestRun?.status==='running')return send(res,409,{error:'Chờ lượt đang chạy kết thúc trước khi đổi Profile.'});
    const body=await bodyJson(req,12000),ids=Array.isArray(body.profileIds)?[...new Set(body.profileIds.map(item=>String(item).trim()).filter(Boolean))]:[];
    if(!ids.length||ids.length>100)return send(res,422,{error:'Chọn từ 1 đến 100 Profile đã liên kết Shop.'});
    for(const profileId of ids){const profile=state.adsPower.profiles.find(item=>item.id===profileId),shop=state.shops.find(item=>item.id===profile?.shopId&&item.state!=='removed');if(!validRpaMapping(profile,shop))return send(res,422,{error:`Profile ${profile?.name||profileId} chưa liên kết đúng Shop và thị trường.`});}
    state.dailyOps.selectedProfileIds=ids;
    audit('Chọn Profile cho lượt hằng ngày',`${ids.length} Profile đã liên kết`);
    await persist();return send(res,200,{ok:true,readiness:dailyOpsReadiness()});
  }
  if(req.method==='POST'&&pathname==='/api/automation/existing-label'){
    const ready=dailyOpsReadiness();
    if(!ready.ready||state.dailyOps?.latestRun?.status==='running')return send(res,409,{error:'Kiểm tra kết nối và chờ lượt quét kết thúc.'});
    const body=await bodyJson(req,7000000);
    const {profileId,shopId,shopName}=ready;
    const folderId=googleAdapter.status().lastCheck.drive.folderId;
    if(body.shopId!==shopId||body.profileId!==profileId||!/^\d{15,24}$/.test(body.orderId)||!/^\d{22}$/.test(body.tracking)||typeof body.pdf!=='string')return send(res,422,{error:'Kiểm tra lại profile, mã đơn và mã USPS trên PDF.'});
    const bytes=Buffer.from(body.pdf,'base64');
    if(bytes.length>5000000||!bytes.subarray(0,5).equals(Buffer.from('%PDF-'))||!bytes.subarray(-1024).includes('%%EOF'))return send(res,422,{error:'Cần PDF Label hợp lệ dưới 5 MB.'});
    const result=await sellerCenterPreviewQueue.run({id:id('label'),profileId,shopId,run:async stage=>{
      try{
        stage('Đối chiếu mã đơn và mã USPS');
        const connector=createPuppeteerCdpConnector({allowedHosts:[localReadTestConfig.host],allowedPathnames:['/order']});
        const uiAdapter=createSellerCenterUiAdapter({localReadTest:true,allowedHosts:[localReadTestConfig.host]});
        const preview=await createSellerCenterLocalReadTest({profileAdapter:adspowerAdapter,connector,uiAdapter}).run({profileId,shopId,shopName,maxRows:50,labelOrderId:body.orderId});
        const rows=preview.rows.filter(row=>row.orderId===body.orderId);
        if(rows.length!==1||rows[0].status!=='Awaiting collection'||rows[0].tracking!==body.tracking)return {ok:false,code:'LABEL_MISMATCH',error:'Cần đúng đơn Awaiting collection và mã USPS đầy đủ trên trang đang mở.'};
        const current=dailyOpsReadiness();
        if(!current.ready||current.shopId!==shopId||current.profileId!==profileId||googleAdapter.status().lastCheck.drive.folderId!==folderId)return {ok:false,error:'Cấu hình đã thay đổi.'};
        const orderId=body.orderId;
        if(state.labelFiles.some(l=>l.shopId===shopId&&(l.orderId===orderId||l.orderIds?.includes(orderId))))return {ok:false,error:'Đã có nhãn trong ShopFlow. Kiểm tra Drive trước khi xử lý tiếp.'};
        const order={id:'archive-'+shopId+'-'+orderId,shopId,orderId};
        const {label,mimeType}=attachOrderLabelFile({orders:[order],labels:state.labelFiles,manualLabelData,shopId,orderId,filename:orderId+'.pdf',bytes,labelId:id('label')});
        stage('Lưu Label lên Drive');
        await persist();
        const file=await labelUploadCoordinator.upload({label,bytes,mimeType,folderId});
        return {ok:true,url:file.url,duplicate:!!file.duplicate,sheetWritten:0};
      }catch(error){return {ok:false,code:error.code||'LABEL_CHECK_REQUIRED',error:'Chưa xác nhận lưu nhãn. Kiểm tra Drive và trạng thái profile trước khi thử lại.'};}
    }});
    return send(res,result.ok?200:409,result);
  }
  if(req.method==='POST'&&pathname==='/api/automation/daily/run'){
    const result=await runDailyOpsOnce('manual');
    if(!result.run)return send(res,409,result);
    return send(res,200,{accepted:true,...result});
  }
  if(req.method==='POST'&&pathname==='/api/automation/daily/schedule'){
    const body=await bodyJson(req);const enabled=body.enabled===true;const time=String(body.time||state.dailyOps.schedule.time||'09:00');
    if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))return send(res,422,{code:'DAILY_SCHEDULE_TIME_INVALID',error:'Giờ chạy cần theo dạng HH:MM trong ngày.'});
    if(enabled){const readiness=dailyOpsReadiness();if(!readiness.ready)return send(res,423,{code:'DAILY_OPS_PREREQUISITES_NOT_READY',error:readiness.reasons.join(' '),readiness});}
    state.dailyOps.schedule={...state.dailyOps.schedule,enabled,time,timezone:'Asia/Ho_Chi_Minh'};
    audit('Cập nhật lịch vận hành hằng ngày',enabled?`Bật lịch ${time} Asia/Ho_Chi_Minh`:'Đã tắt lịch hằng ngày');
    await persist();return send(res,200,{ok:true,schedule:state.dailyOps.schedule,readiness:dailyOpsReadiness()});
  }
  if(req.method==='POST'&&pathname==='/api/automation/daily/acknowledge'){
    const body=await bodyJson(req);const latest=state.dailyOps?.latestRun;
    if(body.checked!==true||latest?.status!=='needs_review')return send(res,409,{code:'DAILY_RUN_REVIEW_NOT_AVAILABLE',error:'Không có lượt cần đối chiếu để xác nhận.'});
    latest.reviewAcknowledgedAt=now();latest.reviewAcknowledgedBy='workspace operator';
    audit('Đối chiếu lượt vận hành hằng ngày',`${latest.id} · nhân viên xác nhận đã kiểm tra trạng thái ngoài ShopFlow`);
    await persist();return send(res,200,{ok:true,run:latest});
  }
  if(req.method==='GET'&&pathname==='/api/seller-center/preview/status')return send(res,200,{configuration:sellerCenterPreviewReadiness(),localReadTest:{enabled:localReadTestReady,profileId:localReadTestConfig.profileId,shopId:localReadTestConfig.shopId,host:localReadTestConfig.host},queue:sellerCenterPreviewQueue.status(),connector:puppeteerConnector.status(),adspowerMode:state.adsPower.mode,readOnly:true});
  if(req.method==='POST'&&pathname==='/api/seller-center/diagnostics'){
    const body=await bodyJson(req);const profileId=String(body.profileId||'').trim();const shopId=String(body.shopId||'').trim();
    const profile=state.adsPower.profiles.find(item=>item.id===profileId);const shop=state.shops.find(item=>item.id===shopId&&item.state!=='removed');
    if(!profile||!shop||profile.shopId!==shopId||profile.platform!=='TikTok Shop'||!profile.region||String(profile.region).trim().toUpperCase()!==String(shop.market||'').trim().toUpperCase())return send(res,422,{code:'PROFILE_SHOP_MAPPING_INVALID',error:'Profile đã chọn không có mapping TikTok Shop/market đang hoạt động khớp với shop đã chọn.'});
    if(!sellerCenterPreviewTargetAllowed(profileId,shop))return send(res,423,{code:'SELLER_CENTER_TARGET_OUT_OF_SCOPE',error:'Shop, Profile hoặc thị trường này chưa được khai báo trong phạm vi TikTok chấp thuận cho đọc preview đơn.'});
    const pendingReview=sellerCenterPendingReview(profileId);
    if(pendingReview&&(pendingReview.shopId!==shopId||body.staffConfirmedResolved!==true||String(body.waitingJobId||'')!==String(pendingReview.jobId||'')))return send(res,409,{code:'SELLER_CENTER_NOTICE_WAITING_STAFF',status:'waiting_staff',jobId:pendingReview.jobId,error:'Job đang chờ nhân viên. Xử lý thủ công trong đúng Profile rồi xác nhận để chạy lại chẩn đoán cùng shop.'});
    if(profile.manualStatus==='needs_login')return send(res,409,{code:'PROFILE_NEEDS_STAFF_LOGIN',error:'Profile được đánh dấu cần đăng nhập thủ công. Hãy xử lý trong AdsPower rồi cập nhật trạng thái trước khi tiếp tục.'});
    const config=sellerCenterPreviewReadiness();
    const jobId=id('seller-read');
    const result=await sellerCenterPreviewQueue.run({id:jobId,profileId,shopId,run:async setStage=>{
      const report={jobId,resumingJobId:pendingReview?.jobId||'',profile:{id:profileId,name:String(profile.name||profileId)},shop:{id:shopId,name:shop.name,market:shop.market},configuration:{enabled:config.ready,reasons:config.reasons},adsPowerApi:{status:'not_checked'},profileOpen:{status:'not_checked'},cdpEndpoint:{status:'not_checked'},browserConnection:{status:'not_checked'},sellerCenterTab:{status:'not_checked'},shopRecognition:{status:'not_checked'},orderTable:{status:'not_checked'},notifications:[],readOnly:true};
      if(state.adsPower.mode!=='adspower_api'){report.adsPowerApi={status:'manual_mode',message:'Chế độ thủ công không gọi AdsPower Local API.'};return report;}
      let existing;
      try{setStage('Kiểm tra AdsPower Local API và trạng thái profile');existing=await adspowerAdapter.inspectExistingBrowserSession(profileId);report.adsPowerApi={status:'reachable'};report.profileOpen={status:existing.profileOpen?'open':'closed'};report.cdpEndpoint={status:existing.endpointPresent?'present':'missing',...(existing.endpointError?{message:existing.endpointError}:{})};}
      catch(error){report.adsPowerApi={status:'unreachable',message:String(error?.message||'Không kết nối được AdsPower Local API.')};report.profileOpen={status:'unknown'};report.cdpEndpoint={status:'unknown'};return report;}
      if(!existing.profileOpen||!existing.endpointPresent)return report;
      if(body.confirmShopMapping!==true){report.browserConnection={status:'not_checked',message:'Cần xác nhận mapping profile và shop trước khi đọc tab.'};report.sellerCenterTab={status:'not_checked'};report.shopRecognition={status:'not_checked'};return report;}
      if(!config.ready){report.browserConnection={status:'not_checked',message:config.reasons.join(' ')};report.sellerCenterTab={status:'not_checked'};report.shopRecognition={status:'not_checked'};return report;}
      let inspected;
      try{
        setStage('Kết nối CDP của profile AdsPower');
        inspected=await puppeteerConnector.inspect({browserWSEndpoint:existing.browserWSEndpoint});
        report.browserConnection={status:'connected'};
        const matching=inspected.tabs.filter(tab=>tab.allowlisted);
        report.sellerCenterTab={status:inspected.matchingTabCount===1?'found':inspected.matchingTabCount>1?'ambiguous':'not_found',tabs:matching};
        if(inspected.matchingTabCount!==1){report.shopRecognition={status:'not_checked'};return report;}
        try{
          setStage('Phân loại thông báo Seller Center');
          report.notifications=await sellerCenterUiAdapter.handleNotifications({page:inspected.page,expectedShopId:shopId,expectedShopName:shop.name});
          if(report.notifications.length){auditSellerCenterNoticeEvents({jobId,profileId,shopId,events:report.notifications});await persist();}
          setStage('Xác minh shop trên trang Seller Center');
          const verified=await sellerCenterUiAdapter.verifyShop({page:inspected.page,expectedShopId:shopId,expectedShopName:shop.name});
          report.shopRecognition={status:'verified',shopId:verified.shopId,shopName:verified.shopName};
          setStage('Xác minh cấu trúc bảng đơn');
          const table=await sellerCenterUiAdapter.verifyOrderTable({page:inspected.page});
          report.orderTable={status:'recognized',headerCount:table.headerCount,visibleRowCount:table.visibleRowCount};
          report.workflowStatus='completed';
          if(pendingReview){resolveSellerCenterPendingReviews(profileId,shopId,jobId);audit('Seller Center · xác nhận xử lý thủ công',`${pendingReview.jobId} · ${jobId} · ${profileId} · ${shopId}`);await persist();}
        }catch(error){
          report.workflowStatus=isSellerCenterStaffStop(error?.code)?'waiting_staff':'needs_reconciliation';
          report.shopRecognition={status:'needs_staff',code:String(error?.code||'SELLER_CENTER_READ_FAILED'),message:String(error?.message||'Cần nhân viên kiểm tra trang.')};
          report.orderTable={status:'not_checked'};
          if(report.workflowStatus==='waiting_staff'){auditSellerCenterWaitingStaff({jobId,profileId,shopId,code:String(error?.code||'SELLER_CENTER_READ_FAILED')});try{await persist();}catch{}}
        }
        return report;
      }
      catch(error){report.browserConnection={status:'failed',code:String(error?.code||'ADSPOWER_BROWSER_CONNECT_FAILED'),message:String(error?.message||'Không thể kết nối CDP.')};report.sellerCenterTab={status:'not_checked'};report.shopRecognition={status:'not_checked'};report.workflowStatus='error';return report;}
      finally{try{await inspected?.disconnect();}catch{}}
    }});
    return send(res,200,{...result,queue:sellerCenterPreviewQueue.status()});
  }
  if(req.method==='POST'&&pathname==='/api/seller-center/preview'){
    const config=sellerCenterPreviewReadiness();if(!config.ready)return send(res,423,{code:'SELLER_CENTER_PREVIEW_DISABLED',error:'Preview Seller Center đang tắt theo cấu hình backend.',requirements:config});
    if(state.adsPower.mode!=='adspower_api')return send(res,409,{code:'ADSPOWER_API_MODE_REQUIRED',error:'Chọn AdsPower Local API, refresh profile, rồi mở đúng profile bằng AdsPower trước khi preview.'});
    const body=await bodyJson(req);const profileId=String(body.profileId||'').trim();const shopId=String(body.shopId||'').trim();const status=String(body.status||'').trim();const maxRows=Math.max(1,Math.min(50,Number(body.maxRows)||12));
    if(status.length>80)return send(res,422,{error:'Bộ lọc trạng thái quá dài.'});
    const profile=state.adsPower.profiles.find(item=>item.id===profileId);const shop=state.shops.find(item=>item.id===shopId&&item.state!=='removed');
    if(!profile||!shop||profile.shopId!==shopId||profile.platform!=='TikTok Shop'||!profile.region||String(profile.region).trim().toUpperCase()!==String(shop.market||'').trim().toUpperCase())return send(res,422,{code:'PROFILE_SHOP_MAPPING_INVALID',error:'Profile đã chọn không có mapping TikTok Shop/market đang hoạt động khớp với shop đã chọn.'});
    if(!sellerCenterPreviewTargetAllowed(profileId,shop))return send(res,423,{code:'SELLER_CENTER_TARGET_OUT_OF_SCOPE',error:'Shop, Profile hoặc thị trường này chưa được khai báo trong phạm vi TikTok chấp thuận cho đọc preview đơn.'});
    if(body.confirmShopMapping!==true)return send(res,422,{code:'SHOP_MAPPING_CONFIRMATION_REQUIRED',error:'Xác nhận profile này đang được map đúng với shop đã chọn trước khi kết nối Seller Center.'});
    const pendingReview=sellerCenterPendingReview(profileId);
    if(pendingReview)return send(res,409,{code:'SELLER_CENTER_NOTICE_WAITING_STAFF',status:'waiting_staff',jobId:pendingReview.jobId,error:'Profile đang chờ nhân viên xác nhận đã xử lý thủ công. Chạy Chẩn đoán kết nối lại trước khi đọc tiếp.'});
    if(profile.manualStatus==='needs_login')return send(res,409,{code:'PROFILE_NEEDS_STAFF_LOGIN',error:'Profile được đánh dấu cần đăng nhập thủ công. Hãy xử lý trong AdsPower rồi cập nhật trạng thái trước khi tiếp tục.'});
    const jobId=id('seller-read');
    const result=await sellerCenterPreviewQueue.run({id:jobId,profileId,shopId,run:async setStage=>{
      const steps=[];const mark=stage=>{if(steps.length&&steps.at(-1).status==='running')steps.at(-1).status='completed';setStage(stage);steps.push({stage,status:'running'});};let attached=false;let failure=null;let data=null;let notifications=[];
      try{
        mark('Kiểm tra profile đang mở và lấy CDP endpoint từ AdsPower');
        const existing=await adspowerAdapter.inspectExistingBrowserSession(profileId);
        if(!existing.profileOpen)throw Object.assign(new Error('Profile chưa mở. ShopFlow chỉ kết nối profile đã mở sẵn.'),{code:'ADSPOWER_PROFILE_NOT_OPEN'});
        if(!existing.endpointPresent)throw Object.assign(new Error('AdsPower chưa trả CDP endpoint cho profile này.'),{code:'ADSPOWER_CDP_ENDPOINT_MISSING'});
        mark('Kết nối browser CDP của profile đã chọn');
        await browserSessions.connectExistingProfile({profileId,shopId});attached=true;
        mark('Phân loại thông báo Seller Center');
        notifications=await sellerCenterUiAdapter.handleNotifications({page:browserSessions.getPage(profileId),expectedShopId:shopId,expectedShopName:shop.name});
        if(notifications.length){auditSellerCenterNoticeEvents({jobId,profileId,shopId,events:notifications});await persist();}
        mark('Xác minh tên shop trên Seller Center');
        const verified=await sellerCenterUiAdapter.verifyShop({page:browserSessions.getPage(profileId),expectedShopId:shopId,expectedShopName:shop.name});
        mark('Đọc header và các dòng đang hiển thị');
        const preview=await sellerCenterUiAdapter.readOrderPreview({page:browserSessions.getPage(profileId),status,maxRows});
        const page=browserSessions.getPage(profileId);let pageUrl='';let domain='';try{const parsed=new URL(page.url());domain=parsed.hostname.toLowerCase();parsed.username='';parsed.password='';parsed.search='';parsed.hash='';pageUrl=parsed.href.slice(0,400);}catch{}
        const title=String(await page.title().catch(()=>'' )).replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,160);
        const aliases={'order id':'orderId','order number':'orderId','order no':'orderId','order':'orderId','status':'status','order status':'status','order date':'placedAt','created time':'placedAt','order time':'placedAt','line item id':'lineId','order item id':'lineId','order line id':'lineId','product':'product','product name':'product','variation':'variant','variant':'variant','variation name':'variant','seller sku':'sku','sku':'sku','quantity':'quantity','qty':'quantity','tracking number':'tracking','tracking':'tracking','shipping label':'labelAvailable','label':'labelAvailable'};
        const headers=preview.headers.map(value=>String(value||'').replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,100));
        const rows=preview.rows.map(row=>({values:headers.map(header=>{const field=aliases[header.toLowerCase().replace(/\s+/g,' ').trim()];if(!field)return '[đã che / không đọc]';if(field==='labelAvailable')return row.labelAvailable?'Có Label':'Chưa nhận diện';return String(row[field]??'');}),needsLineItemReview:row.needsLineItemReview}));
        data={jobId,profile:{id:profileId,name:String(profile.name||profileId)},shop:{id:shopId,name:verified.shopName,market:shop.market},page:{url:pageUrl,domain,title},headers,rows,notifications,scope:preview.scope,personalDataRead:false,profilePreserved:true,readOnly:true};
      }catch(error){
        const waitingStaff=isSellerCenterStaffStop(error?.code);
        failure={code:String(error?.code||'SELLER_CENTER_READ_FAILED'),message:String(error?.message||'Preview Seller Center thất bại; cần nhân viên kiểm tra.'),status:waitingStaff?'waiting_staff':'error'};
        if(steps.length)steps.at(-1).status=failure.status;
        if(waitingStaff){auditSellerCenterWaitingStaff({jobId,profileId,shopId,code:failure.code});try{await persist();}catch{}}
      }
      finally{if(attached){mark('Ngắt kết nối CDP và giữ nguyên profile');try{const result=await browserSessions.disconnectProfile({profileId});if(result.closedProfile===true){failure={code:'PROFILE_OWNERSHIP_VIOLATION',message:'Preview không được phép đóng profile đã mở sẵn.',status:'error'};steps.at(-1).status='error';}else if(!failure)steps.at(-1).status='completed';else steps.at(-1).status='completed';}catch(error){failure=failure||{code:'CDP_DISCONNECT_FAILED',message:String(error?.message||'Không ngắt được kết nối CDP.'),status:'error'};steps.at(-1).status='error';}}}
      if(!failure)for(const step of steps)step.status='completed';
      if(failure)return {ok:false,status:failure.status||'error',jobId,error:failure,steps,notifications,profilePreserved:true,readOnly:true};
      return {ok:true,status:'completed',jobId,preview:data,steps,profilePreserved:true,readOnly:true};
    }});
    return send(res,result.ok?200:409,{...result,queue:sellerCenterPreviewQueue.status()});
  }
  if(req.method==='POST'&&pathname==='/api/orders/sync')return send(res,423,{code:'SELLER_CENTER_ORDER_SYNC_DISABLED',error:'Đồng bộ đơn vào dữ liệu ShopFlow đang bị tắt. Dùng Preview chỉ đọc; preview không lưu hoặc cập nhật đơn.',readOnlyPreview:'/api/seller-center/preview'});
  if(req.method==='POST'&&pathname==='/api/demo/inbox/sync')return send(res,409,{code:'AUTOMATION_PREVIEW_REQUIRED',error:'Luồng đồng bộ Inbox cũ đã khóa để tránh lưu trước preview. Hãy dùng Automation Center, đối chiếu preview rồi xác nhận lưu local.'});
  if(req.method==='POST'&&pathname==='/api/demo/messages/send'){
    const body=await bodyJson(req);const conversationId=String(body.conversationId||'');const text=String(body.text||'').trim();let requestId=String(body.requestId||'').trim().slice(0,160);
    if(body.confirm!==true)return send(res,422,{error:'Xác nhận gửi phản hồi trong simulator trước khi thực hiện.'});
    if(!requestId)return send(res,422,{error:'Thiếu mã yêu cầu chống gửi trùng. Hãy mở lại hội thoại rồi thử lại.'});
    if(!text||text.length>2000)return send(res,422,{error:'Phản hồi phải có từ 1 đến 2.000 ký tự.'});
    const snapshot=await sellerCenterDemo.snapshot();const conversation=snapshot.conversations.find(item=>item.id===conversationId);if(!conversation)return send(res,404,{error:'Hội thoại chưa được đồng bộ từ Seller Center local.'});
    state.demoActionRequests??=[];const textHash=createHash('sha256').update(text.normalize('NFC')).digest('hex');
    let action=state.demoActionRequests.find(item=>item.requestId===requestId)||state.demoActionRequests.find(item=>item.type==='reply'&&item.conversationId===conversationId&&item.textHash===textHash&&['confirmed','queued','running','uncertain','needs_review'].includes(item.status));
    if(action){
      const sent=conversation.messages.find(message=>message.requestId===action.requestId);
      if(sent){applySellerCenterDemoReply(state.messages,conversation);action.status='confirmed';action.completedAt||=now();action.recoveredAt=now();await persist();return send(res,200,{ok:true,duplicate:true,sent:true,conversationId,requestId:action.requestId});}
      if(action.status==='confirmed')return send(res,200,{ok:true,duplicate:true,sent:true,conversationId,requestId:action.requestId});
      if(action.runId){const existingRun=demoWorkflowRunner.get(action.runId);if(existingRun&&!['completed','error','stopped'].includes(existingRun.status))return send(res,202,{ok:true,duplicate:true,runId:existingRun.id,run:existingRun});}
      if(action.requestId!==requestId){if(body.confirmNoPriorSend!==true)return send(res,409,{code:'REPLY_NEEDS_REVIEW',error:'Có một yêu cầu phản hồi cùng nội dung đang cần đối chiếu. Mở hội thoại simulator và xác nhận chưa gửi trước khi thử lại.'});requestId=action.requestId;}
      action.status='queued';action.lastError='';action.runId='';action.retriedAt=now();
    }else{
      action={type:'reply',requestId,conversationId,textHash,status:'queued',createdAt:now(),runId:''};state.demoActionRequests.unshift(action);state.demoActionRequests=state.demoActionRequests.slice(0,200);
    }
    await persist();
    try{
      const run=await demoWorkflowRunner.start({type:'inbox_reply_demo',shopIds:[conversation.shopId],steps:['Mở đúng profile shop','Mở đúng hội thoại','Điền câu trả lời đã duyệt','Xác minh simulator báo gửi thành công'],execute:async({shopId,profileId})=>{
        action.status='running';action.startedAt=now();await persist();
        try{const result=await demoBrowserControlAdapter.performAction({profileId,shopId,action:'reply',payload:{conversationId,text,requestId:action.requestId,confirm:true}});applySellerCenterDemoReply(state.messages,result.conversation);action.status='confirmed';action.completedAt=now();action.lastError='';audit('Gửi phản hồi Seller Center local',`${shopId} · ${conversationId} · chỉ simulator`);await persist();return {sent:true,duplicate:result.duplicate,conversationId,requestId:action.requestId};}
        catch(error){action.status='needs_review';action.lastError=String(error?.message||error).replace(/[\r\n\t]/g,' ').slice(0,240);action.lastAttemptAt=now();try{await persist();}catch{}throw error;}
      }});
      action.runId=run.id;if(action.status!=='confirmed')action.status='running';await persist();return send(res,202,{ok:true,runId:run.id,run});
    }catch(error){action.status='needs_review';action.lastError=String(error?.message||error).replace(/[\r\n\t]/g,' ').slice(0,240);action.lastAttemptAt=now();try{await persist();}catch{}return send(res,503,{code:'REPLY_NEEDS_REVIEW',error:'Không xác định chắc trạng thái phản hồi; hãy kiểm tra hội thoại simulator trước khi thử lại.',requestId:action.requestId});}
  }
  const packageConfirmMatch=pathname.match(/^\/api\/demo\/packages\/([^/]+)\/confirm$/);
  if(req.method==='POST'&&packageConfirmMatch){
    const body=await bodyJson(req);if(body.confirm!==true)return send(res,422,{error:'Cần xác nhận nhóm kiện trong simulator.'});
    const suggestionId=decodeURIComponent(packageConfirmMatch[1]);const snapshot=await sellerCenterDemo.snapshot();const suggestion=snapshot.packageSuggestions.find(item=>item.id===suggestionId);
    if(!suggestion)return send(res,404,{error:'Không tìm thấy gợi ý nhóm kiện trong simulator.'});
    if(suggestion.status==='confirmed')return send(res,200,{ok:true,duplicate:true,suggestion});
    const key=`package:${suggestionId}`;state.demoActionRequests??=[];let action=state.demoActionRequests.find(item=>item.key===key);
    if(action?.runId){const previous=demoWorkflowRunner.get(action.runId);if(previous&&!['completed','error','stopped'].includes(previous.status))return send(res,202,{ok:true,duplicate:true,runId:previous.id,run:previous});}
    action??={type:'package-confirm',key,status:'queued',createdAt:now()};if(!state.demoActionRequests.includes(action))state.demoActionRequests.unshift(action);action.status='queued';await persist();
    try{const run=await demoWorkflowRunner.start({type:'package_confirm_demo',shopIds:[suggestion.shopId],steps:['Xác minh shop và gợi ý kiện','Xác nhận nhóm kiện','Đối chiếu tracking và các Order ID'],execute:async({shopId,profileId})=>{action.status='running';action.startedAt=now();await persist();const result=await demoBrowserControlAdapter.performAction({profileId,shopId,action:'confirm-package',payload:{suggestionId}});const remote=await sellerCenterDemo.readAllOrders({shopId});mergeSellerCenterOrders({orders:state.orders,shops:state.shops,shopId,remoteOrders:remote,createId:id,now});action.status='confirmed';action.completedAt=now();audit('Xác nhận kiện chung simulator',`${shopId} · ${result.orderIds.join(', ')}`);await persist();return result;}});action.runId=run.id;if(action.status!=='confirmed')action.status='running';await persist();return send(res,202,{ok:true,runId:run.id,run});}
    catch(error){action.status='needs_review';action.lastError=String(error?.message||error).replace(/[\r\n\t]/g,' ').slice(0,240);await persist();return send(res,503,{error:'Không xác định được trạng thái xác nhận kiện; kiểm tra simulator trước khi thao tác lại.'});}
  }
  const demoLabelMatch=pathname.match(/^\/api\/demo\/orders\/([^/]+)\/label$/);
  if(req.method==='POST'&&demoLabelMatch){
    const body=await bodyJson(req);if(body.confirm!==true)return send(res,422,{error:'Cần xác nhận tạo Label giả lập.'});
    const order=state.orders.find(item=>item.id===decodeURIComponent(demoLabelMatch[1])&&!item.manualImport);if(!order)return send(res,404,{error:'Không tìm thấy đơn simulator đã đồng bộ.'});
    const existing=(await sellerCenterDemo.snapshot()).labels.find(label=>label.shopId===order.shopId&&label.orderIds.includes(order.orderId));
    if(existing){const stored=await sellerCenterDemo.getLabel(existing.id);if(stored){manualLabelData.set(stored.id,{bytes:stored.bytes,mimeType:stored.mimeType,expiresAt:Date.now()+24*60*60_000});let record=state.labelFiles.find(label=>label.id===stored.id);if(!record){record={id:stored.id,orderKey:'',orderKeys:stored.orderIds.map(orderId=>state.orders.find(item=>item.shopId===stored.shopId&&item.orderId===orderId)?.id).filter(Boolean),shopId:stored.shopId,orderId:stored.packageId||stored.orderIds[0],orderIds:stored.orderIds,packageId:stored.packageId,tracking:stored.tracking,filename:stored.filename,at:stored.createdAt,source:'seller-center-demo',driveStatus:stored.driveStatus||'pending',driveUrl:stored.driveFile?.url||'',driveFileId:stored.driveFile?.id||'',driveUploadKey:labelDriveIdempotencyKey(stored.id)};state.labelFiles.unshift(record);}await persist();return send(res,200,{ok:true,duplicate:true,label:record});}}
    const key=`label:${order.shopId}:${order.packageId||order.orderId}`;state.demoActionRequests??=[];let action=state.demoActionRequests.find(item=>item.key===key);
    if(action?.runId){const previous=demoWorkflowRunner.get(action.runId);if(previous&&!['completed','error','stopped'].includes(previous.status))return send(res,202,{ok:true,duplicate:true,runId:previous.id,run:previous});}
    action??={type:'label-create',key,shopId:order.shopId,orderId:order.orderId,packageId:order.packageId||'',status:'queued',createdAt:now()};if(!state.demoActionRequests.includes(action))state.demoActionRequests.unshift(action);action.status='queued';await persist();
    try{const run=await demoWorkflowRunner.start({type:'label_create_demo',shopIds:[order.shopId],steps:['Xác minh shop và đơn/kiện','Tạo Label PDF simulator','Lưu quan hệ Label, tracking và Order ID'],execute:async({shopId,profileId})=>{action.status='running';action.startedAt=now();await persist();const created=await demoBrowserControlAdapter.performAction({profileId,shopId,action:'create-label',payload:{orderId:order.orderId,packageId:order.packageId||''}});const stored=await sellerCenterDemo.getLabel(created.id);if(!stored?.bytes)throw new Error('Simulator tạo Label nhưng không trả file để lưu.');manualLabelData.set(stored.id,{bytes:stored.bytes,mimeType:stored.mimeType,expiresAt:Date.now()+24*60*60_000});const orderKeys=stored.orderIds.map(orderId=>state.orders.find(item=>item.shopId===shopId&&item.orderId===orderId)?.id).filter(Boolean);const record={id:stored.id,orderKey:'',orderKeys,shopId,orderId:stored.packageId||stored.orderIds[0],orderIds:stored.orderIds,packageId:stored.packageId,tracking:stored.tracking,filename:stored.filename,at:stored.createdAt,source:'seller-center-demo',driveStatus:'pending',driveUrl:'',driveFileId:'',driveUploadKey:labelDriveIdempotencyKey(stored.id)};const index=state.labelFiles.findIndex(item=>item.id===stored.id);if(index>=0)state.labelFiles[index]={...state.labelFiles[index],...record};else state.labelFiles.unshift(record);for(const item of state.orders.filter(entry=>orderKeys.includes(entry.id))){item.labelId=stored.id;item.labelDownloadUrl=`/api/labels/${encodeURIComponent(stored.id)}`;item.labelUrl=item.labelDownloadUrl;}action.status='confirmed';action.completedAt=now();action.labelId=stored.id;audit('Tạo Label PDF simulator',`${shopId} · ${stored.orderIds.join(', ')}`);await persist();return {labelId:stored.id,label:record,created:created.duplicate!==true};}});action.runId=run.id;if(action.status!=='confirmed')action.status='running';await persist();return send(res,202,{ok:true,runId:run.id,run});}
    catch(error){action.status='needs_review';action.lastError=String(error?.message||error).replace(/[\r\n\t]/g,' ').slice(0,240);await persist();return send(res,503,{code:'DEMO_LABEL_NEEDS_REVIEW',error:'Không xác định được trạng thái tạo Label simulator; kiểm tra danh sách Label trước khi thử lại.'});}
  }
  if(req.method==='POST'&&pathname==='/api/demo/listings/publish'){
    const body=await bodyJson(req);if(body.confirm!==true)return send(res,422,{error:'Cần xác nhận duyệt và đăng listing simulator.'});
    const product=state.products.find(item=>item.id===String(body.productId||''));if(!product)return send(res,404,{error:'Không tìm thấy sản phẩm.'});
    if(product.status!=='approved'||product.rightsConfirmed!==true)return send(res,409,{error:'Listing cần sản phẩm đã duyệt và xác nhận quyền nội dung.'});
    const shopIds=[...new Set((Array.isArray(body.shopIds)?body.shopIds:[]).map(String))];if(!shopIds.length||shopIds.some(shopId=>!state.shops.some(shop=>shop.id===shopId&&shop.state!=='removed')))return send(res,422,{error:'Chọn shop đích còn hoạt động.'});
    const snapshot=await sellerCenterDemo.snapshot();product.listingByShop??={};const pending=[];
    for(const shopId of shopIds){const remote=snapshot.listings.find(item=>item.productId===product.id&&item.shopId===shopId);if(remote){product.listingByShop[shopId]={...(product.listingByShop[shopId]||{}),status:remote.status,listingId:remote.listingId,url:remote.url,publishedAt:remote.confirmedAt,title:remote.title,price:remote.price,skuLimit:remote.skuLimit};}else pending.push(shopId);}
    if(!pending.length){product.listingStatus='published_demo';await persist();return send(res,200,{ok:true,duplicate:true,productId:product.id,listingByShop:product.listingByShop});}
    const requestId=String(body.requestId||'').trim().slice(0,160);if(!requestId)return send(res,422,{error:'Thiếu mã yêu cầu chống đăng trùng. Hãy tải lại sản phẩm rồi xác nhận lại.'});
    state.demoActionRequests??=[];let action=state.demoActionRequests.find(item=>item.requestId===requestId);
    if(action&&action.productId!==product.id)return send(res,409,{error:'Mã yêu cầu đã được dùng cho sản phẩm khác.'});
    if(action?.runId){const previous=demoWorkflowRunner.get(action.runId);if(previous&&!['completed','error','stopped'].includes(previous.status))return send(res,202,{ok:true,duplicate:true,runId:previous.id,run:previous});}
    if(['needs_review','running','confirmed'].includes(action?.status)&&pending.some(shopId=>action.shopIds?.includes(shopId)))return send(res,409,{code:'LISTING_NEEDS_REVIEW',error:'Một lần đăng trước chưa được xác nhận đầy đủ. Kiểm tra kết quả trong simulator trước khi tạo yêu cầu mới.'});
    action??={type:'listing-publish',requestId,productId:product.id,status:'queued',createdAt:now()};if(!state.demoActionRequests.includes(action))state.demoActionRequests.unshift(action);action.shopIds=[...new Set([...(action.shopIds||[]),...pending])];action.status='queued';action.updatedAt=now();await persist();
    try{const run=await demoWorkflowRunner.start({type:'listing_publish_demo',shopIds:pending,steps:['Xác minh shop đích','Điền title, giá và giới hạn SKU','Xác nhận listing trong simulator','Lưu ID và URL kết quả'],execute:async({shopId,profileId})=>{action.currentShopId=shopId;action.status='running';await persist();const config=product.listingByShop?.[shopId]||{};const listing={title:config.title||product.listingTitle||product.titleTikTok||product.etsyTitle||product.name,price:config.price||product.targetPrice,skuLimit:config.skuLimit||product.skuLimit||5};const result=await demoBrowserControlAdapter.performAction({profileId,shopId,action:'publish-listing',payload:{product,listing,confirm:true}});product.listingByShop??={};product.listingByShop[shopId]={...config,status:result.status,listingId:result.listingId,url:result.url,publishedAt:result.confirmedAt,title:result.title,price:result.price,skuLimit:result.skuLimit};product.listingStatus='published_demo';action.completedShopIds=[...new Set([...(action.completedShopIds||[]),shopId])];action.status=action.shopIds.every(id=>action.completedShopIds.includes(id))?'confirmed':'running';if(action.status==='confirmed')action.completedAt=now();audit('Đăng listing simulator',`${shopId} · ${product.id} · ${result.listingId}`);await persist();return result;}});action.runId=run.id;if(action.status!=='confirmed')action.status='running';await persist();return send(res,202,{ok:true,runId:run.id,run});}
    catch(error){action.status='needs_review';action.lastError=String(error?.message||error).replace(/[\r\n\t]/g,' ').slice(0,240);await persist();return send(res,503,{code:'LISTING_NEEDS_REVIEW',error:'Không xác định được trạng thái listing simulator; không tự đăng lại. Hãy kiểm tra simulator.'});}
  }
  if(req.method==='POST'&&pathname==='/api/sheets/preview'){const body=await bodyJson(req);const shopId=String(body.shopId||'all');if(shopId!=='all'&&!state.shops.some(shop=>shop.id===shopId))return send(res,422,{error:'Shop lọc không tồn tại.'});return send(res,200,buildSheetPreview(shopId));}
  if(req.method==='POST'&&pathname==='/api/sheets/export-preview'){
    const body=await bodyJson(req);const shopId=String(body.shopId||'all');if(shopId!=='all'&&!state.shops.some(shop=>shop.id===shopId))return send(res,422,{error:'Shop lọc không tồn tại.'});
    try{const preview=buildSheetPreview(shopId);const workbook=exportMappedSheetWorkbook(preview);const filename=`shopflow-${String(state.settings.sheetTab||'#Order_T12').replace(/[^\p{L}\p{N}_-]+/gu,'-').slice(0,40)}-preview.xlsx`;res.writeHead(200,{'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','content-length':workbook.length,'content-disposition':`attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,'cache-control':'no-store'});return res.end(workbook);}catch(error){return send(res,422,{error:error.message});}
  }
  if(req.method==='POST'&&pathname==='/api/drive/labels/preview'){
    const body=await bodyJson(req);const label=state.labelFiles.find(item=>item.id===String(body.labelId||''));if(!label)return send(res,404,{error:'Không tìm thấy Label trong ShopFlow.'});
    const bytes=liveManualLabelData(label.id)?.bytes;
    const folderId=String(state.settings.driveFolderUrl||'').match(/\/folders\/([A-Za-z0-9_-]+)/)?.[1]||googleAdapter.config().driveFolderId;if(!folderId)return send(res,422,{code:'DRIVE_FOLDER_REQUIRED',error:'Cấu hình thư mục Google Drive trước khi preview.'});
    const idempotencyKey=label.driveUploadKey||labelDriveIdempotencyKey(label.id);
    try{const result=await googleAdapter.previewLabelUpload({name:label.filename,folderId,idempotencyKey});if(label.driveFileId&&!result.alreadyUploaded&&result.canUpload){result.canUpload=false;result.blockedReason='DRIVE_LABEL_KEY_NOT_FOUND';result.existingFile={id:String(label.driveFileId),name:String(label.filename||''),url:String(label.driveUrl||('https://drive.google.com/file/d/'+encodeURIComponent(label.driveFileId)+'/view')),mimeType:'',parents:[]};}if(!bytes&&!label.driveFileId&&!result.alreadyUploaded&&result.canUpload){result.canUpload=false;result.blockedReason='LABEL_BYTES_EXPIRED';}const previewId=id('drive-preview');driveUploadPreviews.set(previewId,{labelId:label.id,folderId,idempotencyKey,createdAt:Date.now(),result});while(driveUploadPreviews.size>50)driveUploadPreviews.delete(driveUploadPreviews.keys().next().value);return send(res,200,{previewId,...result});}
    catch(error){googleAdapter.recordError(error);return send(res,error.status||503,{code:error.code||'DRIVE_LABEL_PREVIEW_FAILED',error:error.message,details:error.details||null});}
  }
  if(req.method==='POST'&&pathname==='/api/drive/labels/upload'){
    const body=await bodyJson(req);if(body.confirm!==true)return send(res,422,{error:'Cần xác nhận upload sau khi xem preview.'});const preview=driveUploadPreviews.get(String(body.previewId||''));if(!preview||Date.now()-preview.createdAt>10*60_000)return send(res,410,{error:'Preview Drive hết hạn; hãy chạy preview lại.'});
    const selectedFolderId=String(state.settings.driveFolderUrl||'').match(/\/folders\/([A-Za-z0-9_-]+)/)?.[1]||googleAdapter.config().driveFolderId;if(!selectedFolderId||selectedFolderId!==preview.folderId)return send(res,409,{code:'DRIVE_LABEL_FOLDER_CHANGED',error:'Folder Drive changed after preview. Preview the currently selected folder again before continuing.',previewFolderId:preview.folderId,selectedFolderId:selectedFolderId||''});
    const label=state.labelFiles.find(item=>item.id===preview.labelId);if(!label)return send(res,404,{error:'Label không còn trong ShopFlow.'});if(preview.result.alreadyUploaded&&preview.result.existingFile){label.driveFileId=String(preview.result.existingFile.id);label.driveUrl=String(preview.result.existingFile.url||('https://drive.google.com/file/d/'+encodeURIComponent(label.driveFileId)+'/view'));label.driveFolderId=preview.folderId;label.driveStatus='recovery_pending';label.driveUploadKey=preview.idempotencyKey;label.driveUpload={...(label.driveUpload||{}),state:'recovery_pending',idempotencyKey:preview.idempotencyKey,fileId:label.driveFileId,url:label.driveUrl};}if(preview.result.blockedReason==='DRIVE_LABEL_WRONG_FOLDER')return send(res,409,{code:'DRIVE_LABEL_WRONG_FOLDER',error:'Label cùng khóa đang ở thư mục Drive khác; nhân viên cần xử lý. ShopFlow không di chuyển hoặc sao chép file.',requestedFolderId:preview.folderId,existingFile:preview.result.existingFile});if(preview.result.blockedReason==='DRIVE_LABEL_KEY_NOT_FOUND')return send(res,409,{code:'DRIVE_LABEL_KEY_NOT_FOUND',error:'ShopFlow còn file ID cũ nhưng Drive không tìm thấy file theo idempotency key. Nhân viên cần kiểm tra vị trí file trước khi tiếp tục.',requestedFolderId:preview.folderId,existingFile:preview.result.existingFile});if(preview.result.blockedReason==='DRIVE_LABEL_PARENT_UNKNOWN')return send(res,409,{code:'DRIVE_LABEL_PARENT_UNKNOWN',error:'Drive không trả thông tin thư mục của Label; nhân viên cần kiểm tra trước khi tiếp tục.',requestedFolderId:preview.folderId,existingFile:preview.result.existingFile});if(preview.result.blockedReason==='LABEL_BYTES_EXPIRED')return send(res,410,{code:'LABEL_BYTES_EXPIRED',error:'Không tìm thấy Label đã lưu trên Drive theo khóa khôi phục và bytes cục bộ đã hết hạn; tải Label lên lại trước khi thử.'});if(!preview.result.canUpload)return send(res,409,{code:'DRIVE_LABEL_COLLISION',error:'Drive có file cùng tên không thuộc khóa khôi phục này; đổi tên hoặc xử lý file cũ trước.',nameCollisions:preview.result.nameCollisions||[]});
    let bytes=liveManualLabelData(label.id)?.bytes;if(!bytes&&label.source==='seller-center-demo'){const stored=await sellerCenterDemo.getLabel(label.id);if(stored?.bytes){bytes=stored.bytes;manualLabelData.set(label.id,{bytes,mimeType:stored.mimeType,expiresAt:Date.now()+24*60*60_000});}}
    try{const result=await labelUploadCoordinator.upload({label,bytes,mimeType:liveManualLabelData(label.id)?.mimeType||'application/pdf',folderId:preview.folderId});driveUploadPreviews.delete(String(body.previewId));await persist();return send(res,200,{ok:true,label:{id:label.id,filename:label.filename,driveFileId:result.id,driveUrl:result.url,driveStatus:label.driveStatus},duplicate:result.duplicate===true});}
    catch(error){try{await persist();}catch{}return send(res,error.status||503,{code:error.code||'DRIVE_LABEL_RECOVERY_PENDING',error:error.message,driveFileId:error.driveFileId||label.driveFileId||'',driveUrl:label.driveUrl||'',driveStatus:label.driveStatus||'pending',retryable:true});}
  }
  if(req.method==='POST'&&pathname==='/api/adspower/config'){
    const body=await bodyJson(req);const mode=String(body.mode||'manual');if(!['manual','adspower_api'].includes(mode))return send(res,422,{error:'Chế độ AdsPower không hợp lệ.'});
    if(state.adsPower.jobs.some(job=>['queued','opening','waiting_staff','paused','closing','close_error'].includes(job.status)))return send(res,409,{error:'Kết thúc các job AdsPower đang hoạt động trước khi đổi cấu hình.'});
    let apiBase;try{apiBase=normalizeAdsPowerApiBase(String(body.apiBase||ADSPOWER_DEFAULT_BASE).trim());}catch{return send(res,422,{error:'Nhập địa chỉ Local API gồm HTTP và cổng, không kèm đường dẫn.'});}
    state.adsPower.mode=mode;state.adsPower.apiBase=apiBase;audit('Cập nhật AdsPower',`mode=${mode}`);await persist();return send(res,200,{ok:true,mode,apiBase:mode==='manual'?'':apiBase});
  }
  if(req.method==='POST'&&pathname==='/api/adspower/check'){
    if (!['127.0.0.1','localhost','[::1]'].includes(url.hostname) || req.headers.origin!==url.origin
        || req.headers['sec-fetch-site']==='cross-site' || !String(req.headers['content-type']||'').startsWith('application/json')) {
      return send(res,403,{error:'Kiểm tra AdsPower từ cửa sổ ShopFlow trên máy này.'});
    }
    try {
      const body=await bodyJson(req,4000);
      const input=adsPowerSetupInput({apiBase:body?.apiBase??state.adsPower.apiBase,apiKey:body?.apiKey??''});
      return send(res,200,await adspowerAdapter.checkConnection(input));
    } catch(error) {
      return send(res,error.status||422,{error:error.status?error.message:'Không thể kiểm tra AdsPower Local API.'});
    }
  }
  if(req.method==='GET'&&pathname==='/api/profiles')return send(res,200,{mode:state.adsPower.mode,profiles:state.adsPower.profiles.map(profile=>({...profile,available:profile.available!==false}))});
  if(req.method==='POST'&&pathname==='/api/profiles/refresh'){
    if(state.adsPower.mode!=='adspower_api')return send(res,200,{mode:'manual',apiCalled:false,empty:state.adsPower.profiles.length===0,profiles:state.adsPower.profiles.map(profile=>({...profile,available:true})),message:'Chế độ thủ công: không gọi AdsPower Local API.'});
    try {
      const listed=await adspowerAdapter.listProfiles();
      const prior=new Map(state.adsPower.profiles.map(profile=>[profile.id,profile]));
      const found=new Set(listed.map(profile=>profile.id));
      const available=listed.map(profile=>({shopId:'',platform:'',region:'',manualStatus:'ready',...prior.get(profile.id),...profile,available:true}));
      const retained=[...prior.values()].filter(profile=>!found.has(profile.id)).map(profile=>({...profile,available:false}));
      state.adsPower.profiles=[...available,...retained];
      await persist();
      return send(res,200,{mode:'adspower_api',apiCalled:true,empty:!listed.length,profiles:state.adsPower.profiles,
        message:`Đã tải ${listed.length} Profile từ AdsPower.${retained.length?` Giữ liên kết của ${retained.length} Profile chưa thấy trên máy này.`:''}`});
    } catch(error) {
      return send(res,503,{mode:'adspower_api',apiCalled:true,error:error.message,code:error.code||'ADSPOWER_REFRESH_FAILED',
        reachable:error.reachable===true,profiles:state.adsPower.profiles.map(profile=>({...profile,available:false}))});
    }
  }
  if(req.method==='POST'&&pathname==='/api/profiles/link'){
    const body=await bodyJson(req);const profileId=String(body.id||'').trim(),shopId=String(body.shopId||'').trim(),platform=String(body.platform||'').trim(),region=String(body.region||'').trim().toUpperCase();if(!profileId||!state.shops.some(shop=>shop.id===shopId&&shop.state!=='removed')||!SUPPORTED_PROFILE_PLATFORMS.has(platform)||!region)return send(res,422,{error:'Chọn profile, shop còn hoạt động, nền tảng và thị trường/region.'});
    const linkedShop=state.shops.find(shop=>shop.id===shopId&&shop.state!=='removed');if(platform==='TikTok Shop'&&region!==String(linkedShop.market||'').trim().toUpperCase())return send(res,422,{error:'Region phải khớp thị trường của Shop đã chọn.'});
    let profile=state.adsPower.profiles.find(item=>item.id===profileId);if(!profile){profile={id:profileId,available:true,manualStatus:'ready'};state.adsPower.profiles.push(profile);}profile.name=String(body.name||profile.name||profileId).slice(0,120);profile.shopId=shopId;profile.platform=platform;profile.region=region;profile.manualStatus=profile.manualStatus||'ready';audit('Liên kết profile AdsPower',`${profileId} → ${shopId} · ${platform}/${region}`);await persist();return send(res,200,{ok:true,profile});
  }
  if(req.method==='POST'&&pathname==='/api/profiles/login-status'){
    const body=await bodyJson(req);const profile=state.adsPower.profiles.find(item=>item.id===String(body.id||''));if(!profile)return send(res,404,{error:'Không tìm thấy profile.'});if(!['ready','needs_login'].includes(String(body.status)))return send(res,422,{error:'Trạng thái đăng nhập không hợp lệ.'});profile.manualStatus=String(body.status);audit('Cập nhật trạng thái profile',`${profile.id} · ${profile.manualStatus}`);await persist();return send(res,200,{ok:true,profile});
  }
  if(req.method==='POST'&&pathname==='/api/jobs'){
    const body=await bodyJson(req);try{const result=await jobCoordinator.start(body);audit('Tạo lượt job AdsPower',`${result.jobs.length} profile · ${result.jobs[0]?.type||''}`);await persist();return send(res,202,{ok:true,...result});}catch(error){return send(res,409,{error:error.message});}
  }
  const jobActionMatch=pathname.match(/^\/api\/jobs\/([^/]+)\/(record|shop-mismatch|pause|stop|retry)$/);
  if(req.method==='POST'&&jobActionMatch){const jobId=decodeURIComponent(jobActionMatch[1]),action=jobActionMatch[2],body=await bodyJson(req);try{let result;if(action==='record')result=await jobCoordinator.record(jobId,body);else if(action==='shop-mismatch')result=await jobCoordinator.reportShopMismatch(jobId);else if(action==='pause')result=await jobCoordinator.pause(jobId);else if(action==='stop')result=await jobCoordinator.stop(jobId,{immediate:body.immediate===true});else result=await jobCoordinator.retry(jobId);return send(res,200,{ok:true,job:result});}catch(error){return send(res,409,{error:error.message});}}
  const stopRunMatch=pathname.match(/^\/api\/runs\/([^/]+)\/stop$/);
  if(req.method==='POST'&&stopRunMatch){try{const result=await jobCoordinator.stopRun(decodeURIComponent(stopRunMatch[1]));return send(res,200,result);}catch(error){return send(res,404,{error:error.message});}}
  if(req.method==='POST'&&pathname==='/api/jobs/export-pending'){
    const rows=[['Run ID','Job ID','Profile','Shop','Type','Status','Processed','Success','Errors','Skipped','Error']];for(const job of state.adsPower.jobs){const summary=jobCoordinator.summarize(job);rows.push([job.runId,job.id,job.profileName,job.shopId,job.type,job.status,summary.processed,summary.success,summary.errors,summary.skipped,job.error||job.closeError||'']);}
    const csv=rows.map(row=>row.map(value=>`"${String(value??'').replaceAll('"','""')}"`).join(',')).join('\r\n');const data=Buffer.from(`\uFEFF${csv}`);res.writeHead(200,{'content-type':'text/csv; charset=utf-8','content-length':data.length,'content-disposition':'attachment; filename="shopflow-pending.csv"','cache-control':'no-store'});return res.end(data);
  }
  if(req.method==='POST'&&pathname==='/api/orders/import/inspect'){
    const body=await bodyJson(req,14_000_000);
    try{
      const file=parseOrderImportFile(body.filename,body.contentBase64);
      const previewId=id('preview');
      const displayFilename=`seller-center-orders.${file.filename.split('.').at(-1).toLowerCase()}`;
      const digest=createHash('sha256').update(Buffer.from(body.contentBase64,'base64')).digest('hex');
      importPreviews.set(previewId,{...file,displayFilename,digest,createdAt:Date.now()});
      while(importPreviews.size>10)importPreviews.delete(importPreviews.keys().next().value);
      return send(res,200,{previewId,filename:displayFilename,headers:file.headers,rowCount:file.rows.length,expiresInMinutes:30,privacy:'Nội dung buyer chỉ được giữ trong bộ nhớ tạm để preview và xuất file.'});
    }catch(error){return send(res,422,{error:error.message});}
  }
  if(req.method==='POST'&&pathname==='/api/orders/import/preview'){
    const body=await bodyJson(req);const preview=importPreviews.get(String(body.previewId||''));
    if(!preview||Date.now()-preview.createdAt>30*60_000)return send(res,410,{error:'Bản đọc file đã hết hạn. Tải file và inspect lại.'});
    if(!state.shops.some(shop=>shop.id===String(body.shopId||'')&&shop.state!=='removed'))return send(res,422,{error:'Chọn shop liên kết với file đơn.'});
    let mapping;try{mapping=normalizeImportMapping(preview.headers,{...(body.mapping||{}),confirmFallbackKey:body.confirmFallbackKey===true});}catch(error){return send(res,422,{error:error.message});}
    delete preview.prepared;
    const prepared=[];const seen=new Set();const known=new Set(state.orders.flatMap(order=>order.items.map(item=>item.importKey).filter(Boolean)));
    const dateColumnIndex=mapping.placedAt?preview.headers.indexOf(mapping.placedAt):-1;
    const dateCellErrors=new Map((preview.dateErrors||[]).filter(cell=>cell.columnIndex===dateColumnIndex).map(cell=>[cell.rowIndex,cell]));
    const dateCells=new Set((preview.dateCells||[]).filter(cell=>cell.columnIndex===dateColumnIndex).map(cell=>cell.rowIndex));
    const dateIssues=[];
    for(let rowIndex=0;rowIndex<preview.rows.length;rowIndex++){
      const row=preview.rows[rowIndex];
      const values=Object.fromEntries(IMPORT_FIELDS.map(field=>[field,importValue(row,mapping,field)]));
      if(!values.orderId)continue;
      if(dateColumnIndex>=0){
        const sourceRow=preview.sourceRows?.[rowIndex]||rowIndex+2;
        if(dateCellErrors.has(rowIndex))dateIssues.push({row:sourceRow,header:mapping.placedAt});
        else{
          const parsedDate=parseStrictImportDate(values.placedAt,dateCells.has(rowIndex));
          if(parsedDate.error)dateIssues.push({row:sourceRow,header:mapping.placedAt});
          else values.placedAt=parsedDate.value;
        }
      }
      if(!mapping.lineItemId){values.lineItemId=normalizedSourceKey(String(body.shopId),values,mapping);}
      const key=normalizedSourceKey(String(body.shopId),values,mapping);
      const duplicate=known.has(key)||seen.has(key);seen.add(key);
      prepared.push({values,importKey:key,duplicate});
    }
    if(dateIssues.length){
      const locations=dateIssues.slice(0,20).map(issue=>`dòng ${issue.row}, header "${issue.header}"`).join('; ');
      const remainder=dateIssues.length>20?`; và ${dateIssues.length-20} ô khác`:'';
      return send(res,422,{error:`Ngày đặt không hợp lệ hoặc mơ hồ tại ${locations}${remainder}. Sửa thành YYYY-MM-DD hoặc ISO 8601 có múi giờ (YYYY-MM-DDTHH:mm:ssZ / ±HH:mm).` ,dateErrors:dateIssues.slice(0,100)});
    }
    preview.prepared=prepared;preview.mapping=mapping;preview.shopId=String(body.shopId);preview.mappingMode=mapping.lineItemId?'source_line_id':'confirmed_composite_key';
    return send(res,200,{previewId:body.previewId,filename:preview.displayFilename,shopId:preview.shopId,totalRows:preview.rows.length,validRows:prepared.length,newRows:prepared.filter(item=>!item.duplicate).length,duplicateRows:prepared.filter(item=>item.duplicate).length,mappingMode:preview.mappingMode,headers:preview.headers,rows:safeImportPreview(prepared.map(item=>({...item,...item.values}))),requiresConfirm:true});
  }
  if(req.method==='POST'&&pathname==='/api/orders/import/confirm'){
    const body=await bodyJson(req);const preview=importPreviews.get(String(body.previewId||''));
    if(!preview?.prepared||Date.now()-preview.createdAt>30*60_000)return send(res,410,{error:'Bản preview không còn hiệu lực. Hãy inspect và preview lại file.'});
    if(body.confirm!==true)return send(res,422,{error:'Xác nhận rõ số dòng và mapping trước khi ghi dữ liệu local.'});
    const shop=state.shops.find(item=>item.id===preview.shopId);if(!shop)return send(res,409,{error:'Shop của bản preview không còn trong workspace.'});
    const importedKeys=new Set(state.orders.flatMap(order=>order.items.map(item=>item.importKey).filter(Boolean)));
    let importedRows=0,duplicateRows=0;
    for(const entry of preview.prepared){
      const v=entry.values;const orderId=String(v.orderId).slice(0,120);if(!orderId)continue;
      const tracking=String(v.tracking||'').slice(0,160);
      let order=state.orders.find(item=>item.manualImport&&item.orderId===orderId&&item.shopId===preview.shopId);
      const recipient={name:v.recipientName,phone:v.recipientPhone,address:v.recipientAddress,address2:v.recipientAddress2,city:v.city,state:v.state,postalCode:v.postalCode,country:v.country,email:v.email};
      const buyerData={recipient,note:String(v.note||'')};
      const hasBuyerData=Object.values(recipient).some(value=>String(value||'').trim())||Boolean(buyerData.note.trim());
      if(importedKeys.has(entry.importKey)){
        duplicateRows++;
        if(order&&hasBuyerData)manualBuyerData.set(order.id,{...buyerData,expiresAt:Date.now()+30*60_000});
        continue;
      }
      if(!order){
        const placedAt=v.placedAt||'';
        order={id:id('ord'),orderId,shopId:preview.shopId,shopName:shop.name,placedAt,status:'new',statusLabel:'Đơn mới',owner:'Chưa phân công',priority:'normal',packageId:tracking?`manual-${createHash('sha1').update(`${preview.shopId}:${tracking}`).digest('hex').slice(0,12)}`:null,tracking,items:[],recipient:{masked:true},note:'',manualImport:true,sourceImportDigest:preview.digest,createdAt:now()};
        state.orders.unshift(order);
      }
      if(hasBuyerData)manualBuyerData.set(order.id,{...buyerData,expiresAt:Date.now()+30*60_000});
      order.tracking=order.tracking||tracking;
      order.items.push({lineId:String(v.lineItemId||entry.importKey).slice(0,160),importKey:entry.importKey,sku:String(v.sku||'').slice(0,120),product:String(v.product||'Chưa có tên sản phẩm').slice(0,300),variant:String(v.variant||'').slice(0,160),quantity:String(v.quantity||'1').slice(0,40),unitPrice:String(v.unitPrice||'').slice(0,80),productUrl:String(v.productUrl||'').slice(0,1000),image:'',labelUrl:'',source:'manual_import'});
      importedKeys.add(entry.importKey);importedRows++;
    }
    const record={id:id('imp'),digest:preview.digest,shopId:preview.shopId,rows:preview.rows.length,importedRows,duplicateRows,mappingMode:preview.mappingMode,at:now()};
    state.orderImports.unshift(record);
    audit('Import đơn thủ công',`${importedRows} dòng đã thêm · ${duplicateRows} dòng trùng được bỏ qua.`);
    await persist();importPreviews.delete(String(body.previewId));
    return send(res,200,{ok:true,import:record,previewRequired:false});
  }
  if(req.method==='POST'&&pathname==='/api/labels/manual'){
    const body=await bodyJson(req,28_000_000);const orderKey=String(body.orderKey||'').trim();const orderId=String(body.orderId||'').trim();const shopId=String(body.shopId||'').trim();const tracking=String(body.tracking||'').trim().slice(0,160);
    const content=Buffer.from(String(body.contentBase64||''),'base64');if(!content.length||content.length>20_000_000)return send(res,413,{error:'Label rỗng hoặc vượt quá 20 MB.'});
    let attached;try{attached=attachOrderLabelFile({orders:state.orders,labels:state.labelFiles,manualLabelData,shopId,orderKey,orderId,tracking,confirmTracking:body.confirmTracking===true,filename:body.filename,bytes:content,labelId:id('label'),at:now()});}catch(error){return send(res,error.status||422,{code:error.code||'ORDER_LABEL_ATTACH_FAILED',error:error.message});}
    const {label}=attached;
    audit('Gắn Label theo Order ID','Label đã chọn trong giao diện ShopFlow; file tạm trên máy, Drive cần preview và xác nhận.');await persist();
    return send(res,attached.reused?200:201,{ok:true,reused:attached.reused,label:{id:label.id,orderKey:label.orderKey,shopId:label.shopId,filename:label.filename,orderId:label.orderId,tracking:label.tracking,storage:'memory-only',driveStatus:label.driveStatus}});
  }  const labelDownload=pathname.match(/^\/api\/labels\/([^/]+)$/);
  if(req.method==='GET'&&labelDownload){const labelId=decodeURIComponent(labelDownload[1]);const label=state.labelFiles.find(item=>item.id===labelId);const stored=liveManualLabelData(labelId);if(!label||!stored)return sendText(res,404,'Label trong bộ nhớ tạm đã hết hạn; nhân viên cần tải lên lại.');const file=stored.bytes;res.writeHead(200,{'content-type':stored.mimeType,'content-length':file.length,'content-disposition':`attachment; filename="${label.filename.replaceAll('"','')}"`,'cache-control':'private, no-store','x-content-type-options':'nosniff'});return res.end(file);}
  const mediaFile=pathname.match(/^\/media\/([a-z0-9-]+-(?:original|square)\.(?:png|jpg|webp))$/i);if(req.method==='GET'&&mediaFile){try{const file=await readFile(path.join(MEDIA_DIR,mediaFile[1]));const ext=path.extname(mediaFile[1]).toLowerCase();const type={'.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp'}[ext];res.writeHead(200,{'content-type':type,'content-length':file.length,'cache-control':'private, max-age=3600','x-content-type-options':'nosniff'});return res.end(file);}catch{return sendText(res,404,'Không tìm thấy ảnh.');}}
  if(req.method==='POST'&&pathname==='/api/products/search')return send(res,409,{code:'PLATFORM_SEARCH_DISABLED',error:'App không gọi Etsy API hoặc scrape. Nhập link và dữ liệu bạn được phép sử dụng, rồi lưu ứng viên thủ công.'});
  if(req.method==='POST'&&pathname==='/api/products/generate-copy'){
    const body=await bodyJson(req);const product=state.products.find(p=>p.id===String(body.productId||''));
    if(product?.sourceType==='etsy'||String(body.sourceType||'').toLowerCase()==='etsy'||/(^|\.)etsy\.com$/i.test((()=>{try{return new URL(String(product?.sourceUrl||body.sourceUrl||'')).hostname;}catch{return '';}})()))return send(res,409,{code:'ETSY_AI_INPUT_LOCKED',error:'Không gửi nội dung Etsy vào AI khi chưa xác nhận quyền sử dụng phù hợp. Hãy soạn bản nháp thủ công.'});
    const sourceTitle=String(body.sourceTitle||product?.etsyTitle||product?.name||'').trim();
    const tags=Array.isArray(body.tags)?body.tags:(product?.tags||[]);
    const facts=Array.isArray(body.verifiedFacts)?body.verifiedFacts:(product?.verifiedFacts||[]);
    const exclude=[...state.products.filter(p=>p.id!==String(body.productId||'')).map(p=>p.internalName||p.name),...(Array.isArray(body.excludeNames)?body.excludeNames:[])];
    try{const copy=await copywriterAdapter.generate({sourceTitle,tags,verifiedFacts:facts,market:body.market||product?.market||'US',excludeNames:exclude});return send(res,200,{ok:true,copy});}
    catch(error){const status=error.code==='COPYWRITER_NOT_CONFIGURED'?503:error.message?.startsWith('AI tạo')?422:502;return send(res,status,{code:error.code||'COPYWRITER_FAILED',error:error.message||'Không tạo được nội dung.',integration:copywriterAdapter.status()});}
  }
  if(req.method==='POST'&&pathname==='/api/webhooks/tiktok')return send(res,410,{code:'PLATFORM_WEBHOOK_DISABLED',error:'TikTok webhook intake đã khóa. Nhập file do nhân viên tải từ Seller Center.'});
  const webhookRetry=pathname.match(/^\/api\/webhooks\/([^/]+)\/retry$/);if(req.method==='POST'&&webhookRetry)return send(res,410,{code:'PLATFORM_WEBHOOK_DISABLED',error:'Webhook retry đã khóa; dùng import file thủ công.'});
  if(req.method==='POST'&&pathname==='/api/export'){
    const body=await bodyJson(req);const filters={orderIds:Array.isArray(body.orderIds)?body.orderIds:null,shopId:body.shopId,owner:body.owner,status:body.status,priority:body.priority,from:body.from,to:body.to};const orders=pickOrders(filters);if(!orders.length)return send(res,422,{error:'Không có đơn phù hợp với phạm vi xuất.'});
    const scope=orders.map(o=>o.id).sort().join('|');const hash=createHash('sha256').update(scope).digest('hex');const previous=state.exports.find(x=>x.hash===hash);if(previous&&!body.allowDuplicate)return send(res,409,{error:'Phạm vi này đã xuất trước đó.',previous});
    const workbook=exportWorkbook(withEphemeralBuyerData(orders));const fileName=`orders-${new Date().toISOString().slice(0,10)}-${hash.slice(0,8)}.xlsx`;state.exports.unshift({id:id('exp'),hash,fileName,at:now(),orderIds:orders.map(o=>o.id),rows:orders.reduce((sum,o)=>sum+o.items.length,0),mode:'xlsx-download'});audit('Xuất file Excel',`${orders.length} đơn · ${orders.reduce((sum,o)=>sum+o.items.length,0)} dòng hàng · ${fileName}`);await persist();res.writeHead(200,{'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','content-length':workbook.length,'content-disposition':`attachment; filename="${fileName}"`,'cache-control':'no-store'});return res.end(workbook);
  }
  if(req.method==='POST'&&pathname==='/api/products/export'){
    const body=await bodyJson(req);const ids=Array.isArray(body.productIds)?[...new Set(body.productIds.map(String))]:[];if(!ids.length)return send(res,422,{error:'Chọn ít nhất một sản phẩm đã lưu để xuất.'});if(ids.length>200)return send(res,422,{error:'Mỗi lần xuất tối đa 200 sản phẩm.'});
    const products=ids.map(productId=>state.products.find(product=>product.id===productId)).filter(Boolean);if(products.length!==ids.length)return send(res,404,{error:'Một số sản phẩm đã chọn không còn trong workspace.'});
    const identity=product=>{if(product.etsyListingId)return `listing:${product.etsyListingId}`;try{const url=new URL(product.sourceUrl);return `url:${url.hostname.toLowerCase()}${url.pathname.replace(/\/+$/,'')}`;}catch{return `url:${String(product.sourceUrl||'').trim().toLowerCase()}`;}};
    const identities=products.map(identity);const prior=new Set((state.productExports||[]).flatMap(entry=>entry.identities||[]));const seen=new Set();const duplicates=[];for(let i=0;i<products.length;i++){const key=identities[i];if(seen.has(key)||prior.has(key))duplicates.push({productId:products[i].id,title:products[i].etsyTitle||products[i].name,sourceUrl:products[i].sourceUrl,reason:seen.has(key)?'Lặp trong lựa chọn hiện tại':'Đã xuất trước đây'});seen.add(key);}
    const scopeHash=createHash('sha256').update(ids.slice().sort().join('|')).digest('hex');const previous=(state.productExports||[]).find(entry=>entry.hash===scopeHash);if(previous&&!duplicates.length)duplicates.push({productId:'',title:'Phạm vi sản phẩm này',sourceUrl:'',reason:`Đã xuất lúc ${previous.at}`});if(duplicates.length&&!body.allowDuplicate)return send(res,409,{error:'Có URL/listing ID hoặc phạm vi đã xuất trước đó.',duplicates,previous});
    const workbook=exportIdeaWorkbook(products);const fileName=`idea-nail-${new Date().toISOString().slice(0,10)}-${scopeHash.slice(0,8)}.xlsx`;await writeFile(path.join(EXPORT_DIR,fileName),workbook);state.productExports??=[];state.productExports.unshift({id:id('iex'),hash:scopeHash,fileName,at:now(),productIds:ids,identities,rows:products.length,mode:'xlsx-local'});audit('Xuất sản phẩm đã chọn',`${products.length} dòng · ${fileName} · XLSX local, chưa ghi Google Sheet`);await persist();res.writeHead(200,{'content-type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','content-length':workbook.length,'content-disposition':`attachment; filename="${fileName}"`,'cache-control':'no-store'});return res.end(workbook);
  }
  if(req.method==='POST'&&pathname==='/api/settings'){
    const body=await bodyJson(req);if(body.sheetUrl&&!/^https:\/\/docs\.google\.com\/spreadsheets\/d\//i.test(body.sheetUrl))return send(res,422,{error:'URL cần là Google Sheet HTTPS.'});const targetChanged=(body.sheetUrl&&body.sheetUrl!==state.settings.sheetUrl)||(body.sheetTab&&body.sheetTab!==state.settings.sheetTab)||(body.skuTab&&body.skuTab!==state.settings.skuTab)||(body.ideaTab&&body.ideaTab!==state.settings.ideaTab);const allowed=['sheetUrl','sheetTab','skuTab','ideaTab','driveFolderUrl','mapping','skuLimit','labelPolicy'];for(const key of allowed)if(body[key]!==undefined)state.settings[key]=body[key];if(body.sheetUrl!==undefined||body.driveFolderUrl!==undefined)state.settings.googleResourceOverrides='ui';if(targetChanged){state.settings.headers=[];state.settings.mapping={};state.settings.headersReference=null;state.settings.headerInfo=null;}state.settings.skuLimit=Math.max(1,Math.min(300,Number(state.settings.skuLimit)||100));audit('Cập nhật cấu hình',`Google Sheet: ${state.settings.sheetTab||'chưa chọn tab'}`);await persist();return send(res,200,{ok:true,settings:state.settings});
  }
  if((req.method==='GET'||req.method==='POST')&&pathname==='/api/sku/lookup'){
    const body=req.method==='POST'?await bodyJson(req):{};
    let linkMockup=String(body.linkMockup||url.searchParams.get('linkMockup')||'').trim();
    try{const parsed=new URL(linkMockup);if(parsed.protocol!=='https:'||parsed.username||parsed.password)throw new Error();}
    catch{return send(res,422,{code:'SKU_LINK_REQUIRED',error:'Nhập Link mockup HTTPS chính xác trước khi tra.'});}
    const localMatches=findExactOrderLinkMatches(state.orders,linkMockup);
    if(localMatches.length)return send(res,200,{ok:true,linkMockup,canAllocate:false,requiresOrderHistoryReview:false,orderHistory:{status:'matched',source:'shopflow-orders',coverage:'not_certified',matchCount:localMatches.length,matches:localMatches.slice(0,10)}});
    if(!googleAdapter.status().connected)return send(res,503,{code:'SHEETS_SKU_NOT_CONNECTED',status:'pending',error:'Cần cấu hình, kết nối Google và có quyền đọc tab SKU và đơn hàng.'});
    try{
      const spreadsheetId=spreadsheetIdFromUrl(state.settings.sheetUrl,googleAdapter.config().ordersSpreadsheetId);
      const orderHistory=await googleAdapter.inspectSkuOrderHistory({spreadsheetId,tab:state.settings.sheetTab||googleAdapter.config().orderTab||'#Order_T12',linkMockup});
      if(orderHistory.matchCount)return send(res,200,{ok:true,linkMockup,canAllocate:false,requiresOrderHistoryReview:false,orderHistory:{...orderHistory,matches:orderHistory.matches.slice(0,10)}});
      const mapping=await googleAdapter.inspectSkuMapping({spreadsheetId,tab:state.settings.skuTab||googleAdapter.config().skuTab||'SKU',linkMockup});
      return send(res,200,{ok:true,...mapping,orderHistory:{...orderHistory,status:'needs_employee_review',requiresEmployeeReview:true,coverage:'not_certified',matches:[]},requiresOrderHistoryReview:true,canAllocate:false});
    }catch(error){return send(res,error.status||503,{code:error.code||'SKU_LOOKUP_FAILED',status:'needs_review',error:error.message});}
  }
  if(req.method==='POST'&&pathname==='/api/sku/allocate'){
    const body=await bodyJson(req);
    if(body.confirm!==true||body.mappingConfirmed!==true)return send(res,422,{code:'SKU_MAPPING_CONFIRMATION_REQUIRED',error:'Xác nhận rõ ràng Link mockup này trỏ đúng sản phẩm trước khi ghi tab SKU.'});
    let linkMockup=String(body.linkMockup||'').trim();
    const requestId=String(body.requestId||'').trim().slice(0,160);
    const expectedSku=String(body.expectedSku||'').trim();
    const product=state.products.find(item=>item.id===String(body.productId||''));
    if(!product)return send(res,404,{error:'Không tìm thấy ứng viên sản phẩm.'});
    try{const parsed=new URL(linkMockup);if(parsed.protocol!=='https:'||parsed.username||parsed.password)throw new Error();}
    catch{return send(res,422,{error:'Link mockup phải là URL HTTPS hợp lệ, không chứa thông tin đăng nhập.'});}
    if(!requestId||!/^NAIL\d{8}\.\d+$/.test(expectedSku))return send(res,422,{error:'Cần mã yêu cầu và SKU preview hợp lệ.'});
    if(product.linkMockup&&product.linkMockup!==linkMockup)return send(res,409,{code:'SKU_PRODUCT_MAPPING_CONFLICT',error:'Sản phẩm đã có Link mockup khác; cần nhân viên đối chiếu mapping.'});
    const linkHash=createHash('sha256').update(linkMockup).digest('hex');
    state.skuActions??=[];
    let action=state.skuActions.find(item=>item.requestId===requestId);
    if(action&&(action.linkHash!==linkHash||action.productId!==product.id))return send(res,409,{code:'SKU_REQUEST_KEY_REUSED',error:'Mã yêu cầu đã được dùng cho Link mockup hoặc sản phẩm khác.'});
    if(action?.status==='confirmed')return send(res,200,{ok:true,duplicate:true,sku:action.sku,linkMockup,productId:product.id});
    if(!action){action={requestId,linkHash,productId:product.id,status:'pending',expectedSku,createdAt:now()};state.skuActions.unshift(action);state.skuActions=state.skuActions.slice(0,200);}
    const spreadsheetId=spreadsheetIdFromUrl(state.settings.sheetUrl,googleAdapter.config().ordersSpreadsheetId);
    const orderTab=state.settings.sheetTab||googleAdapter.config().orderTab||'#Order_T12';
    const localMatches=findExactOrderLinkMatches(state.orders,linkMockup);
    if(localMatches.length){
      action.status='blocked_order_history';action.errorCode='SKU_ALREADY_ORDERED';action.lastAttemptAt=now();await persist();
      return send(res,409,{code:'SKU_ALREADY_ORDERED',status:action.status,error:'Link mockup này đã xuất hiện chính xác trong dữ liệu đơn ShopFlow; không cấp SKU mới.',orderHistory:{source:'shopflow-orders',matchCount:localMatches.length,matches:localMatches.slice(0,10)}});
    }
    if(!googleAdapter.status().connected){
      action.status='needs_review';action.errorCode='SHEETS_SKU_NOT_CONNECTED';action.lastAttemptAt=now();await persist();
      return send(res,503,{code:action.errorCode,status:action.status,error:'Cần kết nối Google để đối chiếu lịch sử đơn và tab SKU trước khi ghi.'});
    }
    let orderHistory;
    try{orderHistory=await googleAdapter.inspectSkuOrderHistory({spreadsheetId,tab:orderTab,linkMockup});}
    catch(error){action.status='needs_review';action.errorCode=String(error.code||'SKU_ORDER_HISTORY_UNAVAILABLE');action.lastError=String(error.message||error).replace(/[\r\n\t]/g,' ').slice(0,240);action.lastAttemptAt=now();await persist();return send(res,error.status||503,{code:action.errorCode,status:action.status,error:'Không xác định đủ lịch sử đơn để cấp SKU; nhân viên cần rà soát cấu hình tab đơn hàng.',detail:error.message});}
    if(orderHistory.matchCount){
      action.status='blocked_order_history';action.errorCode='SKU_ALREADY_ORDERED';action.lastAttemptAt=now();action.orderHistoryMatchCount=orderHistory.matchCount;await persist();
      return send(res,409,{code:'SKU_ALREADY_ORDERED',status:action.status,error:'Link mockup này đã xuất hiện chính xác trong tab đơn hàng; không cấp SKU mới.',orderHistory:{source:orderHistory.source,matchCount:orderHistory.matchCount,matches:orderHistory.matches.slice(0,10)}});
    }
    if(body.orderHistoryReviewed!==true){
      action.status='needs_review';action.errorCode='SKU_ORDER_HISTORY_REVIEW_REQUIRED';action.lastAttemptAt=now();action.orderHistoryCoverage='not_certified';await persist();
      return send(res,409,{code:action.errorCode,status:action.status,error:'Phạm vi lịch sử trong tab đơn hàng chưa được xác nhận đầy đủ. Nhân viên cần rà soát lịch sử đơn rồi mới xác nhận cấp SKU.',orderHistory:{source:orderHistory.source,tab:orderHistory.tab,coverage:'not_certified',matchCount:0}});
    }
    action.status='pending';action.expectedSku=expectedSku;action.orderHistoryReviewedAt=now();action.lastAttemptAt=now();await persist();
    try{
      const result=await googleAdapter.appendSkuMapping({spreadsheetId,tab:state.settings.skuTab||googleAdapter.config().skuTab||'SKU',linkMockup,expectedSku,beforeWrite:async()=>{
        const latestLocalMatches=findExactOrderLinkMatches(state.orders,linkMockup);
        if(latestLocalMatches.length){const error=new Error('Link mockup đã xuất hiện trong dữ liệu đơn ShopFlow.');error.code='SKU_ALREADY_ORDERED';error.status=409;throw error;}
        const latest=await googleAdapter.inspectSkuOrderHistory({spreadsheetId,tab:orderTab,linkMockup});
        if(latest.matchCount){const error=new Error('Link mockup đã xuất hiện trong tab đơn hàng.');error.code='SKU_ALREADY_ORDERED';error.status=409;error.matchCount=latest.matchCount;throw error;}
      }});
      action.status='confirmed';action.sku=result.sku;action.row=result.row;action.recovered=result.recovered===true;action.completedAt=now();product.linkMockup=linkMockup;product.skuFromSheet=result.sku;product.skuMappingUpdatedAt=now();
      audit(result.duplicate?'Khôi phục mapping SKU từ tab SKU':'Ghi mapping SKU đã xác nhận',product.id+' · '+result.sku);await persist();return send(res,200,{ok:true,...result,productId:product.id});
    }catch(error){
      action.status=error.code==='SKU_PREVIEW_STALE'?'needs_preview':error.code==='SKU_ALREADY_ORDERED'?'blocked_order_history':'needs_review';
      action.errorCode=String(error.code||'SKU_WRITE_UNCERTAIN');action.lastError=String(error.message||error).replace(/[\r\n\t]/g,' ').slice(0,240);action.lastAttemptAt=now();try{await persist();}catch{}
      return send(res,error.status||503,{code:error.code||'SKU_WRITE_UNCERTAIN',error:error.code==='SKU_ALREADY_ORDERED'?'Link mockup đã xuất hiện trong lịch sử đơn; SKU chưa được ghi.':(error.message||'Trạng thái ghi SKU chưa rõ. Tra lại Link mockup trước khi thử lần nữa.'),status:action.status,retryable:true,linkMockup,orderHistoryMatchCount:error.matchCount||0});
    }
  }  if(req.method==='POST'&&pathname==='/api/sku')return send(res,409,{code:'SKU_WRITE_CONFIRMATION_REQUIRED',error:'Dùng preview tab SKU và xác nhận Link mockup trước khi ghi.'});
  const orderMatch=pathname.match(/^\/api\/orders\/([^/]+)\/status$/);if(req.method==='POST'&&orderMatch){const b=await bodyJson(req);const order=state.orders.find(x=>x.id===orderMatch[1]);if(!order)return send(res,404,{error:'Không tìm thấy đơn.'});const labels={new:'Đơn mới',processing:'Đang xử lý',needs_info:'Thiếu thông tin',shipped:'Đã gửi hàng',cancelled:'Đã hủy'};if(!labels[b.status])return send(res,422,{error:'Trạng thái không hợp lệ.'});order.status=b.status;order.statusLabel=labels[b.status];if(b.owner)order.owner=String(b.owner);audit('Cập nhật đơn',`${order.orderId} · ${order.statusLabel}`);await persist();return send(res,200,{ok:true,order});}
  const replyMatch=pathname.match(/^\/api\/messages\/([^/]+)\/reply$/);if(req.method==='POST'&&replyMatch){const b=await bodyJson(req);const message=state.messages.find(x=>x.id===replyMatch[1]);const text=String(b.text||'').trim();if(!message)return send(res,404,{error:'Không tìm thấy hội thoại.'});if(!text)return send(res,422,{error:'Nhập nội dung trước khi lưu.'});if(text.length>2000)return send(res,422,{error:'Nội dung tối đa 2.000 ký tự.'});message.messages.push({from:'staff',text,time:new Date().toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit'}),author:'Admin demo',delivery:'demo_saved'});message.lastMessage=text;message.time='Vừa xong';message.lastReplyState='demo_saved';audit('Lưu bản nháp trả lời demo',`${message.shopName} · chưa gửi tới TikTok`);await persist();return send(res,200,{ok:true,delivery:'demo_saved',message});}
  if(req.method==='POST'&&pathname==='/api/messages/read'){const b=await bodyJson(req);const message=state.messages.find(x=>x.id===b.id);if(!message)return send(res,404,{error:'Không tìm thấy hội thoại.'});message.unread=false;if(message.sourceSystem==='seller-center-demo')await sellerCenterDemo.markConversationRead(message.id);await persist();return send(res,200,{ok:true});}
  if(req.method==='POST'&&pathname==='/api/products/request'){const b=await bodyJson(req);if(!String(b.keyword||'').trim()&&!String(b.sourceUrl||'').trim())return send(res,422,{error:'Nh\u1eadp t\u1eeb kh\u00f3a ho\u1eb7c URL ngu\u1ed3n do b\u1ea1n c\u00f3 quy\u1ec1n truy c\u1eadp.'});const isRun=b.isRun===true;const request={id:id('search'),isRun,runStatus:isRun?'running':'saved',runMode:'',resultCount:null,runAt:isRun?now():'',source:String(b.source||'etsy'),keyword:String(b.keyword||''),sourceUrl:String(b.sourceUrl||''),market:String(b.market||''),productType:String(b.productType||''),minPrice:String(b.minPrice||''),maxPrice:String(b.maxPrice||''),margin:String(b.margin||''),shipping:String(b.shipping||''),criteria:String(b.criteria||''),ideaTabReadAt:String(b.ideaTabReadAt||''),criteriaVersion:String(b.criteriaVersion||''),criteriaSnapshot:Array.isArray(b.criteriaSnapshot)?b.criteriaSnapshot.map(String).slice(0,20):[],createdAt:now(),status:'saved',sourceMode:'manual'};state.searchRequests.unshift(request);audit(isRun?'Ghi l\u1ea1i l\u01b0\u1ee3t t\u00ecm s\u1ea3n ph\u1ea9m':'L\u01b0u y\u00eau c\u1ea7u t\u00ecm s\u1ea3n ph\u1ea9m',request.keyword||request.sourceUrl);await persist();return send(res,201,{ok:true,request,notice:request.source==='etsy'&&etsyAdapter.status().configured?'Ti\u00eau ch\u00ed \u0111\u00e3 l\u01b0u.':'Ti\u00eau ch\u00ed \u0111\u00e3 l\u01b0u; ngu\u1ed3n ch\u01b0a \u0111\u01b0\u1ee3c qu\u00e9t.'});}
  const searchRequestMatch=pathname.match(/^\/api\/products\/request\/([^/]+)$/);if(req.method==='PATCH'&&searchRequestMatch){const b=await bodyJson(req);const request=state.searchRequests.find(item=>item.id===searchRequestMatch[1]);if(!request)return send(res,404,{error:'Kh\u00f4ng t\u00ecm th\u1ea5y l\u01b0\u1ee3t t\u00ecm.'});if(!request.isRun)return send(res,409,{error:'Ch\u1ec9 c\u1eadp nh\u1eadt k\u1ebft qu\u1ea3 cho l\u01b0\u1ee3t t\u00ecm.'});for(const key of ['runStatus','runMode','error','criteriaVersion'])if(b[key]!==undefined)request[key]=String(b[key]).slice(0,300);if(Array.isArray(b.criteriaSnapshot))request.criteriaSnapshot=b.criteriaSnapshot.map(value=>String(value).slice(0,1000)).slice(0,30);if(b.ideaTabReadAt!==undefined)request.ideaTabReadAt=String(b.ideaTabReadAt).slice(0,80);if(b.resultCount!==undefined)request.resultCount=Math.max(0,Math.min(500,Number(b.resultCount)||0));request.finishedAt=now();await persist();return send(res,200,{ok:true,request});}
  if(req.method==='POST'&&pathname==='/api/products/bulk-add'){
    const b=await bodyJson(req);const candidates=Array.isArray(b.candidates)?b.candidates:[];if(!candidates.length||candidates.length>50)return send(res,422,{error:'Chọn từ 1 đến 50 ứng viên để lưu.'});
    const added=[],duplicates=[];const seen=new Map(state.products.map(p=>[normalizeKey(p.etsyTitle||p.name),p.id]));const seenSources=new Map(state.products.map(p=>[sourceIdentity(p.etsyListingId,p.sourceUrl),p.id]));
    for(let i=0;i<candidates.length;i++){const c=candidates[i]||{},etsyTitle=String(c.etsyTitle||c.title||'').trim().slice(0,500),sourceUrl=String(c.sourceUrl||'').trim();if(!etsyTitle||!/^https:\/\//i.test(sourceUrl)){duplicates.push({title:etsyTitle,index:i,reason:'Thiếu title hoặc link HTTPS.'});continue;}const titleKey=normalizeKey(etsyTitle);const existing=seen.get(titleKey);if(existing){duplicates.push({title:etsyTitle,index:i,productId:existing,reason:'Title trùng sau khi chuẩn hóa.'});continue;}const sourceKey=sourceIdentity(String(c.listingId||''),sourceUrl);const sourceExisting=seenSources.get(sourceKey);if(sourceExisting){duplicates.push({title:etsyTitle,index:i,productId:sourceExisting,reason:'URL/listing ID already saved.'});continue;}const sourceType=['etsy','demo'].includes(String(c.sourceType))?String(c.sourceType):'manual';if(sourceType==='etsy'){let host='';try{host=new URL(sourceUrl).hostname;}catch{}if(!/(^|\.)etsy\.com$/i.test(host)){duplicates.push({title:etsyTitle,index:i,reason:'Ứng viên Etsy phải có URL thuộc etsy.com.'});continue;}}const internalName=String(c.internalName||'').trim().slice(0,100);const product={id:id('prd'),name:internalName||etsyTitle,internalName,etsyTitle,titleTikTok:String(c.titleTikTok||'').trim().slice(0,300),titleTikTokByMarket:{},source:sourceType==='etsy'?'Etsy · nhân viên nhập':sourceType==='demo'?'Demo · dữ liệu minh họa':'Nguồn do nhân viên nhập',sourceType,sourceUrl,etsyListingId:String(c.listingId||''),imageUrls:Array.isArray(c.imageUrls)?c.imageUrls.map(String).slice(0,20):[],inCarts:c.inCarts??null,createdAtSource:String(c.createdAtSource||''),sold24h:c.sold24h??null,totalSold:c.totalSold??null,view24h:c.view24h??null,revenue:c.revenue??null,revenueCurrency:String(c.revenueCurrency||''),searchCriteria:c.searchCriteria&&typeof c.searchCriteria==='object'?c.searchCriteria:null,criteriaEvaluation:c.criteriaEvaluation&&typeof c.criteriaEvaluation==='object'?c.criteriaEvaluation:null,done:'',market:String(c.market||'US').toUpperCase().slice(0,8),cost:c.cost==null?'':String(c.cost),productType:String(c.productType||'').slice(0,120),targetPrice:c.price==null?'':`${c.price} ${String(c.currency||'')}`.trim(),fit:'Tiêu chí chờ nhân viên rà soát',rights:'Cần xác nhận quyền sử dụng ảnh/mô tả trước khi duyệt',rightsConfirmed:false,tags:Array.isArray(c.tags)?[...new Set(c.tags.map(x=>String(x).slice(0,80)))].slice(0,20):[],verifiedFacts:[],sourceSignals:Array.isArray(c.sourceSignals)?c.sourceSignals.map(String).slice(0,10):[],signalState:String(c.signalState||'unknown'),imageUrl:String(c.imageUrl||''),images:null,status:'review',owner:'Chưa phân công',createdAt:now(),shopIds:[],image:internalName?internalName.split(/\s+/).map(w=>w[0]).join('').slice(0,2).toUpperCase():'SP',updated:'Vừa thêm'};state.products.unshift(product);seen.set(titleKey,product.id);seenSources.set(sourceKey,product.id);added.push(product);}
    if(added.length){audit('Lưu ứng viên sản phẩm',`${added.length} ứng viên · ${added[0].source}`);await persist();}return send(res,201,{ok:true,added,duplicates,notice:`Đã lưu ${added.length}; ${duplicates.length} title/link cần rà soát.`});
  }
  if(req.method==='POST'&&pathname==='/api/products'){const b=await bodyJson(req);const name=String(b.name||'').trim();const sourceUrl=String(b.sourceUrl||'').trim();if(!name||!/^https:\/\//i.test(sourceUrl))return send(res,422,{error:'Cần tên sản phẩm và URL HTTPS nguồn có quyền truy cập.'});const product={id:id('prd'),name,internalName:String(b.internalName||''),etsyTitle:String(b.etsyTitle||''),titleTikTok:String(b.titleTikTok||''),titleTikTokByMarket:{},source:String(b.source||'Nhập thủ công · do nhân viên khai báo'),sourceType:String(b.sourceType||'manual'),sourceUrl,market:String(b.market||'US').toUpperCase(),cost:String(b.cost||''),targetPrice:String(b.targetPrice||''),fit:String(b.fit||''),rights:String(b.rights||'Chưa xác nhận quyền dùng nội dung'),rightsConfirmed:b.rightsConfirmed===true,tags:Array.isArray(b.tags)?b.tags:[],verifiedFacts:Array.isArray(b.verifiedFacts)?b.verifiedFacts:[],sourceSignals:[],signalState:'unknown',imageUrl:String(b.imageUrl||''),images:null,status:'review',owner:'Chưa phân công',createdAt:now(),shopIds:[],image:name.split(/\s+/).map(w=>w[0]).join('').slice(0,2).toUpperCase(),updated:'Vừa thêm'};state.products.unshift(product);audit('Thêm ứng viên thủ công',name);await persist();return send(res,201,{ok:true,product});}
  const imageMatch=pathname.match(/^\/api\/products\/([^/]+)\/images$/);if(req.method==='POST'&&imageMatch){const b=await bodyJson(req,16_000_000);const product=state.products.find(x=>x.id===imageMatch[1]);if(!product)return send(res,404,{error:'Không tìm thấy ứng viên.'});if(b.rightsConfirmed!==true)return send(res,422,{error:'Xác nhận quyền sử dụng ảnh trước khi lưu bản gốc và ảnh vuông.'});const parsed={};for(const key of ['original','square']){const match=String(b[key]?.dataUrl||'').match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);if(!match)return send(res,422,{error:'Chỉ nhận ảnh PNG, JPEG hoặc WebP hợp lệ.'});const bytes=Buffer.from(match[2],'base64');const maxBytes=key==='original'?8_000_000:3_500_000;if(!bytes.length||bytes.length>maxBytes)return send(res,413,{error:key==='original'?'\u1ea2nh g\u1ed1c ph\u1ea3i nh\u1ecf h\u01a1n 8 MB.':'\u1ea2nh vu\u00f4ng sau x\u1eed l\u00fd ph\u1ea3i nh\u1ecf h\u01a1n 3.5 MB.'});const ext=match[1]==='jpeg'?'jpg':match[1];const fileName=`${product.id}-${key}.${ext}`;await writeFile(path.join(MEDIA_DIR,fileName),bytes);parsed[key]=`/media/${fileName}`;}product.images={original:parsed.original,square:parsed.square,updatedAt:now()};product.rightsConfirmed=true;const selected=b.selected==='original'?'original':'square';product.listingImage=parsed[selected];product.processedImage=parsed.square;audit('Lưu ảnh sản phẩm có quyền sử dụng',product.name);await persist();return send(res,200,{ok:true,images:product.images});}
  const productEditMatch=pathname.match(/^\/api\/products\/([^/]+)$/);if(req.method==='PATCH'&&productEditMatch){const b=await bodyJson(req);const product=state.products.find(x=>x.id===productEditMatch[1]);if(!product)return send(res,404,{error:'Không tìm thấy ứng viên.'});for(const key of ['name','internalName','etsyTitle','titleTikTok','sourceUrl','market','cost','targetPrice','fit','rights'])if(b[key]!==undefined)product[key]=String(b[key]).trim();if(b.rightsConfirmed!==undefined)product.rightsConfirmed=b.rightsConfirmed===true;if(b.titleTikTokByMarket&&typeof b.titleTikTokByMarket==='object'&&!Array.isArray(b.titleTikTokByMarket))product.titleTikTokByMarket={...product.titleTikTokByMarket,...Object.fromEntries(Object.entries(b.titleTikTokByMarket).map(([market,title])=>[String(market).toUpperCase().slice(0,8),String(title).trim().slice(0,300)]))};for(const key of ['tags','verifiedFacts'])if(Array.isArray(b[key]))product[key]=b[key].map(x=>String(x).trim()).filter(Boolean).slice(0,20);if(!product.name||!/^https:\/\//i.test(product.sourceUrl))return send(res,422,{error:'Tên sản phẩm và URL HTTPS nguồn là bắt buộc.'});product.updated='Vừa cập nhật';audit('Chỉnh thông tin ứng viên',product.name);await persist();return send(res,200,{ok:true,product});}
  const productMatch=pathname.match(/^\/api\/products\/([^/]+)\/(review|listing)$/);
  if(req.method==='POST'&&productMatch){
    const b=await bodyJson(req),product=state.products.find(x=>x.id===productMatch[1]);
    if(!product)return send(res,404,{error:'Không tìm thấy sản phẩm.'});
    if(productMatch[2]==='review'){
      if(!['review','approved','rejected'].includes(b.status))return send(res,422,{error:'Trạng thái duyệt không hợp lệ.'});
      if(b.status==='approved'&&b.rightsConfirmed!==true&&!product.rightsConfirmed)return send(res,409,{error:'Xác nhận có quyền sử dụng ảnh/mô tả trước khi duyệt.'});
      if(b.rightsConfirmed===true)product.rightsConfirmed=true;
      product.status=b.status;
    }else{
      if(product.status!=='approved')return send(res,409,{error:'Duyệt ứng viên và xác nhận quyền nội dung trước khi chuẩn bị listing.'});
      const shopIds=Array.isArray(b.shopIds)?b.shopIds.filter(sid=>state.shops.some(sh=>sh.id===sid&&sh.state!=='removed')):[];
      if(!shopIds.length)return send(res,422,{error:'Chọn ít nhất một shop đích.'});
      if(Array.isArray(b.skus)&&b.skus.length)return send(res,409,{error:'SKU ch\u1edd tra t\u1eeb Google Sheet; app kh\u00f4ng nh\u1eadn danh s\u00e1ch SKU c\u1ee5c b\u1ed9.'});
      const shopLimits=b.shopLimits&&typeof b.shopLimits==='object'?b.shopLimits:{};
      for(const shopId of shopIds){const shop=state.shops.find(s=>s.id===shopId);const marketCap=['BR','EU','JP','MX','UK','US'].includes(String(shop?.market||'').toUpperCase())?300:100;const limit=Math.max(1,Math.min(marketCap,Number(shopLimits[shopId])||Number(b.skuLimit)||state.settings.skuLimit));}
      const shopTitles=b.shopTitles&&typeof b.shopTitles==='object'?b.shopTitles:{};const defaultTitle=String(b.title||product.titleTikTok||product.etsyTitle||product.name).trim();
      for(const shopId of shopIds){const shop=state.shops.find(s=>s.id===shopId);const title=String(shopTitles[shopId]||defaultTitle).trim();const titleLength=Array.from(title).length;if(titleLength<136||titleLength>150)return send(res,422,{error:`Title của shop ${shop?.name||shopId} có ${titleLength} ký tự; yêu cầu nội bộ là 136–150. Chỉ thêm thông tin đã xác minh.`});}
      product.shopIds=shopIds;product.listingStatus=String(b.status||'draft');product.listingTitle=String(b.title||product.titleTikTok||product.etsyTitle||product.name);product.skuLimit=Math.max(1,Math.min(300,Number(b.skuLimit)||state.settings.skuLimit));product.listingByShop={...(product.listingByShop||{})};
      for(const shopId of shopIds){const shop=state.shops.find(s=>s.id===shopId);const price=String(b.shopPrices?.[shopId]||'');const title=String(shopTitles[shopId]||product.listingTitle).trim();const titleLength=Array.from(title).length;const marketCap=['BR','EU','JP','MX','UK','US'].includes(String(shop?.market||'').toUpperCase())?300:100;const limit=Math.max(1,Math.min(marketCap,Number(shopLimits[shopId])||product.skuLimit));product.listingByShop[shopId]={shopName:shop?.name||'',market:shop?.market||'',currency:shop?.currency||'',title,titleLength,price,skuLimit:limit,status:'draft · demo'};}
      product.listingMode='demo';
    }
    product.updated='Vừa cập nhật';audit(productMatch[2]==='review'?'Duyệt sản phẩm':'Lưu listing demo',product.name);await persist();return send(res,200,{ok:true,product,notice:'Đã lưu trạng thái demo; chưa tạo listing trên TikTok.'});
  }
  if(req.method==='POST'&&pathname==='/api/shops'){
    const b=await bodyJson(req),name=String(b.name||'').trim(),market=String(b.market||'').trim().toUpperCase();
    if(!name||name.length>120||!market.match(/^[A-Z]{2}$/))return send(res,422,{error:'Nhập tên shop (tối đa 120 ký tự) và mã thị trường như US, UK, TH.'});
    const existing=state.shops.find(shop=>shop.state!=='removed'&&String(shop.market).trim().toUpperCase()===market&&shop.name.normalize('NFKC').trim().toLowerCase()===name.normalize('NFKC').toLowerCase());
    if(existing)return send(res,409,{error:'Shop này đã có trong danh sách. Chọn shop đó khi liên kết profile.',shopId:existing.id});
    const shop={id:id('shop'),name,handle:'Liên kết qua AdsPower',market,currency:String(b.currency||'').trim().toUpperCase(),state:DEMO_MODE?'demo':'setup',stateLabel:'Chưa liên kết profile',scopes:[],lastSync:'Chưa đồng bộ',issue:'Chọn profile AdsPower của shop để chạy RPA.',color:'teal'};
    state.shops.push(shop);audit('Thêm shop',name+' · '+market);await persist();return send(res,201,{ok:true,shop});
  }
  if(req.method==='DELETE'&&pathname.startsWith('/api/shops/')){const sid=pathname.split('/').pop();const shop=state.shops.find(x=>x.id===sid);if(!shop)return send(res,404,{error:'Không tìm thấy shop.'});shop.state='removed';shop.stateLabel='Đã gỡ';audit('Gỡ shop',shop.name);await persist();return send(res,200,{ok:true});}
  if(req.method==='POST'&&pathname==='/api/integrations/tiktok/connect')return send(res,409,{code:'PLATFORM_API_DISABLED',error:'TikTok Shop platform adapter đang khóa; app không gọi Open API. Mở profile AdsPower và làm việc thủ công.'});
  if(req.method==='GET'&&pathname==='/api/integrations/google/status')return send(res,200,googleAdapter.status());
  if(req.method==='POST'&&pathname==='/api/integrations/google/connect'){try{return send(res,200,googleAdapter.startOAuth());}catch(e){return send(res,e.status||409,{code:e.code||'GOOGLE_OAUTH_UNAVAILABLE',error:e.message});}}
  if(req.method==='POST'&&pathname==='/api/integrations/google/pick-label-folder'){
    if(!googleAdapter.status().connected)return send(res,409,{code:'GOOGLE_NOT_CONNECTED',error:'Kết nối Google trước khi chọn thư mục.'});
    const pickerFolderId=configuredLabelFolder();
    if(!pickerFolderId)return send(res,422,{code:'DRIVE_FOLDER_REQUIRED',error:'Lưu đường dẫn thư mục Label trước.'});
    return send(res,200,googleAdapter.startOAuth({pickerFolderId}));
  }
  if(req.method==='GET'&&pathname==='/api/integrations/google/callback'){
    try{const grant=await googleAdapter.handleCallback(url,{currentFolderId:configuredLabelFolder()});res.writeHead(303,{location:grant.folderGranted?'/?google=folder#settings':'/?google=connected#settings','cache-control':'no-store'});return res.end();}
    catch(error){googleAdapter.recordError(error);const code=error.code||'GOOGLE_OAUTH_FAILED';res.writeHead(303,{location:`/?google=error&reason=${encodeURIComponent(code)}#settings`,'cache-control':'no-store'});return res.end();}
  }
  if(req.method==='POST'&&pathname==='/api/integrations/google/check'){
    const driveMatch=String(state.settings.driveFolderUrl||'').match(/\/folders\/([A-Za-z0-9_-]+)/);const report=await googleAdapter.checkConnection({ordersSpreadsheetId:spreadsheetIdFromUrl(state.settings.sheetUrl,GOOGLE_ORDERS_ID),orderTab:state.settings.sheetTab||process.env.GOOGLE_ORDERS_TAB||'#Order_T12',skuTab:state.settings.skuTab||process.env.GOOGLE_SKU_TAB||'SKU',ideasSpreadsheetId:GOOGLE_IDEAS_ID,ideaCriteriaTab:process.env.GOOGLE_IDEA_CRITERIA_TAB||'Tiêu chí',ideaTab:state.settings.ideaTab||process.env.GOOGLE_IDEA_TAB||'IDEA NAIL',driveFolderId:driveMatch?.[1]||GOOGLE_DRIVE_FOLDER_ID});
    audit('Kiểm tra kết nối Google',report.report.ok?'Đọc metadata/header thành công; không ghi dữ liệu.':'Có tài nguyên Google chưa đọc được; không ghi dữ liệu.');await persist();return send(res,200,report);
  }
  if(req.method==='POST'&&pathname==='/api/integrations/google/disconnect'){try{const status=await googleAdapter.disconnect();audit('Ngắt kết nối Google','Đã xóa refresh token đã mã hóa khỏi máy local.');await persist();return send(res,200,{ok:true,status});}catch(e){return send(res,e.status||500,{code:e.code||'GOOGLE_DISCONNECT_FAILED',error:e.message});}}
  if(req.method==='POST'&&pathname==='/api/sheets/sync'){const body=await bodyJson(req);if(body.previewed!==true||body.confirm!==true||state.settings.mappingConfirmed!==true||state.settings.idempotencyConfirmed!==true)return send(res,409,{code:'SHEETS_WRITE_LOCKED',error:'Ghi Google Sheet đang khóa. Cần preview số dòng/cột, xác nhận mapping header và khóa idempotency trước.'});try{return await googleAdapter.appendRows();}catch(e){return send(res,e.status||409,{code:e.code||'SHEETS_WRITE_BLOCKED',error:e.message});}}
  if(req.method==='POST'&&pathname==='/api/labels/purchase')return send(res,409,{code:'PLATFORM_ACTION_DISABLED',error:'App không mua label hoặc xác nhận vận chuyển. Nhân viên tải label thủ công rồi thêm vào job.'});
  if(req.method==='GET'&&pathname==='/api/sheets/idea-criteria'){try{const result=await googleAdapter.readValues({spreadsheetId:GOOGLE_IDEAS_ID,tab:process.env.GOOGLE_IDEA_CRITERIA_TAB||'Tiêu chí',range:'A:Z'});const rows=(result.values||[]).filter(row=>row.some(value=>String(value??'').trim()!=='')).map(row=>row.map(value=>String(value??'').slice(0,1000)));const flat=rows.flat().filter(Boolean);const ruleLabels=flat.filter(value=>/popular now|etsy.?s pick|bestseller|carts|created|sold 24h|total sold|view 24h|revenue/i.test(value)).slice(0,30);const version=createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0,16);return send(res,200,{...result,criteria:{source:'google-live',tab:result.tab,readAt:result.readAt,version,rows,ruleLabels}});}catch(e){googleAdapter.recordError(e);return send(res,e.status||503,{code:e.code||'SHEETS_CRITERIA_UNAVAILABLE',mode:googleAdapter.status().connected?'error':'demo',source:'google-unavailable',error:e.message});}}
  if(req.method==='GET'&&pathname==='/api/sheets/headers'){
    try{const result=await googleAdapter.readHeaders({spreadsheetId:spreadsheetIdFromUrl(state.settings.sheetUrl,GOOGLE_ORDERS_ID),tab:state.settings.sheetTab||'#Order_T12'});const hidden=new Set(result.hiddenHeaders.map(item=>item.index));state.settings.headers=result.headers.filter((header,index)=>header&&!hidden.has(index+1));state.settings.mapping=completeHeaderMapping(state.settings.headers,state.settings.mapping||{});state.settings.headerInfo={readAt:result.readAt,tab:result.tab,title:result.title,hiddenHeaders:result.hiddenHeaders,source:'google-live'};state.settings.headersReference={sheetUrl:state.settings.sheetUrl,sheetTab:state.settings.sheetTab,source:'google-live',readAt:result.readAt};await persist();return send(res,200,{mode:'google-live',tab:result.tab,title:result.title,headers:state.settings.headers,hiddenHeaders:result.hiddenHeaders,mapping:state.settings.mapping,readAt:result.readAt,source:'Google Sheets API'});}
    catch(e){googleAdapter.recordError(e);return send(res,e.status||503,{code:e.code||'SHEETS_HEADERS_UNAVAILABLE',mode:googleAdapter.status().connected?'error':'demo',error:e.message});}
  }
  if(req.method==='GET'&&pathname.startsWith('/api/'))return send(res,404,{error:'Không tìm thấy API.'});
  if(req.method==='POST'||req.method==='PUT'||req.method==='DELETE')return send(res,404,{error:'Không tìm thấy đường dẫn.'});
  const relative=pathname==='/'?'index.html':pathname==='/seller-center-demo'?'seller-center-demo.html':decodeURIComponent(pathname).replace(/^\/+/, '');const file=path.resolve(PUBLIC_DIR,relative);if(!file.startsWith(PUBLIC_DIR+path.sep)&&file!==path.join(PUBLIC_DIR,'index.html'))return sendText(res,403,'Forbidden');
  try{await access(file);const ext=path.extname(file);const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml'}[ext]||'application/octet-stream';const bytes=await readFile(file);res.writeHead(200,{'content-type':mime,'content-length':bytes.length,'cache-control':['.html','.js','.css'].includes(ext)?'no-cache':'public, max-age=3600'});return res.end(bytes);}catch{return sendText(res,404,'Không tìm thấy tài nguyên.');}
}

await initialize();
await googleAdapter.initializeOrderWriteJournal();
await googleAdapter.initialize();
const profileReconcileTimer=setInterval(()=>{jobCoordinator.reconcileClosedProfiles().catch(()=>console.error('[jobs] profile close reconciliation failed; details omitted.'));},10_000);profileReconcileTimer.unref();
const dailyOpsSchedulerTimer=setInterval(()=>{runDailyOpsSchedulerTick().catch(()=>console.error('[daily-ops] scheduled run failed; details omitted.'));},20_000);dailyOpsSchedulerTimer.unref();
const server=http.createServer((req,res)=>{route(req,res).catch(async err=>{console.error('[request] request failed; detail omitted to protect imported data.');if(!res.headersSent)send(res,500,{error:'Có lỗi khi xử lý yêu cầu. Kiểm tra log server để biết mã yêu cầu; không ghi nội dung PII vào log.'});else res.destroy();});});
server.listen(PORT,HOST,()=>console.log(`ShopFlow Ops listening at http://${HOST}:${PORT} (${DEMO_MODE?'DEMO':'SETUP · live actions gated'})`));

