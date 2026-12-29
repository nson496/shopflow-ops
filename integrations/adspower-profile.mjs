const DEFAULT_BASE = 'http://local.adspower.net:50325';
const SAFE_RESPONSE_KEYS = new Set([
  'code', 'data', 'list', 'user_id', 'name', 'serial_number', 'group_name',
  'page', 'page_size', 'total'
]);

function skipJsonValue(source, start) {
  let i = start;
  while (/\s/.test(source[i] || '')) i++;
  const first = source[i];
  if (first === '"') {
    i++;
    while (i < source.length) {
      if (source[i] === '\\') { i += 2; continue; }
      if (source[i++] === '"') break;
    }
    return i;
  }
  if (first === '{' || first === '[') {
    const stack = [first === '{' ? '}' : ']'];
    i++;
    while (i < source.length && stack.length) {
      const ch = source[i++];
      if (ch === '"') {
        i--;
        i = skipJsonValue(source, i);
      } else if (ch === '{') stack.push('}');
      else if (ch === '[') stack.push(']');
      else if (ch === stack.at(-1)) stack.pop();
    }
    return i;
  }
  while (i < source.length && !/[\s,}\]]/.test(source[i])) i++;
  return i;
}

// Parse only non-sensitive JSON fields. Credential and session values are skipped
// as raw text and never become JavaScript strings, state, or log output.
function parseRedactedJson(source, allowBrowserEndpoint = false) {
  const allowedKeys = allowBrowserEndpoint ? new Set([...SAFE_RESPONSE_KEYS, 'ws', 'puppeteer', 'status']) : SAFE_RESPONSE_KEYS;
  let i = 0;
  const ws = () => { while (/\s/.test(source[i] || '')) i++; };
  function string() {
    const start = i++;
    while (i < source.length) {
      if (source[i] === '\\') { i += 2; continue; }
      if (source[i++] === '"') break;
    }
    return JSON.parse(source.slice(start, i));
  }
  function value(depth = 0) {
    ws();
    if (source[i] === '{') {
      i++;
      const object = {};
      ws();
      while (source[i] && source[i] !== '}') {
        ws();
        const key = string();
        ws(); i++;
        ws();
        const name = String(key).toLowerCase();
        if (depth === 0 && ['msg', 'message'].includes(name) && source[i] === '"') object[name] = string();
        else if (!allowedKeys.has(name)) i = skipJsonValue(source, i);
        else object[key] = value(depth + 1);
        ws();
        if (source[i] === ',') { i++; continue; }
        break;
      }
      if (source[i] === '}') i++;
      return object;
    }
    if (source[i] === '[') {
      i++;
      const array = [];
      ws();
      while (source[i] && source[i] !== ']') {
        array.push(value(depth + 1));
        ws();
        if (source[i] === ',') { i++; continue; }
        break;
      }
      if (source[i] === ']') i++;
      return array;
    }
    if (source[i] === '"') return string();
    const start = i;
    while (i < source.length && !/[\s,}\]]/.test(source[i])) i++;
    return JSON.parse(source.slice(start, i));
  }
  const result = value();
  ws();
  if (i !== source.length) throw new Error('AdsPower trả dữ liệu JSON không hợp lệ.');
  return result;
}

function localBrowserEndpoint(value) {
  try {
    const url = new URL(String(value || ''));
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host) || url.username || url.password || url.search || url.hash || !url.pathname.startsWith('/devtools/browser/')) return '';
    return url.href;
  } catch { return ''; }
}

