import test from 'node:test';
import assert from 'node:assert/strict';
import { createSellerCenterUiAdapter, sameOrderSnapshot } from '../integrations/seller-center-ui.mjs';

const locatorList = items => ({
  count: async () => items.length,
  nth: index => items[index],
  first: () => items[0],
  elementHandle: async index => items[index] || null,
  allTextContents: async () => items.map(item => typeof item === 'string' ? item : item.text),
  isVisible: async () => true,
  isDisabled: async () => items[0]?.isDisabled ? items[0].isDisabled() : true,
  click: async () => items[0]?.click?.()
});

function fakePage({ headers, row, url = 'https://seller-us.tiktok.com/orders', shopName = 'Shop US', onRead = () => {} }) {
  const cells = row.map((text, index) => ({
    innerText: async () => { onRead(index); return String(text); },
    getByRole: role => role === 'link' && index === headers.indexOf('Shipping label') && text
      ? locatorList([{ getAttribute: async () => 'https://seller-us.tiktok.com/label/123' }])
      : locatorList([])
  }));
  const table = { getByRole: role => role === 'columnheader'
    ? locatorList(headers.map(text => ({ text })))
    : role === 'row'
      ? locatorList([{ getByRole: innerRole => innerRole === 'cell' ? locatorList(cells) : locatorList([]) }])
      : locatorList([]) };
  return {
    url: () => url,
    title: async () => 'Orders',
    getByText: () => locatorList([]),
    getByRole(role, options = {}) {
      if (role === 'heading') return locatorList([]);
      if (role === 'table') return locatorList([table]);
      if (role === 'button' && options.name instanceof RegExp) return locatorList([{ isDisabled: async () => true }]);
      if (role === 'button' && options.name === shopName && options.exact) return locatorList([{ isVisible: async () => true }]);
      return locatorList([]);
    }
  };
}

function paginatedFakePage({pages,url='https://seller-us.tiktok.com/orders',shopName='Shop US',stuck=false,missingNext=false}){
  let pageIndex=0;
  const makeTable=pageData=>{
    const rows=pageData.rows.map(row=>({getByRole:role=>role==='cell'?locatorList(row.map(text=>({innerText:async()=>String(text),getByRole:()=>locatorList([])}))):locatorList([])}));
    return {getByRole:role=>role==='columnheader'?locatorList(pageData.headers.map(text=>({text}))):role==='row'?locatorList(rows):locatorList([])};
  };
  return {
    url:()=>url,title:async()=>'Orders',getByText:()=>locatorList([]),
    getByRole(role,options={}){
      if(role==='heading')return locatorList([]);
      if(role==='table')return locatorList([makeTable(pages[pageIndex])]);
      if(role==='button'&&options.name instanceof RegExp){
        if(missingNext)return locatorList([]);
        return locatorList([{isDisabled:async()=>pageIndex===pages.length-1,click:async()=>{if(!stuck)pageIndex=Math.min(pageIndex+1,pages.length-1);}}]);
      }
      if(role==='button'&&options.name===shopName&&options.exact)return locatorList([{isVisible:async()=>true}]);
      return locatorList([]);
    }
  };
}

const headers = ['Order ID', 'Order status', 'Order date', 'Line item ID', 'Product name', 'Variation', 'Seller SKU', 'Quantity', 'Tracking number', 'Shipping label'];

test('dispatch countdown below a recognized status does not hide new or collection orders', async () => {
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  for (const status of ['Awaiting shipment', 'Awaiting collection']) {
    const page = fakePage({ headers, row: ['777777777777777661', status + '\nShip in 3 hours 42 minutes', '', '', '', '', '', '', '', ''] });
    const result = await adapter.readOrderPreview({ page, status });
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].status, status);
    assert.equal(result.rows[0].orderId, '777777777777777661');
  }
  const unrecognized = fakePage({ headers, row: ['777777777777777661', 'Review required\nAwaiting shipment', '', '', '', '', '', '', '', ''] });
  assert.equal((await adapter.readOrderPreview({ page: unrecognized, status: 'Awaiting shipment' })).rows.length, 0);
});

test('Puppeteer cell locator preserves status line breaks before canonical status extraction', async () => {
  const handle = (text = '', children = {}) => ({
    evaluate: async fn => fn({ innerText: text, textContent: text }),
    $$: async selector => children[selector.match(/\[role="([^"]+)"/)?.[1]] || []
  });
  const cells = ['777777777777777662', 'Awaiting shipment\nShip in 3 hours 42 minutes', '', '', '', '', '', '', '', ''].map(text => handle(text));
  const table = handle('', { columnheader: headers.map(text => handle(text)), row: [handle('', { cell: cells })] });
  const page = {
    url: () => 'https://seller-us.tiktok.com/order', title: async () => 'Orders', evaluate: async () => false,
    $$: async selector => selector.includes('[role="table"]') ? [table] : []
  };
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  const result = await adapter.readOrderPreview({ page, status: 'awaiting_shipment' });
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].status, 'Awaiting shipment');
});

