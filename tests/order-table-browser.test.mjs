import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { locateOrdersTable } from '../integrations/order-table-structure.mjs';
import { createSellerCenterUiAdapter } from '../integrations/seller-center-ui.mjs';

const require = createRequire(import.meta.url);
const chromePath = process.env.SHOPFLOW_TEST_CHROME;
const host = 'seller-us.tiktok.com';
const adapter = createSellerCenterUiAdapter({ localReadTest:true, allowedHosts:[host] });
const fixtureUrl = 'https://' + host + '/order?tab=all';
const id = '577000000000001234';
const duplicate = '577000000000009999';
const grid = id => '<div role="grid"><div role="row"><span role="columnheader">Mã đơn hàng</span><span role="columnheader">Trạng thái</span></div><div role="row"><span role="gridcell">'+id+'</span><span role="gridcell">Chờ gửi<br>24 giờ</span></div></div>';
const heading = '<table><thead><tr><th></th><th title="Order">Order<br>Sort</th><th aria-label="Order status">State</th></tr></thead></table>';
const body = rowId => '<table><tbody><tr><td><input type="checkbox" aria-label="Select"></td><td>'+rowId+'<br>12/28/2026</td><td>Awaiting collection</td></tr></tbody></table>';
const orderCard = (rowId, status, date) => '<section class="order-card"><div>Order ID: '+rowId+'</div><div>Amber Leopard Print Nails × 1</div><div>'+status+'</div><div>'+date+'</div><div>Seller SKU: NAIL-1</div></section>';
const cases = [
  ['recognizes an ARIA grid at 720 pixels and ignores a hidden desktop clone',
    '<div hidden>'+grid(duplicate)+'</div>'+grid(id), 'awaiting_shipment'],
  ['pairs repeated sticky headers with the verified body inside the orders widget and ignores an unrelated body',
    body(duplicate)+'<div class="core-table"><div>'+heading+'</div><div>'+heading+'</div><div>'+body(id)+'</div></div>', ''],
  ['reports ambiguity across two visible Orders widgets',
    '<div class="core-table">'+heading+body(id)+'</div><div class="core-table">'+heading+body(duplicate)+'</div>', 'ambiguous'],
  ['reads responsive order cards when TikTok renders no column headers',
    orderCard(id, 'Awaiting collection', '11/17/2026 4:49:19 PM')+orderCard(duplicate, 'Completed', '11/08/2026 8:28:26 AM'), ''],
  ['recovers when the Orders body appears after rendering starts',
    '<div class="core-table">'+heading+'<div id="body"></div></div><script>setTimeout(()=>document.querySelector("#body").innerHTML='+JSON.stringify(body(id))+',300)</script>', '']
];

test('order-card fallback identifies only a grouped Order ID and status without table headers', () => {
  class Element {
    constructor(text = '', children = []) {
      this.text = text;
      this.children = children;
      this.parentElement = null;
      for (const child of children) child.parentElement = this;
    }
    get innerText() { return this.text || this.children.map(child => child.innerText).filter(Boolean).join('\n'); }
    get textContent() { return this.innerText; }
    getClientRects() { return [{}]; }
    closest() { return null; }
    querySelectorAll(selector) {
      const all = [];
      const visit = node => { for (const child of node.children) { all.push(child); visit(child); } };
      visit(this);
      return selector === 'body *' ? all : [];
    }
    getAttribute() { return null; }
  }
  const bodyRoot = new Element('', [
    new Element('', [new Element('Order ID: '+id), new Element('Amber Leopard Nails × 1'), new Element('Awaiting collection'), new Element('11/17/2026 4:49:19 PM')]),
    new Element('', [new Element('Order ID: '+duplicate), new Element('Fall Amber Nails × 1'), new Element('Completed'), new Element('11/08/2026 8:28:26 AM')])
  ]);
  const oldDocument = globalThis.document;
  const oldGetComputedStyle = globalThis.getComputedStyle;
  globalThis.document = { body: bodyRoot, querySelectorAll: selector => selector === 'body *' ? bodyRoot.querySelectorAll(selector) : [] };
  globalThis.getComputedStyle = () => ({ visibility: 'visible' });
  try {
    const result = locateOrdersTable({ aliases: {}, statusNames: ['awaiting collection', 'completed'], limit: null });
    assert.equal(result.info.cardRows, true);
    assert.deepEqual(result.rows.map(row => [row.orderId,row.status,row.placedAt]), [
      [id,'Awaiting collection','2026-11-17'],
      [duplicate,'Completed','2026-11-08']
    ]);
  } finally {
    if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument;
    if (oldGetComputedStyle === undefined) delete globalThis.getComputedStyle; else globalThis.getComputedStyle = oldGetComputedStyle;
  }
});

test('Orders layout in a Chromium browser', {
  skip: chromePath ? false : 'Set SHOPFLOW_TEST_CHROME to a local Chromium executable.'
}, async t => {
  const puppeteer = require('puppeteer-core');
  const browser = await puppeteer.launch({
    executablePath:chromePath,
    headless:true
  });
  try {
    for (const [name,html,status] of cases) {
      await t.test(name,async () => {
        const tab = await browser.newPage();
        try {
          await tab.setViewport({width:720,height:850,deviceScaleFactor:1});
          await tab.setContent(html);
          const page = new Proxy(tab,{get(target,key) {
            if (key==='url') return () => fixtureUrl;
            const value = Reflect.get(target,key,target);
            return typeof value==='function' ? value.bind(target) : value;
          }});
          if (status==='ambiguous') {
            await assert.rejects(adapter.readOrderPreview({page}),error => error.code==='SELLER_CENTER_LAYOUT_CHANGED' && error.message.includes('nhiều bảng'));
            return;
          }
          const result = await adapter.readOrderPreview({page,status});
          assert.equal(result.rows.length,status ? 1 : name.includes('responsive order cards') ? 2 : 1);
          assert.equal(result.rows[0].orderId,id);
          if (name.includes('responsive order cards')) {
            assert.equal(result.rows[0].status,'Awaiting collection');
            assert.equal(result.rows[0].placedAt,'2026-11-17');
            assert.equal(result.rows[1].orderId,duplicate);
            assert.equal(result.rows[1].status,'Completed');
          }
          assert.equal(result.personalDataRead,false);
        } finally { await tab.close(); }
      });
    }
  } finally { await browser.close(); }
});
