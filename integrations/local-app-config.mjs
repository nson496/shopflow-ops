import { randomBytes } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { normalizeAdsPowerApiBase } from './adspower-profile.mjs';

const KEYS = new Set(['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','APP_ENCRYPTION_KEY','GOOGLE_REDIRECT_URI','GOOGLE_ORDERS_SPREADSHEET_ID','GOOGLE_ORDERS_TAB','GOOGLE_SKU_TAB','GOOGLE_IDEAS_SPREADSHEET_ID','GOOGLE_IDEA_TAB','GOOGLE_IDEA_CRITERIA_TAB','GOOGLE_DRIVE_FOLDER_ID','GOOGLE_ORDER_WRITES_ENABLED','ADSPOWER_LOCAL_API_KEY','SELLER_CENTER_LOCAL_READ_TEST_ENABLED','SELLER_CENTER_LOCAL_READ_TEST_PROFILE_ID','SELLER_CENTER_LOCAL_READ_TEST_SHOP_ID','SELLER_CENTER_LOCAL_READ_TEST_HOST','SELLER_CENTER_ALLOWED_HOSTS','SELLER_CENTER_PREVIEW_ENABLED','SELLER_CENTER_TIKTOK_WRITTEN_APPROVAL_CONFIRMED','SELLER_CENTER_TIKTOK_APPROVAL_REFERENCE','SELLER_CENTER_TIKTOK_APPROVED_SCOPES','SELLER_CENTER_TIKTOK_APPROVED_TARGETS_JSON']);
// Product policy for all releases. Enablement does not bypass workflow checks.
export function enableRpaPolicy(env) {
  if (env.SHOPFLOW_DESKTOP_INSTANCE) env.APP_MODE = 'live';
  const live = env.APP_MODE !== 'demo';
  env.SELLER_CENTER_LOCAL_READ_TEST_ENABLED = String(live);
  env.SELLER_CENTER_PREVIEW_ENABLED = String(live);
  env.GOOGLE_ORDER_WRITES_ENABLED = env.APP_MODE === 'demo' ? 'false' : 'true';
  env.SELLER_CENTER_LOCAL_READ_TEST_HOST ||= 'seller-us.tiktok.com';
  env.SELLER_CENTER_ALLOWED_HOSTS ||= env.SELLER_CENTER_LOCAL_READ_TEST_HOST;
}
const filePath = root => path.join(root, 'data', 'app-config.json');
const invalid = message => Object.assign(new Error(message), { status: 422 });
function value(raw, label, max = 300) {
  if (typeof raw !== 'string' || raw.length > max || /[\x00-\x1f\x7f]/.test(raw)) throw invalid(`${label} không hợp lệ.`);
  return raw.trim();
}
export function adsPowerSetupInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('Cấu hình AdsPower không hợp lệ.');
  const submittedBase = value(input.apiBase ?? '', 'Địa chỉ AdsPower Local API', 240);
  let apiBase;
  try { apiBase = normalizeAdsPowerApiBase(submittedBase); }
  catch { throw invalid('Nhập địa chỉ Local API trong AdsPower → API & MCP, gồm HTTP và cổng, không kèm đường dẫn.'); }
  const apiKey = value(input.apiKey ?? '', 'AdsPower API key', 1000);
  if (/\s/.test(apiKey)) throw invalid('AdsPower API key không được chứa khoảng trắng.');
  return {apiBase,apiKey};
}
function resource(raw, kind) {
  const text = value(raw, kind === 'sheet' ? 'URL Sheet' : 'URL Drive', 1000);
  if (!text) return '';
  if (/^[A-Za-z0-9_-]+$/.test(text)) return text;
  let url; try { url = new URL(text); } catch { throw invalid('Dán URL Google đầy đủ hoặc ID tài nguyên.'); }
  const match = kind === 'sheet' && url.hostname === 'docs.google.com' ? url.pathname.match(/^\/spreadsheets\/d\/([A-Za-z0-9_-]+)/) : kind === 'folder' && url.hostname === 'drive.google.com' ? url.pathname.match(/^\/drive\/folders\/([A-Za-z0-9_-]+)/) : null;
  if (url.protocol !== 'https:' || url.username || url.password || !match) throw invalid('URL Sheet hoặc thư mục Drive không đúng định dạng.');
  return match[1];
}
export async function loadStoredAppConfig(root, env) {
  enableRpaPolicy(env);
  let config;
  try { config = JSON.parse(await readFile(filePath(root), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return; throw new Error('Không đọc được cấu hình đã lưu trong app. File hiện có được giữ nguyên.'); }
  if (config?.version !== 1 || !config.values || typeof config.values !== 'object') throw new Error('Cấu hình app không đúng định dạng.');
  for (const [key, val] of Object.entries(config.values)) if (KEYS.has(key) && typeof val === 'string') env[key] = val;
  enableRpaPolicy(env);
}
export function publicSetupConfig(env, state, origin) {
  const settings = state?.settings || {};
  return {
    google: { clientId: env.GOOGLE_CLIENT_ID || '', secretSaved: Boolean(env.GOOGLE_CLIENT_SECRET), encryptionReady: Boolean(env.APP_ENCRYPTION_KEY), redirectUri: env.GOOGLE_REDIRECT_URI || `${origin}/api/integrations/google/callback` },
    adspower: { apiBase: state?.adsPower?.apiBase || env.ADSPOWER_LOCAL_API_BASE || 'http://local.adspower.net:50325', apiKeySaved: Boolean(env.ADSPOWER_LOCAL_API_KEY) },
    sheets: { ordersUrl: settings.sheetUrl || (env.GOOGLE_ORDERS_SPREADSHEET_ID ? `https://docs.google.com/spreadsheets/d/${env.GOOGLE_ORDERS_SPREADSHEET_ID}/edit` : ''), orderTab: settings.sheetTab || env.GOOGLE_ORDERS_TAB || '#Order_T12', skuTab: settings.skuTab || env.GOOGLE_SKU_TAB || 'SKU', ideasUrl: env.GOOGLE_IDEAS_SPREADSHEET_ID ? `https://docs.google.com/spreadsheets/d/${env.GOOGLE_IDEAS_SPREADSHEET_ID}/edit` : '', ideaTab: settings.ideaTab || env.GOOGLE_IDEA_TAB || 'IDEA NAIL', criteriaTab: env.GOOGLE_IDEA_CRITERIA_TAB || 'Tiêu chí', folderUrl: settings.driveFolderUrl || (env.GOOGLE_DRIVE_FOLDER_ID ? `https://drive.google.com/drive/folders/${env.GOOGLE_DRIVE_FOLDER_ID}` : ''), writesEnabled: true },
    rpa: { enabled: true, policy: 'always-on', targetPolicy: 'mapped-profiles', profileId: env.SELLER_CENTER_LOCAL_READ_TEST_PROFILE_ID || '', host: env.SELLER_CENTER_LOCAL_READ_TEST_HOST || 'seller-us.tiktok.com', apiKeySaved: Boolean(env.ADSPOWER_LOCAL_API_KEY) }
  };
}
export async function saveSetupConfig({ root, env, state, origin, body }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Cấu hình không hợp lệ.');
  let stored = { version: 1, values: {} };
  try { stored = JSON.parse(await readFile(filePath(root), 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw invalid('Không thể cập nhật file cấu hình hiện có.'); }
  const next = { ...stored.values };
  if (Object.hasOwn(body, 'adspower')) {
    const {apiKey} = adsPowerSetupInput(body.adspower);
    if (apiKey) next.ADSPOWER_LOCAL_API_KEY = apiKey;
  }
  if (body.google) {
    const g = body.google;
    const clientId = value(g.clientId, 'Client ID', 400);
    if (clientId && !/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(clientId)) throw invalid('Client ID cần có đuôi .apps.googleusercontent.com.');
    if (clientId) next.GOOGLE_CLIENT_ID = clientId;
    const secret = value(g.clientSecret || '', 'Client Secret', 1000);
    if (secret) next.GOOGLE_CLIENT_SECRET = secret;
    if (!(next.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_ID) || !(next.GOOGLE_CLIENT_SECRET || env.GOOGLE_CLIENT_SECRET)) throw invalid('Nhập Client ID và Client Secret trước khi lưu key Google.');
    const key = env.APP_ENCRYPTION_KEY || next.APP_ENCRYPTION_KEY;
    if (!key) next.APP_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    else if (!/^[a-f0-9]{64}$/i.test(key) && Buffer.from(key, 'base64').length !== 32) throw invalid('Khóa mã hóa hiện có không hợp lệ; cần khôi phục key đã dùng trước đó.');
    next.GOOGLE_REDIRECT_URI = `${origin}/api/integrations/google/callback`;
  }
  if (body.sheets) {
    const s = body.sheets;
    next.GOOGLE_ORDERS_SPREADSHEET_ID = resource(s.ordersUrl || '', 'sheet');
    next.GOOGLE_IDEAS_SPREADSHEET_ID = resource(s.ideasUrl || '', 'sheet');
    next.GOOGLE_DRIVE_FOLDER_ID = resource(s.folderUrl || '', 'folder');
    for (const [field, key, fallback] of [['orderTab','GOOGLE_ORDERS_TAB','#Order_T12'],['skuTab','GOOGLE_SKU_TAB','SKU'],['ideaTab','GOOGLE_IDEA_TAB','IDEA NAIL'],['criteriaTab','GOOGLE_IDEA_CRITERIA_TAB','Tiêu chí']]) next[key] = value(s[field] || fallback, 'Tên tab', 100);
    next.GOOGLE_ORDER_WRITES_ENABLED = 'true';
    if (!next.GOOGLE_ORDERS_SPREADSHEET_ID) throw invalid('Dán link Sheet đơn hàng trước khi lưu.');
  }
  if (body.rpa) {
    const r = body.rpa;
    const enabled = true;
    const profileId = value(r.profileId || '', 'Profile', 160);
    const host = value(r.host || env.SELLER_CENTER_LOCAL_READ_TEST_HOST || 'seller-us.tiktok.com', 'Tên miền Seller Center', 253).toLowerCase();
    const profile = state.adsPower?.profiles?.find(item => item.id === profileId);
    const shop = state.shops?.find(item => item.id === profile?.shopId && item.state !== 'removed');
    if (enabled && (!profile || !shop || profile.platform !== 'TikTok Shop' || String(profile.region).toUpperCase() !== String(shop.market).toUpperCase())) throw invalid('Chọn profile đã liên kết đúng shop TikTok và thị trường ở Profile & hàng đợi.');
    if (enabled && (!host.includes('.') || !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))) throw invalid('Chỉ nhập tên miền Seller Center, không kèm https:// hoặc đường dẫn.');
    next.SELLER_CENTER_LOCAL_READ_TEST_ENABLED = String(enabled);
    next.SELLER_CENTER_PREVIEW_ENABLED = String(enabled);
    next.SELLER_CENTER_LOCAL_READ_TEST_PROFILE_ID = profileId;
    next.SELLER_CENTER_LOCAL_READ_TEST_SHOP_ID = shop?.id || '';
    next.SELLER_CENTER_LOCAL_READ_TEST_HOST = host;
    next.SELLER_CENTER_ALLOWED_HOSTS = host;
    const apiKey = value(r.apiKey || '', 'AdsPower API key', 1000);
    if (apiKey) next.ADSPOWER_LOCAL_API_KEY = apiKey;
  }
  for (const key of Object.keys(next)) if (!KEYS.has(key)) delete next[key];
  enableRpaPolicy(next);
  await mkdir(path.dirname(filePath(root)), { recursive: true });
  const temp = `${filePath(root)}.${randomBytes(8).toString('hex')}.tmp`;
  try { await writeFile(temp, JSON.stringify({ version: 1, values: next }), { mode: 0o600, flag: 'wx' }); await rename(temp, filePath(root)); }
  finally { await rm(temp, { force: true }); }
  return next;
}