test('order list comparison ignores row reordering and detects changed contents', () => {
  const first = [
    { orderId: '777777777777777681', status: 'Awaiting shipment', placedAt: '12/29/2026' },
    { orderId: '777777777777777682', status: 'Awaiting shipment', placedAt: '12/29/2026' }
  ];
  assert.equal(sameOrderSnapshot(first,[...first].reverse()),true);
  assert.equal(sameOrderSnapshot(first,[first[0],{...first[1],orderId:'777777777777777683'}]),false);
});test('full detail scan accepts an explicitly verified zero-result first page', async () => {
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  const page = fakePage({ headers, row: [] });
  page.$$ = async () => [];
  page.evaluate = async () => true;
  const result = await adapter.readAllOrderDetails({ page, shopName: 'Shop US', status: 'awaiting_shipment' });
  assert.deepEqual(result.orders, []);
  assert.equal(result.pagesRead, 1);
  assert.equal(result.paginationComplete, true);
  assert.equal(result.writeEnabled, false);
});

test('full detail scan never treats missing or unreadable empty-list evidence as zero orders', async () => {
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  for (const evaluate of [undefined, async () => false, async () => { throw new Error('loading'); }]) {
    const page = fakePage({ headers, row: [] });
    page.$$ = async () => [];
    page.evaluate = evaluate;
    await assert.rejects(adapter.readAllOrderDetails({ page, shopName: 'Shop US' }), error => error.code === 'SELLER_CENTER_PAGINATION_UNCERTAIN');
  }
});

test('zero-result detection requires visible count, table empty state, and no spinner', async () => {
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  for (const evidence of [
    { count: 'Found 0 orders', empty: 'No orders yet', ok: true },
    { count: 'Found 2 orders', empty: 'No orders yet', ok: false },
    { count: 'Found 0 orders', empty: '', ok: false },
    { count: 'Found 0 orders', empty: 'No orders yet', loading: true, ok: false },
    { count: 'Found 0 orders', empty: 'No orders yet', hidden: true, ok: false }
  ]) {
    const page = fakePage({ headers, row: [] });
    page.$$ = async () => [];
    page.evaluate = async fn => {
      const priorDocument = globalThis.document, priorStyle = globalThis.getComputedStyle;
      const element = text => ({ innerText: text, matches: () => true, getClientRects: () => evidence.hidden ? [] : [{}] });
      globalThis.document = { querySelectorAll: selector => selector === 'span,div,p' ? [element(evidence.count)]
        : selector === 'table,[role="table"],.custom_scroll_table' ? [element(evidence.empty)] : evidence.loading ? [element('Loading')] : [] };
      globalThis.getComputedStyle = () => ({ visibility: 'visible' });
      try { return fn(); }
      finally { globalThis.document = priorDocument; globalThis.getComputedStyle = priorStyle; }
    };
    const scan = adapter.readAllOrderDetails({ page, shopName: 'Shop US' });
    if (evidence.ok) assert.equal((await scan).paginationComplete, true);
    else await assert.rejects(scan, error => error.code === 'SELLER_CENTER_PAGINATION_UNCERTAIN');
  }
});

test('Seller Center UI adapter verifies shop by exact accessible button name and reads only mapped order fields', async () => {
  const adapter = createSellerCenterUiAdapter({ authorizationVerified: true, allowedHosts: ['seller-us.tiktok.com'] });
  const page = fakePage({ headers, row: ['001234', 'Awaiting shipment', '2026-12-15 08:20', '', 'Nail set', 'M', 'SKU-1', '2', 'TRACK-1', 'Download'] });
  assert.deepEqual(await adapter.verifyShop({ page, expectedShopId: 'shop-us', expectedShopName: 'Shop US' }), { verified: true, shopId: 'shop-us', shopName: 'Shop US' });
  const result = await adapter.readOrders({ page, status: 'awaiting shipment' });
  assert.equal(result.source, 'seller-center-ui');
  assert.equal(result.paginationComplete, true);
  assert.equal(result.pagesRead, 1);
  assert.equal(result.orders.length, 1);
  assert.equal(result.orders[0].orderId, '001234');
  assert.equal(result.orders[0].tracking, 'TRACK-1');
  assert.equal(result.orders[0].labelAvailable, true);
  assert.equal(result.orders[0].items[0].lineId, '');
  assert.equal(result.orders[0].items[0].lineItemReview, true);
  assert.equal(result.orders[0].needsLineItemReview, true);
  await assert.rejects(adapter.readOrders({ page, requireStableLineIds: true }), error => error.code === 'SELLER_CENTER_LINE_ITEM_REVIEW_REQUIRED');
});

test('shop verification falls back to one exact visible navigation button when its accessible name is decorated', async () => {
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  const originalStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
  const page = fakePage({ headers, row: [], shopName: 'Example Nail Shop' });
  const navButton = {
    evaluate: async (fn, wanted) => fn({
      innerText: wanted,
      getBoundingClientRect: () => ({ width: 80, height: 24 }),
      getAttribute: () => null
    }, wanted)
  };
  const originalGetByRole = page.getByRole;
  page.getByRole = (role, options = {}) => role === 'button' && options.exact && options.name === 'Example Nail Shop'
    ? locatorList([])
    : originalGetByRole(role, options);
  page.$$ = async selector => selector === 'nav [role="button"]' ? [navButton] : [];
  try {
    assert.deepEqual(await adapter.verifyShop({ page, expectedShopId: 'shop-us', expectedShopName: 'Example Nail Shop' }), {
      verified: true, shopId: 'shop-us', shopName: 'Example Nail Shop'
    });
    page.$$ = async selector => selector === 'nav [role="button"]' ? [navButton, navButton] : [];
    await assert.rejects(adapter.verifyShop({ page, expectedShopId: 'shop-us', expectedShopName: 'Example Nail Shop' }), error => error.code === 'SHOP_VERIFICATION_REQUIRED');
  } finally { globalThis.getComputedStyle = originalStyle; }
});

