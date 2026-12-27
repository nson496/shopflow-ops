import { isLocalBrowserCdpEndpoint } from './puppeteer-cdp-connector.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });

// Read address-bar hostnames only. No navigation, page content, browser launch or profile close.
export async function inspectExistingProfileHostnames({ browserWSEndpoint, loadPuppeteer = () => import('puppeteer-core') } = {}) {
  if (!isLocalBrowserCdpEndpoint(browserWSEndpoint)) throw fail('ADSPOWER_CDP_ENDPOINT_REJECTED', 'AdsPower chưa trả CDP endpoint loopback hợp lệ.');
  let browser;
  try {
    const loaded = await loadPuppeteer();
    const puppeteer = loaded.default || loaded.puppeteer || loaded;
    if (typeof puppeteer?.connect !== 'function') throw fail('PUPPETEER_RUNTIME_MISSING', 'Chưa có runtime CDP để kiểm tra Profile.');
    browser = await puppeteer.connect({ browserWSEndpoint, defaultViewport: null, protocolTimeout: 15_000 });
    const pages = (await browser.pages()).filter(page => !page.isClosed());
    const hostnames = [...new Set(pages.map(page => {
      try { const url = new URL(page.url()); return url.protocol === 'https:' ? url.hostname.toLowerCase() : ''; }
      catch { return ''; }
    }).filter(Boolean))];
    return { cdpConnected: true, tabCount: pages.length, hostnames, sellerCenterTabVerified: false, shopOnPageVerified: false };
  } catch (error) {
    if (error?.code) throw error;
    throw fail('ADSPOWER_BROWSER_CONNECT_FAILED', 'Không kết nối hoặc đọc được danh sách tab của Profile qua CDP.');
  } finally {
    try { await browser?.disconnect(); } catch {}
  }
}
