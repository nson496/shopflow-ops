import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const safeError = (code, message) => Object.assign(new Error(message), { code });

function localEndpoint(value) {
  try {
    const url = new URL(String(value || ''));
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host) || url.username || url.password || url.search || url.hash || !url.pathname.startsWith('/devtools/browser/')) return null;
    return url;
  } catch { return null; }
}

export const isLocalBrowserCdpEndpoint = value => Boolean(localEndpoint(value));

function normalizedHosts(values) {
  return [...new Set((Array.isArray(values) ? values : String(values || '').split(','))
    .map(value => String(value || '').trim().toLowerCase())
    .filter(value => value.length <= 253 && value.split('.').length >= 2
      && value.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))))];
}

function hostMatches(url, allowedHosts) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return allowedHosts.includes(host);
  } catch { return false; }
}

function pathnameMatches(url, allowedPathnames, allowedPathnamePrefixes) {
  if (!allowedPathnames.length && !allowedPathnamePrefixes.length) return true;
  try {
    const pathname = new URL(url).pathname;
    return allowedPathnames.includes(pathname) || allowedPathnamePrefixes.some(prefix => pathname === prefix || pathname.startsWith(`${prefix.replace(/\/$/, '')}/`));
  }
  catch { return false; }
}

function safePageInfo(page, index, allowedHosts) {
  let url = '', domain = '';
  try {
    const parsed = new URL(page.url());
    domain = parsed.hostname.toLowerCase();
    const allowlisted = allowedHosts.includes(domain);
    if (allowlisted) {
      parsed.username = ''; parsed.password = ''; parsed.search = ''; parsed.hash = '';
      url = parsed.href.slice(0, 400);
    } else domain = '';
  } catch {}
  const allowlisted = Boolean(domain && allowedHosts.includes(domain));
  return (allowlisted ? Promise.resolve().then(() => page.title()).catch(() => '') : Promise.resolve('')).then(title => ({
    index,
    url,
    domain,
    title: String(title || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160),
    allowlisted
  }));
}

/**
 * Connects Puppeteer to AdsPower's local CDP endpoint. It never launches a
 * browser and only returns a tab already open on an explicitly allowed host.
 */