test('read-only order preview reads only recognized order fields and leaves unknown personal columns masked', async () => {
  const adapter = createSellerCenterUiAdapter({ authorizationVerified: true, allowedHosts: ['seller-us.tiktok.com'] });
  const previewHeaders = ['Order ID', 'Order status', 'Buyer name', 'Order date', 'Product name', 'Quantity'];
  const readIndexes = [];
  const page = fakePage({
    headers: previewHeaders,
    row: ['001234', 'Awaiting shipment', 'Sensitive Buyer Name', '2026-12-15', 'Nail set', '2'],
    onRead: index => readIndexes.push(index)
  });
  const result = await adapter.readOrderPreview({ page });
  assert.deepEqual(result.headers, previewHeaders);
  assert.equal(result.scope, 'current-page-only');
  assert.equal(result.personalDataRead, false);
  assert.deepEqual(readIndexes, [0, 1, 3, 4, 5]);
  assert.equal(JSON.stringify(result).includes('Sensitive Buyer Name'), false);
  assert.equal(result.rows[0].orderId, '001234');
});

test('USPS comparison only accepts one full number on the requested collection order', async () => {
  const adapter=createSellerCenterUiAdapter({authorizationVerified:true,allowedHosts:['seller-us.tiktok.com']});
  const order='123456789123456789', tracking='9200123456789012345678';
  for(const [method,target,expected] of [['USPS, '+tracking,order,tracking],['USPS, '+tracking,'other',''],['USPS, '+tracking+'…',order,''],['USPS, '+tracking+' USPS, '+tracking,order,'']]){
    const page=fakePage({headers:['Order','Order status','Shipping method'],row:[order,'Awaiting collection',method]});
    const preview=await adapter.readOrderPreview({page,labelOrderId:target});
    assert.equal(preview.rows[0].tracking,expected);
  }
});

test('current Seller Center summary list previews an unambiguous Order ID without reading Customer and blocks order sync', async () => {
  const adapter = createSellerCenterUiAdapter({ authorizationVerified: true, allowedHosts: ['seller-us.tiktok.com'] });
  const summaryHeaders = ['', 'Order', 'Customer', 'Items', 'Order status', 'Shipping method', 'Delivery option'];
  const readIndexes = [];
  const page = fakePage({
    headers: summaryHeaders,
    row: ['', '777777777777777655 Thursday 10:10:12 PM', 'Sensitive Buyer Name', '1 item', 'Awaiting collection', 'TikTok Shipping', 'Standard Shipping'],
    onRead: index => readIndexes.push(index)
  });
  const preview = await adapter.readOrderPreview({ page });
  assert.equal(preview.rows[0].orderId, '777777777777777655');
  assert.equal(preview.rows[0].status, 'Awaiting collection');
  assert.equal(preview.rows[0].needsLineItemReview, true);
  assert.deepEqual(readIndexes, [1, 4]);
  assert.equal(JSON.stringify(preview).includes('Sensitive Buyer Name'), false);
  await assert.rejects(adapter.readOrders({ page }), error => error.code === 'SELLER_CENTER_ORDER_DETAIL_REQUIRED');

  const ambiguous = fakePage({ headers: summaryHeaders, row: ['', '777777777777777655 777777777777777656', 'Buyer', '1 item', 'Awaiting collection', '', ''] });
  await assert.rejects(adapter.readOrderPreview({ page: ambiguous }), error => error.code === 'SELLER_CENTER_ORDER_ID_AMBIGUOUS');
});

function orderDetailFixture({ orderId = '777777777777777655', headers = ['Line item ID', 'Product name', 'Buyer', 'Variation', 'Seller SKU', 'Quantity'], rows = [['line-1', 'Nail set', 'PRIVATE BUYER', 'Medium', 'NAIL-1', '2']] } = {}) {
  const readIndexes = [];
  const rowHandles = rows.map(values => ({ getByRole: role => role === 'cell'
    ? locatorList(values.map((text, index) => ({ innerText: async () => { readIndexes.push(index); return String(text); } })))
    : locatorList([]) }));
  const table = { getByRole: role => role === 'columnheader'
    ? locatorList(headers.map(text => ({ text })))
    : role === 'row' ? locatorList(rowHandles) : locatorList([]) };
  const page = fakePage({ headers: [], row: [], url: 'https://seller-us.tiktok.com/order/detail' });
  page.getByRole = role => role === 'heading' ? locatorList([{ text: 'Order details' }])
    : role === 'table' ? locatorList([table]) : locatorList([]);
  page.getByText = (text, options = {}) => locatorList(options.exact && String(text) === orderId ? [{ text: orderId }] : []);
  return { page, readIndexes };
}

