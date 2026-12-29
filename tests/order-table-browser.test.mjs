import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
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
const cases = [
  ['recognizes an ARIA grid at 720 pixels and ignores a hidden desktop clone',
    '<div hidden>'+grid(duplicate)+'</div>'+grid(id), 'awaiting_shipment'],
  ['pairs repeated sticky headers with the verified body inside the orders widget and ignores an unrelated body',
    body(duplicate)+'<div class="core-table"><div>'+heading+'</div><div>'+heading+'</div><div>'+body(id)+'</div></div>', ''],
  ['reports ambiguity across two visible Orders widgets',
    '<div class="core-table">'+heading+body(id)+'</div><div class="core-table">'+heading+body(duplicate)+'</div>', 'ambiguous'],
  ['recovers when the Orders body appears after rendering starts',
    '<div class="core-table">'+heading+'<div id="body"></div></div><script>setTimeout(()=>document.querySelector("#body").innerHTML='+JSON.stringify(body(id))+',300)</script>', '']
];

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
          assert.equal(result.rows.length,1);
          assert.equal(result.rows[0].orderId,id);
          assert.equal(result.personalDataRead,false);
        } finally { await tab.close(); }
      });
    }
  } finally { await browser.close(); }
});