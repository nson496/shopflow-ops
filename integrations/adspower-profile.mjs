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
  function value() {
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
        if (!allowedKeys.has(String(key).toLowerCase())) i = skipJsonValue(source, i);
        else object[key] = value();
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
        array.push(value());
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

function safeBase(value) {
  let url;
  try { url = new URL(String(value || DEFAULT_BASE)); }
  catch { throw new Error('URL AdsPower Local API không hợp lệ.'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'http:' || !['localhost', 'local.adspower.net', '127.0.0.1', '::1', '[::1]'].includes(host) || url.username || url.password || url.search || url.hash) {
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

export function createAdsPowerProfileAdapter({ getConfig, fetchImpl = fetch }) {
  function config() { return getConfig() || {}; }
  function requireApiMode() {
    if (config().mode !== 'adspower_api') throw new AdsPowerManualModeError();
    return safeBase(config().apiBase || DEFAULT_BASE);
  }
  async function request(path, { method = 'GET', body, includeBrowserEndpoint = false } = {}) {
    const base = requireApiMode();
    let response;
    try {
      const headers = { ...(body ? { 'content-type': 'application/json' } : {}), ...(process.env.ADSPOWER_LOCAL_API_KEY ? { authorization: `Bearer ${String(process.env.ADSPOWER_LOCAL_API_KEY).trim()}` } : {}) };
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: Object.keys(headers).length ? headers : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(8_000)
      });
    } catch {
      throw new Error('Không kết nối được AdsPower Local API. Kiểm tra AdsPower đang mở, Local API đang bật, quyền truy cập và port/cấu hình.');
    }
    if (!response.ok) throw new Error(`AdsPower Local API trả HTTP ${response.status}. Kiểm tra AdsPower, quyền Local API và port.`);
    let payload;
    try { payload = parseRedactedJson(await response.text(), includeBrowserEndpoint); }
    catch { throw new Error('AdsPower Local API trả phản hồi không đọc được. Kiểm tra phiên bản và tài liệu Local API.'); }
    if (Number(payload?.code) !== 0) throw new Error('AdsPower Local API từ chối yêu cầu. Kiểm tra AdsPower đang mở, Local API đã bật, quyền truy cập và port/cấu hình.');
    return payload.data || {};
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
    try { apiBase = safeBase(c.apiBase || DEFAULT_BASE); }
    catch (error) { return { mode: 'error', configured: false, connected: false, apiBase: '', message: error.message }; }
    return { mode: 'configured', configured: true, connected: false, apiBase, apiKeyConfigured: Boolean(process.env.ADSPOWER_LOCAL_API_KEY), message: 'Đã chọn AdsPower Local API · chưa kiểm tra kết nối.' };
  }
  return { status, listProfiles, openProfile, openBrowserSession, inspectExistingBrowserSession, closeProfile };
}

export const ADSPOWER_DEFAULT_BASE = DEFAULT_BASE;