test('order navigation refuses an external link in the Order cell before clicking', async () => {
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  const orderId = '777777777777777655';
  let clicked = 0;
  const originalStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
  const externalLink = {
    evaluate: async fn => fn({ innerText: orderId, textContent: orderId, href: `https://example.invalid/order/detail/${orderId}`, getAttribute: key => key === 'href' ? `https://example.invalid/order/detail/${orderId}` : null, getBoundingClientRect: () => ({ width: 80, height: 20 }) }),
    click: async () => { clicked++; }
  };
  const orderCell = { innerText: async () => `${orderId} Thursday 10:10 PM`, elementHandle: async () => ({ $$: async () => [externalLink] }) };
  const statusCell = { innerText: async () => 'Awaiting shipment' };
  const row = { getByRole: role => role === 'cell' ? locatorList([orderCell, statusCell]) : locatorList([]) };
  const table = { getByRole: role => role === 'columnheader' ? locatorList([{ text: 'Order' }, { text: 'Order status' }]) : role === 'row' ? locatorList([row]) : locatorList([]) };
  const page = {
    url: () => 'https://seller-us.tiktok.com/order', title: async () => 'Orders',
    getByText: () => locatorList([]), $$: async () => [],
    getByRole(role, options = {}) {
      if (role === 'heading') return locatorList([]);
      if (role === 'table') return locatorList([table]);
      if (role === 'button' && options.name === 'Shop US' && options.exact) return locatorList([{ isVisible: async () => true }]);
      return locatorList([]);
    }
  };
  try {
    await assert.rejects(adapter.openOrderAndReadDetailPreview({ page, orderId, shopId: 'shop-us', shopName: 'Shop US' }), error => error.code === 'SELLER_CENTER_ORDER_DETAIL_LINK_UNVERIFIED');
    assert.equal(clicked, 0);
  } finally { globalThis.getComputedStyle = originalStyle; }
});

test('order navigation uses safe Next pagination to find one exact order then opens its unique same-host link', async () => {
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  const orderId = '777777777777777655';
  let pageIndex = 0, detailMode = false, paginationClicks = 0, orderClicks = 0;
  const originalStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
  const makeTable = (id, detail = false) => {
    if (detail) {
      const cells = [
        { innerText: async () => 'line-2' },
        { innerText: async () => 'Nail set' },
        { innerText: async () => '1' }
      ];
      const row = { getByRole: role => role === 'cell' ? locatorList(cells) : locatorList([]) };
      return { getByRole: role => role === 'columnheader' ? locatorList([{ text: 'Line item ID' }, { text: 'Product name' }, { text: 'Quantity' }]) : role === 'row' ? locatorList([row]) : locatorList([]) };
    }
    const summaryText = `${id} Thursday 10:10 PM`;
    const link = {
      evaluate: async fn => fn({ innerText: orderId, textContent: orderId, href: `https://seller-us.tiktok.com/order/detail/${orderId}`, getAttribute: key => key === 'href' ? `https://seller-us.tiktok.com/order/detail/${orderId}` : null, getBoundingClientRect: () => ({ width: 80, height: 20 }) }),
      click: async () => { detailMode = true; orderClicks++; }
    };
    const orderCell = { innerText: async () => summaryText, elementHandle: async () => ({ $$: async () => id === orderId ? [link] : [] }) };
    const statusCell = { innerText: async () => 'Awaiting shipment' };
    const row = { getByRole: role => role === 'cell' ? locatorList([orderCell, statusCell]) : locatorList([]) };
    return { getByRole: role => role === 'columnheader' ? locatorList([{ text: 'Order' }, { text: 'Order status' }]) : role === 'row' ? locatorList([row]) : locatorList([]) };
  };
  const page = {
    url: () => detailMode ? 'https://seller-us.tiktok.com/order/detail' : 'https://seller-us.tiktok.com/order',
    title: async () => 'Orders', $$: async () => [], waitForNetworkIdle: async () => {},
    getByText: (value, options = {}) => locatorList(options.exact && detailMode && String(value) === orderId ? [{ text: orderId }] : []),
    getByRole(role, options = {}) {
      if (role === 'heading') return locatorList([]);
      if (role === 'table') return locatorList([makeTable(pageIndex === 0 ? '777777777777777654' : orderId, detailMode)]);
      if (role === 'button' && options.name === 'Shop US' && options.exact) return locatorList([{ isVisible: async () => true }]);
      if (role === 'button' && options.name instanceof RegExp) return locatorList([{ isDisabled: async () => pageIndex >= 1, click: async () => { pageIndex++; paginationClicks++; } }]);
      return locatorList([]);
    }
  };
  try {
    const result = await adapter.openOrderAndReadDetailPreview({ page, orderId, shopId: 'shop-us', shopName: 'Shop US' });
    assert.equal(result.openedViaOrderLink, true);
    assert.equal(result.items[0].lineId, 'line-2');
    assert.equal(paginationClicks, 1);
    assert.equal(orderClicks, 1);
  } finally { globalThis.getComputedStyle = originalStyle; }
});