export function createPuppeteerCdpConnector({ loadPuppeteer = () => import('puppeteer-core'), allowedHosts = [], allowedPathnames = [], allowedPathnamePrefixes = [] } = {}) {
  const hosts = normalizedHosts(allowedHosts);
  const validPath = value => typeof value === 'string' && /^\/[a-z0-9/_-]*$/i.test(value) && !value.includes('//');
  if (!Array.isArray(allowedPathnames) || allowedPathnames.some(value => !validPath(value))
    || !Array.isArray(allowedPathnamePrefixes) || allowedPathnamePrefixes.some(value => !validPath(value))) {
    throw new TypeError('CDP path allowlists must contain safe exact paths or prefixes.');
  }
  const paths = [...new Set(allowedPathnames)];
  const prefixes = [...new Set(allowedPathnamePrefixes)];
  let modulePromise;

  function runtimeAvailable() {
    try { require.resolve('puppeteer-core'); return true; }
    catch { return false; }
  }

  async function puppeteer() {
    modulePromise ||= Promise.resolve().then(loadPuppeteer);
    const loaded = await modulePromise;
    return loaded.default || loaded.puppeteer || loaded;
  }

  async function inspect({ browserWSEndpoint, signal }) {
    const endpoint = localEndpoint(browserWSEndpoint);
    if (!hosts.length) throw safeError('SELLER_CENTER_DOMAIN_NOT_CONFIGURED', 'Seller Center host allowlist is empty; CDP attachment is disabled.');
    if (!endpoint) throw safeError('ADSPOWER_CDP_ENDPOINT_REJECTED', 'AdsPower không trả endpoint CDP loopback hợp lệ.');
    let browser;
    let disconnected = false;
    const disconnect = () => {
      signal?.removeEventListener('abort', abort);
      if (!browser || disconnected) return;
      disconnected = true;
      return browser.disconnect();
    };
    const abort = () => { void Promise.resolve().then(disconnect).catch(() => {}); };
    try {
      const runtime = await puppeteer();
      signal?.throwIfAborted();
      if (typeof runtime?.connect !== 'function') throw new Error('Puppeteer runtime không hỗ trợ kết nối CDP.');
      browser = await runtime.connect({ browserWSEndpoint: endpoint.href, defaultViewport: null, protocolTimeout: 25_000 });
      signal?.throwIfAborted();
      signal?.addEventListener('abort', abort, { once: true });
      const pages = (await browser.pages()).filter(page => !page.isClosed());
      const matches = pages.filter(page => hostMatches(page.url(), hosts) && pathnameMatches(page.url(), paths, prefixes));
      const tabs = await Promise.all(matches.slice(0, 20).map((page, index) => safePageInfo(page, index, hosts)));
      return {
        connected: true,
        tabs,
        matchingTabCount: matches.length,
        inspectedTabCount: Math.min(matches.length, 20),
        page: matches.length === 1 ? matches[0] : null,
        openOrders: async () => {
          if (hosts.length !== 1 || !pathnameMatches('https://' + hosts[0] + '/order', paths, prefixes)) {
            throw safeError('SELLER_CENTER_PAGE_REQUIRED', 'Chưa có cấu hình trang Orders.');
          }
          const page = await browser.newPage();
          try {
            await page.setViewport?.({width:1440,height:900,deviceScaleFactor:1});
            await page.goto('https://' + hosts[0] + '/order?selected_sort=1&tab=all&view_mode=orders',
              {waitUntil:'domcontentloaded',timeout:25000});
            await page.waitForSelector(
              'table tbody tr,[role="table"] [role="row"],[role="grid"] [role="row"],[role="treegrid"] [role="row"]',
              {visible:true,timeout:18000}
            );
            await page.waitForNetworkIdle?.({idleTime:450, timeout:3500}).catch(() => {});
            const destination = new URL(page.url());
            if (destination.origin !== 'https://' + hosts[0] || destination.pathname !== '/order' ||
                destination.searchParams.get('tab') !== 'all' || destination.searchParams.has('order_status[]')) {
              throw safeError('SELLER_CENTER_PAGE_REQUIRED','Không mở được danh sách All.');
            }
            return page;
          } catch (error) {
            await page.close().catch(()=>{});
            if (error?.name === 'TimeoutError') {
              throw safeError('SELLER_CENTER_ORDERS_PAGE_TIMEOUT', 'Seller Center tải danh sách Orders quá lâu trước khi bắt đầu quét.');
            }
            throw error;
          }
        },
        disconnect: async () => disconnect()
      };
    } catch (error) {
      try { await disconnect(); } catch {}
      signal?.throwIfAborted();
      if (error?.code) throw error;
      const missingRuntime = /cannot find package|module_not_found|cannot find module/i.test(String(error?.message || ''));
      throw safeError(missingRuntime ? 'PUPPETEER_RUNTIME_MISSING' : 'ADSPOWER_BROWSER_CONNECT_FAILED', missingRuntime
        ? 'Chưa cài puppeteer-core. Chạy npm install rồi khởi động lại ShopFlow.'
        : 'Không thể gắn Puppeteer vào browser AdsPower; kiểm tra runtime và phiên profile.');
    }
  }

  async function connectDaily({ browserWSEndpoint, signal }) {
    signal?.throwIfAborted();
    const inspected = await inspect({browserWSEndpoint});
    let page;
    try {
      signal?.throwIfAborted();
      page = await inspected.openOrders();
      signal?.throwIfAborted();
      let cleanup;
      const disconnect = () => {
        signal?.removeEventListener('abort', onAbort);
        cleanup ||= page.close().finally(() => inspected.disconnect());
        return cleanup;
      };
      const onAbort = () => { void disconnect().catch(() => {}); };
      signal?.addEventListener('abort', onAbort, { once:true });
      return {page, disconnect};
    } catch (error) {
      try { await page?.close(); } catch {}
      await inspected.disconnect();
      throw error;
    }
  }

  async function connect({ browserWSEndpoint, signal }) {
    const inspected = await inspect({ browserWSEndpoint, signal });
    if (!hosts.length || inspected.matchingTabCount !== 1) {
      await inspected.disconnect();
      const code = !hosts.length ? 'SELLER_CENTER_DOMAIN_NOT_CONFIGURED' : inspected.matchingTabCount > 1 ? 'SELLER_CENTER_TAB_AMBIGUOUS' : 'SELLER_CENTER_PAGE_REQUIRED';
      const message = !hosts.length ? 'Chưa cấu hình domain Seller Center được phép; không tự chọn tab browser.'
        : inspected.matchingTabCount > 1 ? 'Có nhiều tab Seller Center phù hợp; hãy giữ lại một tab đúng shop rồi thử lại.'
          : 'Profile đã kết nối nhưng chưa mở đúng trang Seller Center. Hãy mở trang trong profile rồi thử lại.';
      throw Object.assign(safeError(code, message), { details: { browserConnected: true, tabs: inspected.tabs, matchingTabCount: inspected.matchingTabCount } });
    }
    return { page: inspected.page, disconnect: inspected.disconnect };
  }

  return {
    connect,
    connectDaily,
    inspect,
    status() {
      const installed = runtimeAvailable();
      return {
        runtime: 'puppeteer-core',
        runtimeAvailable: installed,
        allowedSellerCenterHosts: hosts,
        ready: installed && hosts.length > 0,
        message: !installed
          ? 'Chưa cài puppeteer-core; chạy npm install để có CDP connector.'
          : !hosts.length
            ? 'Chưa cấu hình domain Seller Center được phép; connector không tự chọn tab.'
            : 'CDP connector chỉ gắn vào tab Seller Center đang mở trong profile AdsPower.'
      };
    }
  };
}