export function normalizeAdsPowerApiBase(value) {
  let url;
  try { url = new URL(String(value || DEFAULT_BASE)); }
  catch { throw new Error('URL AdsPower Local API không hợp lệ.'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'http:' || !['localhost', 'local.adspower.net', '127.0.0.1', '::1', '[::1]'].includes(host) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('AdsPower Local API chỉ được gọi qua HTTP trên máy cục bộ. Kiểm tra host và port trong cấu hình.');
  }
  return url.toString().replace(/\/+$/, '');
}

export class AdsPowerManualModeError extends Error {
  constructor() {
    super('Chế độ Hỗ trợ thủ công không gọi AdsPower Local API.');
    this.code = 'ADSPOWER_MANUAL_MODE';
  }
}

const API_STEPS = {
  '/api/v1/user/list': 'Đọc danh sách Profile',
  '/api/v1/browser/local-active': 'Kiểm tra Profile đang mở',
  '/api/v1/browser/active': 'Kiểm tra kết nối Profile',
  '/api/v1/browser/start': 'Mở Profile',
  '/api/v1/browser/stop': 'Đóng Profile'
};

function publicReason(raw, key) {
  let reason = String(raw || '');
  if (key) {
    reason = reason.replaceAll(key, '[đã ẩn]').replaceAll(encodeURIComponent(key), '[đã ẩn]');
  }
  return reason.replace(/\b(?:https?|wss?):\/\/[^\s]+/gi, '[địa chỉ đã ẩn]')
    .replace(/\b(?:bearer|token|secret|password|api[_ -]?key)\s*[:=]?\s+["']?[A-Za-z0-9_+./=-]{8,}/gi, '[thông tin đã ẩn]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email đã ẩn]')
    .replace(/[A-Za-z0-9_+/=-]{22,}/g, '[đã ẩn]')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 220);
}

function adsPowerError({code,step,reachable,httpStatus=null,apiCode=null,reason='',hint=''}) {
  const status = [httpStatus && `HTTP ${httpStatus}`, apiCode !== null && `mã AdsPower ${apiCode}`].filter(Boolean).join(', ');
  const prefix = status ? `${step} · ${status}` : step;
  const message = [prefix, reason, hint].filter(Boolean).join(' · ');
  return Object.assign(new Error(message), {code,step,reachable,httpStatus,apiCode,reason});
}

function rejectionHint(status, reason, keyConfigured) {
  if (status === 429 || /rate limit|too many requests|frequen|请求过于频繁/i.test(reason)) return 'Chờ vài giây rồi kiểm tra lại.';
  if (/log.?in|sign.?in|未登录|请登录/i.test(reason)) return 'Đăng nhập AdsPower trên máy này rồi kiểm tra lại.';
  if (status === 401 || /api.?key|unauthori[sz]ed|authentication|invalid token|密钥|鉴权/i.test(reason)) {
    return keyConfigured ? 'Kiểm tra key và mục Xác minh API trong AdsPower.' : 'Nếu AdsPower bật Xác minh API, nhập key trong Cài đặt ShopFlow.';
  }
  if (status === 403 || /permission|forbidden|access denied|privilege|权限/i.test(reason)) return 'Kiểm tra quyền Local API và quyền mở Profile của tài khoản AdsPower.';
  if (status === 404) return 'Kiểm tra địa chỉ, cổng và phiên bản AdsPower trên máy này.';
  return reason ? '' : 'AdsPower không gửi kèm lý do. Kiểm tra Local API, Xác minh API và quyền của tài khoản.';
}

export function createAdsPowerProfileAdapter({ getConfig, fetchImpl = fetch }) {
  function config() { return getConfig() || {}; }
  function requireApiMode() {
    if (config().mode !== 'adspower_api') throw new AdsPowerManualModeError();
    return normalizeAdsPowerApiBase(config().apiBase);
  }
  async function request(path, { method = 'GET', body, includeBrowserEndpoint = false, connection, withStatus = false } = {}) {
    const base = connection?.apiBase || requireApiMode();
    const key = connection?.apiKey ?? String(process.env.ADSPOWER_LOCAL_API_KEY || '').trim();
    const step = API_STEPS[path.split('?')[0]] || 'Gọi AdsPower Local API';
    let response;
    try {
      const headers = { ...(body ? { 'content-type': 'application/json' } : {}), ...(key ? { authorization: `Bearer ${key}` } : {}) };
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: Object.keys(headers).length ? headers : undefined,
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(8_000)
      });
    } catch (error) {
      const cause = error.cause?.code;
      const reason = error.name === 'TimeoutError' || /TIMEOUT/i.test(String(cause || '')) ? 'AdsPower chưa trả lời trong thời gian chờ.'
        : cause === 'ECONNREFUSED' ? 'Không có dịch vụ AdsPower nhận kết nối ở cổng đã nhập.'
        : cause === 'ENOTFOUND' || cause === 'EAI_AGAIN' ? 'Máy này không phân giải được địa chỉ Local API.'
        : 'Không nhận được phản hồi từ AdsPower Local API.';
      throw adsPowerError({code:'ADSPOWER_NO_RESPONSE',step,reachable:false,reason,
        hint:'Mở AdsPower và đối chiếu địa chỉ trong API & MCP.'});
    }
    let payload;
    try { payload = parseRedactedJson(await response.text(), includeBrowserEndpoint); } catch {}
    const httpStatus = response.status;
    const apiCode = /^-?\d{1,10}$/.test(String(payload?.code ?? '')) ? Number(payload.code) : null;
    const reason = publicReason(payload?.msg || payload?.message, key);
    if (!response.ok || (apiCode !== null && apiCode !== 0)) {
      throw adsPowerError({code:'ADSPOWER_REQUEST_REJECTED',step,reachable:true,httpStatus,apiCode,reason,
        hint:rejectionHint(httpStatus,reason,Boolean(key))});
    }
    if (apiCode === null) {
      throw adsPowerError({code:'ADSPOWER_UNEXPECTED_RESPONSE',step,reachable:true,httpStatus,
        reason:'Địa chỉ có trả lời nhưng phản hồi không đúng định dạng AdsPower.',
        hint:'Kiểm tra đúng địa chỉ và cổng ở mục API & MCP.'});
    }
    const data = payload.data || {};
    return withStatus ? {data, httpStatus} : data;
  }

  async function checkConnection({ apiBase, apiKey } = {}) {
    const connection = {
      apiBase: normalizeAdsPowerApiBase(apiBase ?? config().apiBase),
      apiKey: String(apiKey || process.env.ADSPOWER_LOCAL_API_KEY || '').trim()
    };
    const checks = [];
    for (const path of ['/api/v1/user/list?page=1&page_size=1', '/api/v1/browser/local-active']) {
      if (checks.length) await new Promise(resolve=>setTimeout(resolve,1050));
      try {
        const result = await request(path, {connection, withStatus:true});
        checks.push({step:API_STEPS[path.split('?')[0]],ok:true,reachable:true,httpStatus:result.httpStatus,apiCode:0});
      } catch (error) {
        checks.push({step:error.step,ok:false,reachable:error.reachable===true,httpStatus:error.httpStatus,
          apiCode:error.apiCode,code:error.code,message:error.message});
        // An unreachable service, bad key or rate limit should not be called twice.
        break;
      }
    }
    return {ok:checks.every(item=>item.ok),reachable:checks.some(item=>item.reachable),
      apiKeyConfigured:Boolean(connection.apiKey),checkedAt:new Date().toISOString(),checks};
  }
  async function listProfiles() {
    requireApiMode();
    const profiles = [];
    for (let page = 1; page <= 50; page++) {
      const data = await request(`/api/v1/user/list?page=${page}&page_size=100`);
      const rows = Array.isArray(data.list) ? data.list : [];
      for (const row of rows) {
        const profileId = String(row.user_id || '');
        if (!profileId) continue;
        profiles.push({ id: profileId, name: String(row.name || 'Profile chưa đặt tên'), serialNumber: String(row.serial_number || ''), groupName: String(row.group_name || '') });
      }
      const pageSize = Number(data.page_size || 100);
      if (rows.length < pageSize || rows.length === 0) break;
      // Stay within AdsPower's documented local API request limits.
      if (page < 50) await new Promise(resolve => setTimeout(resolve, 1050));
    }
    const active = await request('/api/v1/browser/local-active');
    const activeIds = new Set((Array.isArray(active.list) ? active.list : []).map(row => String(row.user_id || '')).filter(Boolean));
    return profiles.map(profile => ({ ...profile, active: activeIds.has(profile.id) }));
  }
  async function openProfile(profileId) {
    const id = String(profileId || '').trim();
    if (!id) throw new Error('Chọn profile trước khi mở.');
    // The response is safely parsed with session/debug fields omitted.
    const active = await request('/api/v1/browser/local-active');
    if ((Array.isArray(active.list) ? active.list : []).some(row => String(row.user_id || '') === id)) return { opened: false, alreadyActive: true };
    await request(`/api/v1/browser/start?user_id=${encodeURIComponent(id)}`);
    return { opened: true, alreadyActive: false };
  }
  async function openBrowserSession(profileId) {
    const id = String(profileId || '').trim();
    if (!id) throw new Error('Chọn profile trước khi kết nối browser.');
    const active = await request(`/api/v1/browser/active?user_id=${encodeURIComponent(id)}`, { includeBrowserEndpoint: true });
    let endpoint = localBrowserEndpoint(active.ws?.puppeteer);
    const wasActive = String(active.status || '').toLowerCase() === 'active';
    let opened = false;
    if (!endpoint) {
      const started = await request(`/api/v1/browser/start?user_id=${encodeURIComponent(id)}`, { includeBrowserEndpoint: true });
      endpoint = localBrowserEndpoint(started.ws?.puppeteer);
      opened = !wasActive;
    }
    if (!endpoint) {
      const retry = await request(`/api/v1/browser/active?user_id=${encodeURIComponent(id)}`, { includeBrowserEndpoint: true });
      endpoint = localBrowserEndpoint(retry.ws?.puppeteer);
      if (!endpoint) throw new Error('AdsPower đã phản hồi nhưng không có endpoint browser cục bộ hợp lệ. Kiểm tra phiên bản Local API và profile đang mở.');
    }
    // Return the endpoint only to the in-memory browser connector.
    return { profileId: id, opened, alreadyActive: !opened, browserWSEndpoint: endpoint };
  }
  // Read the Local API's active-profile and CDP state without starting a
  // profile. The endpoint is returned only to the in-process CDP connector.
  async function inspectExistingBrowserSession(profileId) {
    const id = String(profileId || '').trim();
    if (!id) throw new Error('Chá»n profile AdsPower trÆ°á»›c khi kiá»ƒm tra.');
    const active = await request('/api/v1/browser/local-active');
    const isOpen = (Array.isArray(active.list) ? active.list : []).some(row => String(row.user_id || '') === id);
    if (!isOpen) return { profileId: id, apiReachable: true, profileOpen: false, endpointPresent: false, browserWSEndpoint: '' };
    let detail;
    try { detail = await request(`/api/v1/browser/active?user_id=${encodeURIComponent(id)}`, { includeBrowserEndpoint: true }); }
    catch (error) { return { profileId: id, apiReachable: true, profileOpen: true, endpointPresent: false, endpointError: String(error?.message || 'Không đọc được trạng thái CDP endpoint.') }; }
    const endpoint = localBrowserEndpoint(detail.ws?.puppeteer);
    return {
      profileId: id,
      apiReachable: true,
      profileOpen: true,
      endpointPresent: Boolean(endpoint),
      status: String(detail.status || ''),
      browserWSEndpoint: endpoint
    };
  }
  async function closeProfile(profileId) {
    const id = String(profileId || '').trim();
    if (!id) throw new Error('Thiếu profile ID khi đóng profile.');
    await request(`/api/v1/browser/stop?user_id=${encodeURIComponent(id)}`);
    return { closed: true };
  }
  function status() {
    const c = config();
    if (c.mode !== 'adspower_api') return { mode: 'manual', configured: false, connected: false, apiBase: '', message: 'Hỗ trợ thủ công · không gọi AdsPower Local API.' };
    let apiBase = '';
    try { apiBase = normalizeAdsPowerApiBase(c.apiBase); }
    catch (error) { return { mode: 'error', configured: false, connected: false, apiBase: '', message: error.message }; }
    return { mode: 'configured', configured: true, connected: false, apiBase, apiKeyConfigured: Boolean(process.env.ADSPOWER_LOCAL_API_KEY), message: 'Đã chọn AdsPower Local API · chưa kiểm tra kết nối.' };
  }
  return { status, checkConnection, listProfiles, openProfile, openBrowserSession, inspectExistingBrowserSession, closeProfile };
}

export const ADSPOWER_DEFAULT_BASE = DEFAULT_BASE;