test('one-click order reader follows all pages, opens each exact detail link, and returns to the unchanged list', async () => {
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  const pages = [
    [{ id: '777777777777777654', status: 'Awaiting shipment', date: '2026-12-15', line: 'line-654' }, { id: '777777777777777655', status: 'Awaiting shipment', date: '2026-12-15', line: 'line-655' }],
    [{ id: '777777777777777656', status: 'In transit', date: '2026-12-14', line: 'line-656' }]
  ];
  let pageIndex = 0, activeOrder = '', detailClicks = 0, backClicks = 0, nextClicks = 0, changeOnBack = false;
  const originalStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
  const tableFor = () => {
    if (activeOrder) {
      const rowValues = [activeOrder.replace(/^.*(\d{3})$/, 'line-$1'), 'Press-on nail set', 'PRIVATE BUYER', 'Medium', 'SKU-1', '2'];
      const detailHeaders = ['Line item ID', 'Product name', 'Buyer', 'Variation', 'Seller SKU', 'Quantity'];
      const rows = [{ getByRole: role => role === 'cell' ? locatorList(rowValues.map(text => ({ innerText: async () => text }))) : locatorList([]) }];
      return { getByRole: role => role === 'columnheader' ? locatorList(detailHeaders.map(text => ({ text }))) : role === 'row' ? locatorList(rows) : locatorList([]) };
    }
    const data = pages[pageIndex];
    const rows = data.map(order => {
      const link = {
        evaluate: async fn => fn({ innerText: order.id, textContent: order.id, href: `https://seller-us.tiktok.com/order/detail/${order.id}`, getAttribute: key => key === 'href' ? `https://seller-us.tiktok.com/order/detail/${order.id}` : null, getBoundingClientRect: () => ({ width: 80, height: 20 }) }),
        click: async () => { activeOrder = order.id; detailClicks++; }
      };
      const cells = [
        { innerText: async () => `${order.id} ${order.date}`, elementHandle: async () => ({ $$: async () => [link] }) },
        { innerText: async () => order.status },
        { innerText: async () => order.date }
      ];
      return { getByRole: role => role === 'cell' ? locatorList(cells) : locatorList([]) };
    });
    return { getByRole: role => role === 'columnheader' ? locatorList(['Order', 'Order status', 'Order date'].map(text => ({ text }))) : role === 'row' ? locatorList(rows) : locatorList([]) };
  };
  const page = {
    url: () => activeOrder ? `https://seller-us.tiktok.com/order/detail/${activeOrder}` : `https://seller-us.tiktok.com/orders?page=${pageIndex + 1}`,
    title: async () => activeOrder ? 'Order details' : 'Orders',
    getByText: (text, options = {}) => locatorList(options.exact && activeOrder === String(text) ? [{ text }] : []),
    $$: async () => [],
    waitForNetworkIdle: async () => {},
    goBack: async () => {
      if (!activeOrder) throw new Error('not in detail');
      activeOrder = '';
      backClicks++;
      if (changeOnBack) pages[0].shift();
    },
    getByRole(role, options = {}) {
      if (role === 'heading') return locatorList([]);
      if (role === 'table') return locatorList([tableFor()]);
      if (role === 'button' && options.name === 'Shop US' && options.exact) return locatorList([{ isVisible: async () => true }]);
      if (role === 'button' && options.name instanceof RegExp) return locatorList([{ isDisabled: async () => pageIndex === pages.length - 1, click: async () => { pageIndex++; nextClicks++; } }]);
      return locatorList([]);
    }
  };
  try {
    const progress = [];
    const result = await adapter.readAllOrderDetails({ page, shopId: 'shop-us', shopName: 'Shop US', onProgress: stage => progress.push(stage) });
    assert.equal(result.paginationComplete, true);
    assert.equal(result.pagesRead, 2);
    assert.deepEqual(result.orders.map(order => order.orderId), pages.flat().map(order => order.id));
    assert.deepEqual(result.orders.map(order => order.items[0].lineId), pages.flat().map(order => order.line));
    assert.equal(result.orders.every(order => order.needsLineItemReview === false), true);
    assert.equal(detailClicks, 3);
    assert.equal(backClicks, 3);
    assert.equal(nextClicks, 1);
    assert.equal(progress.includes('Đọc trang 1'), true);
    assert.equal(progress.includes('Đọc chi tiết đơn 777777777777777654 · trang 1'), true);
    assert.equal(progress.includes('Đã xác nhận hết các trang'), true);
    pageIndex = 0;
    changeOnBack = true;
    const shifted = await adapter.readAllOrderDetails({page,shopId:'shop-us',shopName:'Shop US'});
    assert.equal(shifted.paginationComplete,false);
    assert.match(shifted.scanWarning,/thay đổi/);
    assert.deepEqual(shifted.orders.map(order=>order.orderId),['777777777777777654']);
  } finally { globalThis.getComputedStyle = originalStyle; }
});

