import { inflateSync } from 'node:zlib';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const patterns = '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'.split(' ');
const fail = code => Object.assign(new Error(code), { code });

// TikTok's US shipping label is a single RGB image. Only accept a complete
// Code 128-C barcode with a valid checksum and the expected USPS number.
export function matchesUspsLabel(bytes, tracking) {
  if (!/^92\d{20}$/.test(tracking) || bytes.length > 5_000_000) return false;
  const pdf = bytes.toString('latin1');
  if (!pdf.startsWith('%PDF-') || !pdf.trimEnd().endsWith('%%EOF')
      || pdf.match(/\/Type\s*\/Page\b/g)?.length !== 1
      || pdf.match(/\/Subtype\s*\/Image\b/g)?.length !== 1) return false;
  const image = pdf.match(/<<(?:[^<>])*\/Subtype\s*\/Image\b[^<>]*>>\s*stream\r?\n/);
  if (!image || !/\/DeviceRGB\b/.test(image[0]) || !/\/FlateDecode\b/.test(image[0])
      || !/\/BitsPerComponent\s+8\b/.test(image[0]) || /\/DecodeParms\b/.test(image[0])) return false;
  const width = Number(image[0].match(/\/Width\s+(\d+)/)?.[1]);
  const height = Number(image[0].match(/\/Height\s+(\d+)/)?.[1]);
  if (!(width >= 400 && height >= 500 && width * height <= 10_000_000)) return false;
  let pixels;
  try {
    pixels = inflateSync(bytes.subarray(image.index + image[0].length), { maxOutputLength: width * height * 3 });
  } catch { return false; }
  if (pixels.length !== width * height * 3) return false;
  let matches = 0;
  for (let y = 0; y < height; y += Math.max(1, Math.floor(height / 120))) {
    const runs = [];
    let last = false;
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 3;
      const dark = pixels[offset] + pixels[offset + 1] + pixels[offset + 2] < 384;
      if (last !== dark || !runs.length) runs.push(0);
      runs[runs.length - 1]++;
      last = dark;
    }
    if (runs[0] <= 2 && last && runs.at(-1) <= 2) {
      runs.shift();
      runs.pop();
      last = false;
    }
    if (last || runs.length < 80 || runs.length > 155 || (runs.length - 9) % 6) continue;
    const bars = runs.slice(1, -1);
    const modules = (bars.length - 7) / 6 * 11 + 13;
    const pitch = bars.reduce((a,b) => a+b, 0) / modules;
    if (pitch < 2 || Math.min(runs[0], runs.at(-1)) < pitch * 5) continue;
    const widths = bars.map(n => Math.round(n / pitch));
    if (widths.some(n => n < 1 || n > 4) || widths.slice(-7).join('') !== patterns[106]) continue;
    const codes = [];
    for (let i = 0; i < bars.length - 7; i += 6) codes.push(patterns.indexOf(widths.slice(i,i+6).join('')));
    const checksum = codes.pop();
    if (codes[0] !== 105 || codes.some(n => n < 0) ||
        codes.reduce((sum, n, i) => sum + n * (i || 1), 0) % 103 !== checksum) continue;
    const data = codes.slice(1).map(n => n === 102 ? '|' : String(n).padStart(2,'0')).join('');
    if (data === '|' + tracking || /^\|420\d{5}\|92\d{20}$/.test(data) && data.endsWith(tracking)) matches++;
    else if (data.includes('|92')) return false;
  }
  return matches >= 3;
}

export async function downloadSellerLabel({page: orders, ui, shopName, orderId, tracking}) {
  if (!/^\d{15,24}$/.test(orderId) || !/^92\d{20}$/.test(tracking)) throw fail('LABEL_ID_UNVERIFIED');
  const origin = new URL(orders.url()).origin;
  if (origin !== 'https://seller-us.tiktok.com') throw fail('LABEL_HOST_UNSUPPORTED');
  await ui.verifyShop({page:orders, expectedShopName:shopName});
  const page = await orders.browser().newPage();
  let client, folder;
  const verify = async () => {
    if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname !== '/shipment/labels') throw fail('LABEL_PAGE_CHANGED');
    await ui.verifyShop({page, expectedShopName:shopName});
  };
  try {
    await page.goto(origin + '/shipment/labels', {waitUntil:'domcontentloaded', timeout:25000});
    await page.waitForSelector('table tbody tr', {timeout:15000});
    await verify();
    await ui.handleNotifications({page, expectedShopName:shopName, maxDismissals:0, ignorePassiveBanners:true});
    const batch = await page.evaluate(id => {
      const rows = [...document.querySelectorAll('tbody tr')].filter(row =>
        [...row.querySelectorAll('a')].some(a => a.innerText.trim() === id));
      if (rows.length !== 1) return '';
      const cells = [...rows[0].cells].map(cell => cell.innerText.trim());
      if (!cells.includes('Printed') || !cells.includes('USPS')) return '';
      return cells.join(' ').match(/\b\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d{2}:\d{2} [AP]M\b/)?.[0] || '';
    }, orderId);
    if (!batch) throw fail('LABEL_NOT_PRINTED');
    const history = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll('button')].filter(el => el.innerText.trim() === 'Print history' && el.getClientRects().length);
      if (buttons.length !== 1 || buttons[0].disabled) return false;
      buttons[0].click();
      return true;
    });
    if (!history) throw fail('LABEL_HISTORY_UNAVAILABLE');
    const selector = 'button[data-log_click_for="print_history_download_button"]';
    await page.waitForSelector(selector, {visible:true, timeout:10000});
    await verify();
    folder = await mkdtemp(join(tmpdir(),'shopflow-label-'));
    client = await page.createCDPSession();
    await client.send('Page.setDownloadBehavior',{behavior:'allow', downloadPath:folder});
    const clicked = await page.evaluate(({selector,batch}) => {
      const minute = batch.replace(/:\d\d [AP]M$/, '');
      const period = batch.slice(-2);
      const candidates = [...document.querySelectorAll(selector)].filter(button => {
        if (!button.getClientRects().length || button.disabled) return false;
        const card = button.parentElement?.parentElement?.parentElement;
        const lines = card?.innerText.split('\n').map(s => s.trim()) || [];
        return lines.includes('Shipping label - 1 package') && lines.includes('1 printed')
          && lines.some(line => line.startsWith(minute + ':') && line.endsWith(period))
          && lines.filter(line => /\.pdf$/i.test(line)).length === 1;
      });
      if (candidates.length !== 1) return false;
      candidates[0].click();
      return true;
    }, {selector,batch});
    if (!clicked) throw fail('LABEL_HISTORY_AMBIGUOUS');
    const deadline = Date.now()+18000;
    while (Date.now() < deadline) {
      const files = await readdir(folder);
      if (files.length === 1 && /\.pdf$/i.test(files[0])) {
        const bytes = await readFile(join(folder,files[0]));
        if (!matchesUspsLabel(bytes,tracking)) throw fail('LABEL_BARCODE_MISMATCH');
        return bytes;
      }
      await new Promise(resolve => setTimeout(resolve,250));
    }
    throw fail('LABEL_DOWNLOAD_TIMEOUT');
  } finally {
    if (client) await client.detach().catch(()=>{});
    await page.close().catch(()=>{});
    if (folder) await rm(folder,{recursive:true,force:true,maxRetries:2});
  }
}