test('read-only order detail preview maps only recognized item columns and masks buyer data', async () => {
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  const fixture = orderDetailFixture();
  const result = await adapter.readOrderDetailPreview({ page: fixture.page, orderId: '777777777777777655' });
  assert.deepEqual(result.recognizedFields, ['lineId', 'product', 'variant', 'sku', 'quantity']);
  assert.deepEqual(result.items, [{ lineId: 'line-1', product: 'Nail set', variant: 'Medium', sku: 'NAIL-1', quantity: 2, lineItemReview: false }]);
  assert.deepEqual(fixture.readIndexes, [0, 1, 3, 4, 5]);
  assert.equal(result.writeEnabled, false);
  assert.equal(result.personalDataRead, false);
  assert.equal(JSON.stringify(result).includes('PRIVATE BUYER'), false);
});

test('order detail preview marks missing stable line IDs for review and rejects unsafe layouts', async t => {
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  await t.test('missing stable line ID', async () => {
    const fixture = orderDetailFixture({ rows: [['', 'Nail set', 'PRIVATE BUYER', 'Medium', 'NAIL-1', '2']] });
    const result = await adapter.readOrderDetailPreview({ page: fixture.page, orderId: '777777777777777655' });
    assert.equal(result.items[0].lineItemReview, true);
    assert.equal(result.items[0].lineId, '');
  });
  await t.test('wrong visible order ID', async () => {
    const fixture = orderDetailFixture({ orderId: '777777777777777656' });
    await assert.rejects(adapter.readOrderDetailPreview({ page: fixture.page, orderId: '777777777777777655' }), error => error.code === 'SELLER_CENTER_ORDER_DETAIL_ID_UNVERIFIED');
  });
  await t.test('quantity not mapped', async () => {
    const fixture = orderDetailFixture({ headers: ['Line item ID', 'Product name', 'Variation', 'Seller SKU'], rows: [['line-1', 'Nail set', 'Medium', 'NAIL-1']] });
    await assert.rejects(adapter.readOrderDetailPreview({ page: fixture.page, orderId: '777777777777777655' }), error => error.code === 'SELLER_CENTER_ORDER_DETAIL_LAYOUT_CHANGED');
  });
  await t.test('duplicate line IDs', async () => {
    const fixture = orderDetailFixture({ rows: [
      ['line-1', 'Nail set', 'PRIVATE BUYER', 'Medium', 'NAIL-1', '2'],
      ['line-1', 'Nail set', 'PRIVATE BUYER', 'Small', 'NAIL-2', '1']
    ] });
    await assert.rejects(adapter.readOrderDetailPreview({ page: fixture.page, orderId: '777777777777777655' }), error => error.code === 'SELLER_CENTER_DUPLICATE_LINE_ITEM');
  });
});

test('Seller Center preview pairs a separate header table with its body table by exact cell count', async () => {
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  const summaryHeaders = ['', 'Order', 'Customer', 'Items', 'Order status', 'Shipping method', 'Delivery option', 'Total', '', ''];
  const readIndexes = [];
  const rows = ['777777777777777655','777777777777777656','777777777777777657'].map(orderId => {
    const values = ['', `${orderId} Thursday 10:10:12 PM`, 'Sensitive Buyer Name', '1 item', 'Awaiting collection', 'TikTok Shipping', 'Standard Shipping', '$12.00', '', ''];
    const cells = values.map((text, index) => ({ innerText: async () => { readIndexes.push(index); return text; }, getByRole: () => locatorList([]) }));
    return { getByRole: innerRole => innerRole === 'cell' ? locatorList(cells) : locatorList([]) };
  });
  const headerTable = { getByRole: role => role === 'columnheader' ? locatorList(summaryHeaders.map(text => ({ text }))) : locatorList([]) };
  const bodyTable = { getByRole: role => role === 'row' ? locatorList(rows) : locatorList([]) };
  const page = fakePage({ headers: [], row: [] });
  const originalGetByRole = page.getByRole;
  page.getByRole = (role, options = {}) => role === 'table' ? locatorList([headerTable, bodyTable]) : originalGetByRole(role, options);
  const result = await adapter.readOrderPreview({ page, maxRows: 2 });
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows[0].orderId, '777777777777777655');
  assert.equal(result.rows[0].status, 'Awaiting collection');
  assert.deepEqual(readIndexes, [1, 4, 1, 4]);
  assert.equal(JSON.stringify(result).includes('Sensitive Buyer Name'), false);
});

test('Seller Center UI adapter stops on unsupported layout, shop mismatch, and verification challenge', async () => {
  const adapter = createSellerCenterUiAdapter({ authorizationVerified: true, allowedHosts: ['seller-us.tiktok.com'] });
  const wrongShop = fakePage({ headers, row: [], shopName: 'A different shop' });
  await assert.rejects(adapter.verifyShop({ page: wrongShop, expectedShopId: 'shop-us', expectedShopName: 'Shop US' }), error => error.code === 'SHOP_VERIFICATION_REQUIRED');
  const changed = fakePage({ headers: ['Order', 'State'], row: ['1', 'Ready'] });
  await assert.rejects(adapter.readOrders({ page: changed }), error => error.code === 'SELLER_CENTER_LAYOUT_CHANGED');
  const challenge = fakePage({ headers, row: [], url: 'https://seller-us.tiktok.com/verification' });
  await assert.rejects(adapter.verifyShop({ page: challenge, expectedShopId: 'shop-us', expectedShopName: 'Shop US' }), error => error.code === 'SELLER_CENTER_STAFF_ACTION_REQUIRED');
});

test('Seller Center UI adapter is hard disabled without confirmed permission and a host allowlist', async () => {
  for (const adapter of [
    createSellerCenterUiAdapter({ authorizationVerified: false, allowedHosts: ['seller-us.tiktok.com'] }),
    createSellerCenterUiAdapter({ authorizationVerified: true, allowedHosts: [] })
  ]) {
    assert.equal(adapter.status().enabled, false);
    await assert.rejects(adapter.readOrders({ page: fakePage({ headers, row: [] }) }), error => error.code === 'PLATFORM_UI_DISABLED');
  }
});

test('local read test observes passive banners without clicking and still blocks modal notices', async () => {
  const adapter = createSellerCenterUiAdapter({ localReadTest: true, allowedHosts: ['seller-us.tiktok.com'] });
  const originalStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible' });
  let role = 'alert';
  let modal = false;
  let action = 'View details';
  const text = 'LIVE shipping rate card upgrade: The shipping fee will change.';
  const surface = {
    evaluate: async fn => fn({ getBoundingClientRect: () => ({ width: 20, height: 20 }),
      getAttribute: key => key === 'role' ? role : key === 'aria-modal' && modal ? 'true' : null, innerText: text }),
    $$: async () => [{ evaluate:async fn=>fn({
      getBoundingClientRect:()=>({width:20,height:20}),getAttribute:()=>null,
      tagName: action === 'View details' ? 'A' : 'BUTTON', innerText:action
    }) }]
  };
  const page = fakePage({ headers, row: [] });
  page.$$ = async selector => selector.includes('[role="alertdialog"]') ? [surface] : [];
  try {
    const events = await adapter.handleNotifications({ page, maxDismissals: 0, ignorePassiveBanners: true });
    assert.deepEqual(events, [{ category: 'passive_notice', action: 'observed' }]);
    action = 'Confirm';
    await assert.rejects(adapter.handleNotifications({ page, maxDismissals: 0, ignorePassiveBanners: true }), error => error.code === 'SELLER_CENTER_NOTICE_WAITING_STAFF');
    action = 'View details';
    modal = true;
    await assert.rejects(adapter.handleNotifications({ page, maxDismissals: 0, ignorePassiveBanners: true }), error => error.code === 'SELLER_CENTER_NOTICE_WAITING_STAFF');
    modal = false;
    role = 'dialog';
    await assert.rejects(adapter.handleNotifications({ page, maxDismissals: 0, ignorePassiveBanners: true }), error => error.code === 'SELLER_CENTER_NOTICE_WAITING_STAFF');
  } finally { globalThis.getComputedStyle = originalStyle; }
});

test('a browser context reload is retried but a security challenge still stops the scan', async () => {
  const adapter = createSellerCenterUiAdapter({localReadTest:true,allowedHosts:['seller-us.tiktok.com']});
  const page = fakePage({headers,row:[]});
  page.$$ = async () => [];
  let checks = 0;
  page.title = async () => {
    if (++checks === 1) throw new Error('Execution context was destroyed');
    return 'Manage orders';
  };
  assert.deepEqual(await adapter.handleNotifications({page,maxDismissals:0,ignorePassiveBanners:true}),[]);
  assert.equal(checks,2);
  page.title = async () => 'Verify your identity';
  await assert.rejects(adapter.handleNotifications({page,maxDismissals:0}),
    error=>error.code==='SELLER_CENTER_STAFF_ACTION_REQUIRED');
});

test('Seller Center UI adapter follows accessible Next through every page and preserves string IDs',async()=>{
  const adapter=createSellerCenterUiAdapter({authorizationVerified:true,allowedHosts:['seller-us.tiktok.com']});
  const page=paginatedFakePage({pages:[
    {headers,rows:[['00001234','Awaiting shipment','2026-12-15','line-1','Nail set','M','SKU-1','2','','']]},
    {headers,rows:[['00001235','Awaiting shipment','2026-12-15','line-2','Nail set','S','SKU-2','1','','']]}
  ]});
  const result=await adapter.readOrders({page,requireStableLineIds:true});
  assert.equal(result.paginationComplete,true);
  assert.equal(result.pagesRead,2);
  assert.deepEqual(result.orders.map(order=>order.orderId),['00001234','00001235']);
  assert.deepEqual(result.orders.map(order=>order.items[0].lineId),['line-1','line-2']);
});

test('Seller Center pagination refuses a missing Next control or a page that does not change',async t=>{
  const adapter=createSellerCenterUiAdapter({authorizationVerified:true,allowedHosts:['seller-us.tiktok.com']});
  const one={headers,rows:[['00001234','Awaiting shipment','2026-12-15','line-1','Nail set','M','SKU-1','2','','']]};
  await t.test('missing Next',async()=>{
    const page=paginatedFakePage({pages:[one],missingNext:true});
    await assert.rejects(adapter.readOrders({page}),error=>error.code==='SELLER_CENTER_PAGINATION_UNVERIFIED');
  });
  await t.test('Next does not advance',async()=>{
    const page=paginatedFakePage({pages:[one,{...one}],stuck:true});
    await assert.rejects(adapter.readOrders({page}),error=>error.code==='SELLER_CENTER_PAGINATION_UNCERTAIN');
  });
});

test('local read validates the numbered order pager, including the last page and conflicting controls', async t => {
  const style=globalThis.getComputedStyle;
  globalThis.getComputedStyle=()=>({visibility:'visible'});
  t.after(()=>{if(style)globalThis.getComputedStyle=style;else delete globalThis.getComputedStyle;});
  const adapter=createSellerCenterUiAdapter({localReadTest:true,allowedHosts:['seller-us.tiktok.com']});
  const make=({initial=1,lists=1,arrows=1,earlyEnd=false,hidden=false,changeFirstPage=false}={})=>{
    let current=initial,clicks=0;
    const page=fakePage({url:'https://seller-us.tiktok.com/order',headers:['Order ID','Order status'],row:['001','Delivered']});
    const original=page.getByRole;
    page.getByRole=(role,options)=>{
      if(role==='table')return fakePage({headers:['Order ID','Order status'],row:[String(current===1&&clicks>1&&changeFirstPage?3:current),'Delivered']}).getByRole(role);
      if(role==='button'&&options?.name instanceof RegExp)return locatorList([]);
      return original(role,options);
    };
    if (changeFirstPage) page.waitForFunction = async (_check, _options, wanted) => {
      assert.equal(current, wanted);
      return {dispose:async()=>{}};
    };
    const item=(text,disabled=false)=>({
      innerText:text,isConnected:true,getClientRects:()=>[{}],matches:s=>s==='li.core-pagination-item',querySelector:()=>null,closest:()=>null,click:()=>{clicks++;current=Number(text);},
      classList:{contains:name=>name==='core-pagination-item-disabled'&&disabled},getAttribute:()=>null
    });
    page.$$=async selector=>{
      if(selector!=='div.core-pagination ul.core-pagination-list')return [];
      const prev=item('',current===1),first=item('1'),second=item('2'),next=item('',current===2||earlyEnd);
      const pager={
        matches:s=>s===selector,
        children:[prev,first,second,next],
        querySelectorAll:s=>s.endsWith('-active')?[current===1?first:second]:s.endsWith('-prev')?[prev]:s.endsWith('-next')?Array(arrows).fill(next):[],
        $$:async s=>pager.querySelectorAll(s)
      };
      Object.assign(next,{parentElement:pager,querySelector:()=>null,evaluate:async(fn,arg)=>fn(next,arg),click:async()=>{throw Error('No arrow click');}});
      if(hidden)next.getClientRects=()=>[];
      return Array(lists).fill(pager);
    };
    return {run:()=>adapter.readAllOrderDetails({page,shopId:'shop',shopName:'Shop US',status:'awaiting_shipment'}),clicks:()=>clicks};
  };
  const good=make();
  const result=await good.run();
  assert.equal(good.clicks(),1);
  assert.equal(result.pagesRead,2);
  assert.equal(result.paginationComplete,true);
  assert.deepEqual(result.orders,[]);
  assert.equal(result.scannedOrderCount,2);
  const changed = await make({changeFirstPage:true}).run();
  assert.equal(changed.pagesRead,2);
  assert.equal(changed.paginationComplete,true);
  assert.match(changed.scanWarning,/thay đổi/);
  for(const opts of [{lists:2},{arrows:2},{arrows:0},{initial:2},{earlyEnd:true},{hidden:true}]){
    const fixture=make(opts);
    await assert.rejects(fixture.run(),err=>/^SELLER_CENTER_PAGINATION_(UNCERTAIN|UNVERIFIED)$/.test(err.code));
    assert.equal(fixture.clicks(),0);
  }
});

test('US order cards require distinct SKU IDs and the complete item count', async () => {
  const {readUsOrderCards} = await import('../integrations/seller-center-ui.mjs');
  const card = id => ['SKU ID: '+id,'Product','Pink, M','$12.00 x 1','Seller SKU: NAIL.01'].join('\n');
  const cards = [card('1234567890123'),card('1234567890124')];
  const input = {cards,count:2,created:'12/23/2026 3:30:26 PM',orderId:'123456789'};
  const result = readUsOrderCards(input);
  assert.equal(result.placedAt,'2026-12-23');
  assert.equal(result.items.length,2);
  assert.notEqual(result.items[0].lineId,result.items[1].lineId);
  assert.throws(()=>readUsOrderCards({...input,count:3}));
  assert.throws(()=>readUsOrderCards({...input,cards:[cards[0],cards[0]]}));
  const canceled = readUsOrderCards({...input,count:1,cards:[
    'SKU ID: 123456789012\nProduct name\nMedium\nSeller SKU: SET-01\n$34.78 x 1\nCanceled'
  ]});
  assert.deepEqual(canceled.items.map(item=>[item.product,item.variant,item.quantity]), [['Product name','Medium',1]]);
  assert.throws(()=>readUsOrderCards({...input,count:1,cards:[
    'SKU ID: 123456789012\nProduct name\nSeller SKU: SET-01\n$34.78 x 1\n$34.78 x 2'
  ]}));
});
